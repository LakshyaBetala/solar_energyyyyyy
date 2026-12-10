// Solara co-pilot panel, inside the operator's own browser.
// - Portal forms (PM Surya Ghar registration, feasibility report, the 5 installation steps, the DCR
//   certificate, Jan Samarth basic details): fills fields by their visible label, answers the Yes/No
//   questions Solara has on record, attaches the customer's files, saves the numbers the portal gives.
// - MSEDCL upload page: attaches Solara's six documents to the right rows.
// - Portal lists (My Application, MSEDCL consumer list): reads each row's status into Solara. Read only.
// It never types an OTP, CAPTCHA, password or Aadhaar number, never ticks a consent or declaration
// box, never presses Submit, Upload or Approve, and never overwrites something already typed.
(() => {
  // after the extension is reloaded or updated, an already-open page keeps a dead copy of this script;
  // every chrome.* call then throws "Extension context invalidated". These never throw.
  const alive = () => { try { return !!chrome.runtime.id; } catch (e) { return false; } };
  let TASK = null;   // the island's mode: { name: 'submit_installation', cid, stage: 'go' | 'opened' } or null (plain filling)
  const store = {
    get: async k => { try { return alive() ? await chrome.storage.local.get(k) : {}; } catch (e) { return {}; } },
    set: async o => { try { if (alive()) await chrome.storage.local.set(o); } catch (e) { /* page needs a reload */ } },
    remove: async k => { try { if (alive()) await chrome.storage.local.remove(k); } catch (e) { /* same */ } },
  };
  // the mode is off unless it was turned on a moment ago: a leftover from an earlier day or a finished run is dropped
  store.get({ task: null }).then(v => { const t = v.task; if (t && t.stage === 'go' && Date.now() - (t.at || 0) < 10 * 60 * 1000) TASK = t; else { TASK = null; if (t) store.remove('task'); } });
  try { chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.task) TASK = ch.task.newValue || null; }); } catch (e) { /* dead page */ }
  // a closed or reloaded extension, or a stopped server, must show a message and never throw
  const ask = async msg => {
    try { return (await chrome.runtime.sendMessage(msg)) || { ok: false, error: 'No answer from Solara.' }; }
    catch (e) { return { ok: false, error: 'The co-pilot was updated or restarted. Reload this page (F5).' }; }
  };
  // The helper's own copy of a customer, kept for 20 seconds so one screen does not ask Solara ten times. After that it
  // asks again, so a number or a name saved in Solara a moment ago is what gets filled. The refresh button drops every copy.
  // It lives in this script's memory, never in the page's storage: a page's own scripts can read that, and the copy
  // holds the customer's whole record.
  const BUILD = (() => { try { const m = chrome.runtime.getManifest(); return m.version_name || m.version; } catch (e) { return ''; } })();
  const COPIES = new Map(), layoutsSent = new Set();
  const keep = (cid, data) => { if (LOAN_SITE && data && data.values && data.values.loan_email) data.values.email = data.values.loan_email;
    COPIES.set(cid, { t: Date.now(), data }); return data; };
  const fresh = cid => { const x = COPIES.get(cid); return x && Date.now() - x.t < 20000 ? x.data : null; };
  const forgetCopies = () => COPIES.clear();
  // details saved in Solara: forget every copy and fill the open screen again (only empty boxes; what was typed stays)
  try { chrome.storage.onChanged.addListener(ch => { if (!ch.saved || !ch.saved.newValue) return;
    COPIES.clear(); try { Object.keys(sessionStorage).filter(k => k.startsWith('solaraCache:')).forEach(k => sessionStorage.removeItem(k)); } catch (e) { /* skip */ }
    setTimeout(() => { try { screensDone.clear(); rescanSoon(50); } catch (e) { /* not ready yet */ } }, 300); }); } catch (e) { /* skip */ }
  try { Object.keys(sessionStorage).filter(k => k.startsWith('solaraCache:')).forEach(k => sessionStorage.removeItem(k)); } catch (e) { /* skip */ }   // what an older helper left in the page's storage
  const esc = s => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const NP = /\bNP-[A-Z0-9]+-\d{6,}\b/g;
  const MSEDCL = [['wcr', /work completion/i], ['annexure1', /annexure/i], ['dcr_decl', /declaration (of|for) dcr|dcr declaration/i],
                  ['net_agreement', /net agreement/i], ['datasheet', /brochure|datasheet/i],
                  ['site_photo', /photo(graph)?s? of installed/i]];
  // first match wins; null means "never touch". A third element limits a rule to pages whose text
  // matches it. Labels are the client's real screens (tests/real_labels.py checks every one).
  // boxes whose value never leaves the browser: not read, not filled, blanked in every receipt
  const SECRET = /otp|captcha|human check|password|security code|verification code|aadha?ar ?(no|number|card)|\buid\b|virtual id|bank account (no|number)|confirm (bank )?account/;
  const RULES = [
    [/otp|captcha|human check|password|security code|verification code/, null],
    [/\btotal (inverter|pv module) capacity\b/, null],                  // worked out by the portal (Submit Installation step 2)
    // The Aadhaar number Solara keeps, encrypted, from the card. A box that only mentions it ("mobile linked with Aadhaar
    // number", "name as per Aadhaar number") is about something else and falls to the rules below. "uid" alone is very
    // often a user id, so it is never filled.
    [/\blast ?(4|four)\b.*aadha?ar|aadha?ar.*\blast ?(4|four)\b/, null],
    [/^(?!.*\b(mobile|phone|e ?mail|name|address|last|digits?|co ?applicant|co ?borrower|joint|guarantor|spouse|husband|wife|father|mother|guardian|nominee|witness)\b).*\baadha?ar ?(no|number|card number|card no)\b/, 'aadhaar'],
    [/virtual (id|no)|\bvid\b|\buid\b/, null],                              // the 16-digit stand-in is the customer's to give
    [/jan ?samarth id/, 'jansamarth_id'],                                // the bank's loan login
    [/(want|wish|like) to add (a |any )?co ?applicant/, 'co_applicant'],  // the Yes/No question; the row itself stays the person's
    // Somebody else's details, a second contact, a further address line: Solara holds the customer's own, once. These are
    // left for the person (undefined: not known, so the box can still be taught), before the rules below would see only
    // "name", "mobile", "address", "PAN" or "date of birth" in the label.
    [/\b(co ?applicant|co ?borrower|joint applicant|guarantor|spouse|husband|wife|father|mother|guardian|nominee|employer|witness|referee|alternate|alternative|secondary|landline|office)\b/, undefined],
    [/\bname of (the )?(company|firm|organi[sz]ation|institution|employer|bank|branch|village|town|city|post office)\b|\b(company|firm|organi[sz]ation|institution) name\b/, undefined],
    [/address line ?(2|3|two|three)\b|\bline ?(2|3)\b/, undefined],
    [/\blandmark\b/, 'landmark'],
    [/collateral/, 'collateral'],
    [/address (is )?same as|same as (above|permanent|aadhaar|current)/, 'address_same'],
    [/house ownership|ownership of (the )?house|ownership type/, 'house_ownership'],
    [/occupation/, 'occupation'],
    [/own contribution|margin money|down ?payment/, 'own_contribution'],
    [/\bpan( card)? (no|number)\b|permanent account/, 'pan'],          // read from the PAN card; the loan forms ask for it
    [/net (annual |monthly )?income|take home income|income after (all )?deductions/, 'net_income'],   // Jan Samarth names the boxes grossMonthlyIncome / netMonthlyIncome though the page says annual
    [/loan amount|amount of loan|loan required|required loan|loan applied/, 'loan_amount'],
    [/(annual|gross) (household |family |monthly )?income|yearly income|income per (year|annum)/, 'annual_income'],
    [/roof has enough load|load bearing|roof ?load/, 'roof_load_ok'],
    [/shadow ?free roof area|roof area/, 'roof_area'],
    [/shadow ?free roof|availability of shadow/, 'shadow_free'],
    [/permissible/, 'permissible_kw'],
    [/vendor has visited|visited the installation site|vendor ?visited/, 'site_visited'],
    [/name of vendor employee|employee (who )?visited|vendor employee/, 'visitor_name'],
    [/user ?id|username|register email|login/, null],                 // the vendor's own login, never the customer's
    [/contact number/, 'visitor_phone', /vendor employee|site feasibility/],   // the visiting employee's number, only inside that form
    // DCR B2C form: the contact person is the customer; the contact email is the company's own (from settings)
    [/customer contact email|contact person email/, 'dcr_contact_email'],
    [/customer contact person/, 'name'],
    [/\bquantity\b|\bqty\b/, 'dcr_qty', /dcr details/],               // DCR: as many as the panel numbers given (the Excel's rows)
    [/employee|contact person|contact number/, null],                  // the vendor's site staff, not the customer
    [/\bremarks?\b/, 'dcr_remarks', /add dcr|dcr details/],   // the DCR form's Remarks box: "b2c dcr"
    [/purchase order|project name|remarks/, null],                     // the vendor's own optional references
    [/application (no|number)|roof ?top application id|\bapplication id\b/, 'application_no'],   // Jan Samarth: "Solar Roof Top Application Id"
    [/certificate (no|number)|dcr cert/, 'dcr_cert_no'],
    [/consumer (account )?(no|number)|ca number|consumer id/, 'consumer_no'],
    [/\bbranch\b/, 'only_option'],                                     // filled only when there is one choice
    [/loan amount/, null],                                            // how much to borrow is the customer's choice
    [/date of birth|\bdob\b/, 'dob'], [/^pan$|\bpan\b/, 'pan'],          // from the Aadhaar and the PAN card
    // On a loan form the bank is the customer's pick: every bank box is left alone, except on the step that plainly asks
    // for the customer's OWN account ("Bank Account Details"), where the passbook's IFSC, bank and holder are filled.
    [/\bbank\b|ifsc|lender/, null, pg => /jan ?samarth|loan/.test(pg) && !ownAccountStep()],
    [/account (no|number)/, 'bank_account', () => ownAccountStep()],   // the customer's own account, kept encrypted in Solara
    [/account (no|number)/, null, /bank|ifsc|jan ?samarth|loan/],               // anywhere else on a loan: the person's
    [/vendor (contact|phone|mobile)|vendor phone/, 'vendor_phone'],   // the installer's number, never the customer's
    [/mobile|phone/, 'mobile'],
    [/e ?mail/, 'email'],
    [/type of location|location type/, 'location_type'],   // Urban / Rural
    [/urban local ?bod/, 'ulb'],
    [/development block|taluka|sub ?district|tehsil/, 'taluka'],
    [/^village\b|\bvillage$/, 'village'],
    [/panchayat/, 'panchayat'],
    [/latitude/, 'lat'],
    [/longitude/, 'lng'],
    [/(invoice|e ?way bill).*\bdate\b/, 'invoice_date'],            // DCR "Invoice / E-Way Bill Date": never the number
    [/invoice|e ?way bill/, 'invoice_no'],
    [/file name description/, null],                                  // the owner names an extra document
    [/item type/, 'item_type'],
    [/subsidy scheme|name of scheme/, 'scheme'],
    [/type of location|location type/, 'location_type'],
    [/phase/, 'phase'],
    [/if any existing|existing (solar|installed)|already installed/, null],   // an earlier plant's capacity: not Solara's to say
    [/proposed (solar )?(rts |rooftop )?(plant )?capacity|(solar|rooftop) plant capacity/, 'capacity'],   // \"Proposed Solar Plant Capacity (kWp)\": the kW in Solara, not a module's Wp
    [/(capacity|rating).*inverter|inverter.*(capacity|rating)/, 'inverter_kw'],
    [/quantity of (solar )?inverter|(no|number) of inverters?|\bquantity\b.*\binverter\b/, 'inverter_qty'],
    [/manufacturer of (solar )?inverter|inverter (make|manufacturer)|\bmanufacturer name\b.*\binverter\b/, 'inverter_make'],
    [/serial.*inverter|inverter serial/, 'inverter_serial'],
    [/(capacity|rating).*(wp|module)|module (capacity|wattage)/, 'module_wp'],
    [/quantity of (solar )?pv module|(no|number) of (pv )?modules|^quantity\b/, 'module_count'],
    [/manufacturer of (solar )?pv module|module (make|manufacturer)/, 'module_make'],
    [/almm|model (no|number)/, 'almm_model'],
    [/panel numbers|serial numbers?/, 'module_serials'],
    [/distribution|discom|electricity company|utility/, 'discom'],
    [/\bdistrict\b/, 'district'],
    [/\bstate\b/, 'state'],
    [/pin ?code|pincode|postal code/, 'pin'],
    [/address/, 'address'],
    [/name of (the )?vendor|vendor name|registered vendor|select vendor/, 'vendor'],
    [/name as per aadhaar/, 'aadhaar_name'],
    // Jan Samarth's Applicant Details ask the name in three boxes (letters only); Solara splits the name as on the Aadhaar
    [/\bfirst name\b|\bgiven name\b/, 'first_name'], [/\bmiddle name\b/, 'middle_name'], [/\blast name\b|\bsurname\b|\bfamily name\b/, 'last_name'],
    [/(applicant|consumer|customer|full|beneficiary|borrower) name|^(enter |please enter )?name(?! of\b)|name as per (the )?(electricity )?bill|^name of (the )?(applicant|consumer|customer|beneficiary|borrower)\b/, 'name'],   // "name of <anything else>" is not the customer's name
    [/shadow free roof area|roof area/, 'roof_area'],
    [/sanctioned|connected load/, 'sanctioned_load'],
    [/capacity|\bk ?wp\b/, 'capacity'],                              // "Proposed kWp", read as "k wp"
    [/category/, 'category'],
    [/\bgender\b/, 'gender'],                                         // from the Aadhaar QR
    [/ifsc/, 'ifsc'],                                                 // subsidy bank details, from the passbook
    [/account holder/, 'account_holder'],
    [/account type/, 'account_type'],                                 // Savings, flagged for a check
    [/bank name|select bank/, 'bank_name'],
    [/module (technology|type)|panel type/, 'module_type'],
    [/total cost|cost of rts|installation cost|project cost|quotation amount/, 'rts_cost'],
  ];
  // Yes/No questions answered from the record (radio buttons), beside the ones RULES names.
  const YESNO = [[/load bearing/, 'roof_load_ok'], [/shadow free roof for|availability of shadow/, 'shadow_free'],
                 [/vendor has visited|visited the installation site/, 'site_visited'],
                 [/surge|\bspd\b/, 'protection_checks'], [/\bmcb\b|circuit breaker/, 'protection_checks'],
                 [/earthing/, 'protection_checks'], [/lightning/, 'lightning_arrester']];
  // upload boxes: [label, what, where it comes from]. draft: the client's own template, filled for this customer;
  // file: a paper Solara made and the customer e-signed; doc: the customer's own document; xlsx: the serial list
  const FILES = [[/quotation|quote/, 'quotation', 'draft'], [/agreement/, 'agreement', 'file'],
                 [/pre ?installation/, 'roof', 'doc'],
                 [/plant photo|pv plant|plant with consumer|geo ?co ?ordinates|installed (pv )?system/, 'site_photo', 'doc'],
                 [/excel|column a/, 'dcr', 'xlsx'],
                 [/bill/, 'bill', 'doc'], [/\bpan\b|permanent account/, 'pan', 'doc'], [/aadhaar|identity/, 'aadhaar', 'doc'],
                 [/passbook|bank|cheque/, 'passbook', 'doc'], [/roof|site photo/, 'roof', 'doc']];
  // pages that file a step the owner marks done after pressing the portal's own button
  const MARK = {
    sfr: 'I pressed Submit: mark the feasibility report filed',
    installation: 'I pressed Final Submit: mark the installation filed',
    agreement_uploaded: 'I pressed Submit: mark agreement uploaded',
  };
  // anything the person changed with their own keyboard or mouse is theirs: isTrusted is false for our events
  const touch = e => { if (e.isTrusted && e.target && e.target.dataset) e.target.dataset.solaraHuman = '1'; };
  ['input', 'change'].forEach(t => document.addEventListener(t, touch, true));
  // defence in depth beside RULES: whatever the label says, these are for the person only
  const HUMAN_ONLY = /otp|captcha|one-?time|passw|security ?code|verification/i;
  const isSearch = el => el.type === 'search' || /search|filter|find/i.test([el.id, el.name, el.getAttribute('aria-label'), el.placeholder, el.className].join(' ')) || !!el.closest('[role=search],.p-datatable-header,.dataTables_filter');
  // a box that takes the Aadhaar number, or a part of it: told by the same rule that fills it, so a portal that hides it
  // like a password (Jan Samarth) is still filled, and a real password box never is
  const aadBox = el => !['radio', 'checkbox', 'hidden', 'file', 'submit', 'button'].includes(el.type) && ruleFor(labelOf(el)) === 'aadhaar';
  const keptBox = el => aadBox(el) || (!['radio', 'checkbox', 'hidden', 'file', 'submit', 'button'].includes(el.type) && ruleFor(labelOf(el)) === 'bank_account');
  const humanOnly = el => !keptBox(el) && (el.type === 'password' ||
    HUMAN_ONLY.test([el.id, el.name, el.autocomplete, el.getAttribute('aria-label'), el.placeholder].join(' ')));
  const CUSTOM = '[role=combobox],[role=listbox],mat-select,.mat-select,.ng-select,.select2-selection,.dropdown-toggle';

  // ---------- reading the page ----------
  // A portal's "Support / Grievance / Contact us" form (a subject and a description to write) sits on every page,
  // often folded away at the side. It is not the page's form: nothing in it is read, filled or asked about.
  let helpAt = 0, helpBox = null;
  const helpForm = () => {
    if (Date.now() - helpAt < 100) return helpBox;
    helpAt = Date.now(); helpBox = null;
    const by = n => `input[name="${n}"],textarea[name="${n}"],[formcontrolname="${n}"]`;
    const subject = document.querySelector(by('subject')); if (!subject) return null;
    const also = by('description') + ',' + by('stageOfApplication') + ',' + by('message') + ',' + by('query');
    let box = subject.closest('form') || subject.parentElement;
    while (box && box !== document.body && !box.querySelector(also)) box = box.parentElement;
    if (!box || box === document.body) return null;
    // a page's own form that happens to have a "subject" is not a help box: those are small
    if (box.querySelectorAll('input:not([type=radio]):not([type=checkbox]):not([type=hidden]):not([type=file]),textarea,select').length > 12) return null;
    // grow while the parent holds nothing but the help form's own boxes (and its Support / Grievance choice)
    const HELP_NAMES = /^(name|mobileNumber|mobile|email|applicationId|nameOfScheme|stageOfApplication|subject|description|message|query|captcha|fileUpload)$/;
    const onlyHelp = n => [...n.querySelectorAll('input,textarea,select,' + CUSTOM)].every(x => ['radio', 'hidden'].includes(x.type) ||
      HELP_NAMES.test(x.getAttribute('name') || x.getAttribute('formcontrolname') || x.id || '') || (x.matches(CUSTOM) && !!x.querySelector('input,select')));
    for (let up = box.parentElement; up && up !== document.body && onlyHelp(up); up = up.parentElement) box = up;
    return (helpBox = box);
  };
  const visible = el => {
    const r = el.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) return false;
    if (el.closest('#solaraFallback,#solaraToast')) return false;                       // the helper's own asking box and top bar
    // a box to type in that is slid off the side of the screen or switched to hidden is not on this page. Radios, ticks and
    // file choosers are left out of this: portals often hide the real one and draw their own over it.
    if (el.matches('input:not([type=radio]):not([type=checkbox]):not([type=file]),select,textarea')) {
      if (document.documentElement.scrollWidth <= innerWidth + 1 && (r.right <= 0 || r.left >= innerWidth)) {
        let q = el.parentElement, inScroller = false;
        for (let i = 0; i < 12 && q && q !== document.body && !inScroller; i++, q = q.parentElement) inScroller = q.scrollWidth > q.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(q).overflowX);
        if (!inScroller) return false;
      }
      try { if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true })) return false; } catch (e) { /* an old browser */ }
    }
    const h = helpForm(); return !(h && h.contains(el));
  };
  const DIALOGS = '[role=dialog],[aria-modal=true],.modal.show,.mat-dialog-container,.cdk-overlay-pane,.p-dialog';
  // the consumer portal's profile box (after the first login): found by its fields, whatever its title says
  const profileDialog = () => /(^|\.)consumer\./.test(location.host) ? [...document.querySelectorAll(DIALOGS)].find(d => visible(d) && !panel.contains(d) &&
    /communication address/i.test(d.innerText || '') && /pin ?code/i.test(d.innerText || '') && !/start a new application/i.test((d.innerText || '').slice(0, 120))) : null;
  // when two boxes are open, the profile is the one being worked on: it comes first, the Apply box waits behind it
  const scope = () => profileDialog() || [...document.querySelectorAll('[role=dialog],[aria-modal=true],.modal.show,.mat-dialog-container,.cdk-overlay-pane')]
    .filter(visible).pop() || document.body;
  // the portal's own examples ("e.g. NP-RJJOV25-5119272", "format: NP-...") are not this customer's number
  const noExamples = t => String(t || '').replace(/(e\.?\s?g\.?|example|format)[:\s]*\(?NP-[A-Z0-9-]+/gi, ' ');
  const secretField = el => el.type === 'password' || SECRET.test(labelOf(el));
  const pageOnly = root => { let t = root.innerText || ''; root.querySelectorAll(OURS).forEach(h => { const x = h.innerText; if (x) t = t.split(x).join(' '); }); return t; };
  // hidden inputs are not what the owner sees: the DCR form's DCRId (00000000-…-000000000000) once read as consumer number 000000000000
  const textOf = root => noExamples(pageOnly(root) + ' ' + [...root.querySelectorAll('input')].filter(i => i.type !== 'hidden' && !secretField(i) && !i.closest(OURS)).map(i => i.value).join(' '));
  const one = (re, root) => { const all = new Set(textOf(root).match(re) || []); return all.size === 1 ? [...all][0] : ''; };
  const zeroish = v => /^\s*0+([.,]0+)?\s*$/.test(v || '');

  function labelled(name, root, valid) {
    const want = name.toLowerCase();
    for (const cell of root.querySelectorAll('td,th,label,span,div')) {
      if (cell.closest(OURS)) continue;   // the helper's own "Consumer number" row is not the page's
      if (cell.children.length > 1 || cell.textContent.replace(/[:*\s]+$/, '').trim().toLowerCase() !== want) continue;
      const next = cell.nextElementSibling;
      const v = next && ((next.querySelector('input') || next).value || next.textContent || '').trim();
      if (v && valid.test(v)) return v;
    }
    return '';
  }

  function tableOf(el) {
    const td = el.closest('td'); const table = td && td.closest('table');
    return table ? { td, table } : null;
  }

  // what a page tells the browser's own autofill about a box, in the words RULES knows
  const AUTOFILL = { tel: 'mobile number', 'tel-national': 'mobile number', email: 'email', 'postal-code': 'pin code',
    'street-address': 'address', 'address-line1': 'address', 'address-level1': 'state', 'address-level2': 'district' };
  function labelOf(el) {
    // a Select2 box (DCR portal) is named by the hidden <select> it stands in for, never by its "Select an option" text
    const s2 = el.closest('.select2-container');
    if (s2 && s2.previousElementSibling && s2.previousElementSibling.tagName === 'SELECT') return labelOf(s2.previousElementSibling);
    const t = [];
    if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) t.push(l.innerText); }
    const wrap = el.closest('label'); if (wrap) t.push(wrap.innerText);
    (el.getAttribute('aria-labelledby') || '').split(' ').forEach(id => { const x = id && document.getElementById(id); if (x) t.push(x.innerText); });
    if (el.getAttribute('aria-label')) t.push(el.getAttribute('aria-label'));
    const explicit = t.length > 0;  // a field that names itself is not named by its neighbours
    const hint = AUTOFILL[(el.getAttribute('autocomplete') || '').toLowerCase()]; if (hint) t.push(hint);
    ['placeholder', 'formcontrolname', 'name'].forEach(a => el.getAttribute(a) && t.push(el.getAttribute(a)));
    let p = el.parentElement;
    for (let i = 0; i < 3 && p && !explicit; i++, p = p.parentElement) {
      const lab = p.querySelector('label, mat-label, .form-label');
      if (lab && !lab.contains(el)) { t.push(lab.innerText); break; }
    }
    const tb = tableOf(el);
    if (tb) {
      // a grid of inputs: the column's header names the field, the heading above names the table
      const head = tb.table.querySelector('tr');
      const th = head && head !== tb.td.parentElement && head.children[tb.td.cellIndex];
      if (th) t.push(th.innerText);
      else if (tb.td.previousElementSibling) t.push(tb.td.previousElementSibling.innerText);
      // Submit Installation step 2 (Dec 2026): the inverter table's columns are just "Manufacturer Name", "Capacity/Rating
      // (in kVA)" and "Quantity" under a heading that is no H tag; kVA is only ever the inverter's
      if (head && /\bkva\b/i.test(head.innerText) && /manufacturer|serial/i.test(head.innerText)) t.push('inverter');
      let h = tb.table.previousElementSibling;
      while (h && !/^H[1-6]$/.test(h.tagName) && !h.querySelector('h1,h2,h3,h4,h5,h6')) h = h.previousElementSibling;
      if (h) t.push(h.innerText);
    }
    // no label, no name: the words just before the box name it. Only then: a dropdown that says "SELECT STATE" is named by
    // that, not by its neighbours (taking the neighbours' words lost the State box on the live Start a new Application)
    if (!t.length) {
      let q = el;
      for (let i = 0; i < 3 && q && !t.length; i++, q = q.parentElement) {
        for (let sib = q.previousSibling; sib && !t.length; sib = sib.previousSibling) {
          const s = (sib.textContent || '').trim(); if (s && s.length < 60) t.push(s);
        }
      }
    }
    // "Add Serial Number for Inverter": the dialog's title says whose serial the box takes
    const dlg = el.closest('[role=dialog],.p-dialog,.modal');
    const dlgTitle = dlg ? ((dlg.querySelector('.p-dialog-title,.p-dialog-header,.modal-title,h1,h2,h3,h4,h5') || {}).innerText || '') : '';
    if (/serial/i.test(dlgTitle) && /inverter/i.test(dlgTitle) && el.tagName === 'INPUT' && el.type === 'text') return 'inverter serial';
    if (otherPerson(el)) t.push('co applicant');
    return norm(t.join(' | ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' '));
  }
  // When a portal names a box in a way no rule knows (a new screen, a changed label), the box itself often says what it
  // takes: an e-mail box, a phone box, a sample number in its placeholder. Used only when no rule matched, and only on
  // the customer's own boxes; on a screen new to the helper it is shown first and filled only on "Fill now".
  const shapeKey = el => {
    const ph = el.placeholder || '', ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (el.type === 'email' || ac === 'email') return 'email';
    if (el.type === 'tel' || ac === 'tel' || ac === 'tel-national') return 'mobile';
    if (/\bNP[-\/]/.test(ph)) return 'application_no';          // "NP-AAAAA00000-00000": the PM Surya Ghar application
    if (/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ph.trim())) return 'ifsc';    // a sample IFSC
    if (ac === 'postal-code') return 'pin';
    if (ac === 'bday') return 'dob';
    return undefined;
  };
  // the loan sites: Jan Samarth and the bank's own (Bank of Maharashtra's Maha Digital Loans), the same loan form
  const LOAN_SITE = /(^|\.)(jansamarth\.in|mahadigitalloans\.bankofmaharashtra\.bank\.in)$/.test(location.hostname);
  const OTHER_PERSON = /co-?\s?applicant|co-?\s?borrower|guarantor|joint applicant/i;
  function otherPerson(el) {
    if (LOAN_SITE && /^(name|dateOfBirth|mobileNumber|relationWith)$/.test(el.getAttribute('formcontrolname') || '')) return true;
    // the nearest block whose own first words name somebody else (a heading or a question just above the boxes)
    for (let p = el.parentElement, i = 0; p && p !== document.body && i < 7; p = p.parentElement, i++) {
      const all = (p.innerText || '').trim();
      if (all.length > 700) break;   // past the small block around the box: the page's own form is not somebody else's
      if (OTHER_PERSON.test(all.slice(0, 120))) return true;
    }
    return false;
  }

  // the field's name as the owner sees it on the page, for "Filled" and "Left for you"
  const shown = el => ((el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.innerText) ||
    el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.closest('.form-group,.fg,.f')?.querySelector('label')?.innerText ||
    el.name || labelOf(el)).replace(/[:*\s]+$/, '').replace(/^(please\s+)?(enter|select)\s+/i, '').trim().slice(0, 50);
  const has = v => v != null && String(v).trim() !== '';
  // the 12 digits; where the portal has three boxes of four, each box gets its own four
  const aadBoxes = () => [...scope().querySelectorAll('input')].filter(x => visible(x) && !x.disabled && aadBox(x));
  const aadPart = (v, el) => { const d = String(v).replace(/\D/g, ''), t = (el.id + ' ' + el.name).toLowerCase(), all = aadBoxes();
    if (all.length <= 1) return d;      // one box takes the whole number
    if (all.length !== 3) return '';    // a split Solara has not seen: left for the person
    const i = /first/.test(t) ? 0 : /second/.test(t) ? 1 : /third/.test(t) ? 2 : all.indexOf(el);
    return i < 0 ? '' : d.slice(i * 4, i * 4 + 4); };
  // the customer chose to give the Virtual ID instead: those boxes are theirs to type
  const vidChosen = root => [...root.querySelectorAll('input[type=radio]')].some(r => r.checked && /virtual id|\bvid\b/.test(labelOf(r)));
  // the Aadhaar as the helper shows it: the last four digits only, as on a masked Aadhaar
  const showVal = (k, v) => k === 'aadhaar' && String(v).replace(/\D/g, '').length === 12 ? 'XXXX XXXX ' + String(v).replace(/\D/g, '').slice(-4)
    : k === 'bank_account' && v ? 'XXXX' + String(v).slice(-4) : v;
  // the bank's login shows "ANS-SOLAR-" beside the box: only the rest is typed
  const jsId = (v, el) => [...(el.parentElement || el).children].some(s => s !== el && /^ANS-SOLAR-?$/i.test((s.innerText || s.textContent || '').trim())) ? String(v).replace(/^ANS-SOLAR-/i, '') : v;
  // 14-03-1981 from the Aadhaar: a date box takes 1981-03-14, a typed box 14/03/1981
  const asDate = (v, el) => { const s = String(v).trim(), y = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})$/);
    const m = y ? [s, y[3], y[2], y[1]] : s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})$/); if (!m) return '';   // only the year, or free text: the person types it
    const d = m[1].padStart(2, '0'), mo = m[2].padStart(2, '0');
    return el.type === 'date' ? `${m[3]}-${mo}-${d}` : `${d}/${mo}/${m[3]}`; };
  // a rule may be tied to the page it is on (its third part): "Contact Number" means the visiting employee only
  // inside the site feasibility form. The page's words are read once per half second, not once per field.
  let pageMemo = { at: 0, t: '' };
  const pageText = () => { if (Date.now() - pageMemo.at > 500) pageMemo = { at: Date.now(), t: norm(scope().innerText || '') }; return pageMemo.t; };
  const ruleFor = (label, page) => { const pg = page === undefined ? pageText() : page;
    const r = RULES.find(([re, , ctx]) => re.test(label) && (!ctx || (typeof ctx === 'function' ? ctx(pg) : ctx.test(pg)))); return r && r[1] !== undefined ? r[1] : LEARNED[location.host + '|' + label]; };   // a rule that says "not known" still lets a taught box through
  // the first heading on the screen: on a stepped form it names the step ("Bank Account Details")
  const mainHead = () => norm(([...document.querySelectorAll('h1,h2,h3,h4')].find(h => visible(h) && !h.closest('#solaraPanel') && (h.innerText || '').trim()) || {}).innerText || '');
  const ownAccountStep = () => /account/i.test(location.pathname + location.hash) || /\baccount details\b/.test(mainHead());   // the bank's site routes by #/...
  let LEARNED = {};   // "<site>|<the field's labels>" -> which Solara value goes there, taught by the owner in the panel
  store.get({ learned: {} }).then(v => { LEARNED = v.learned || {}; });

  function setVal(el, v) {
    if (el.tagName === 'SELECT') {
      const want = norm(v), opts = [...el.options].filter(o => o.value !== '' && !/^select/i.test(o.text.trim()));
      const opt = v === '__only__' ? (opts.length === 1 ? opts[0] : null)
        : opts.find(o => norm(o.text) === want || norm(o.value) === want) ||
          opts.find(o => norm(o.text).length > 3 && (norm(o.text).includes(want) || want.includes(norm(o.text))));
      if (!opt) return false;
      el.value = opt.value;
    } else {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v); // frameworks watch the native setter
    }
    ['input', 'change', 'blur'].forEach(t => el.dispatchEvent(new Event(t, { bubbles: true })));
    el.style.outline = '2px solid #2BB673';
    return true;
  }

  // ---------- custom dropdowns (PrimeNG on the live PM Surya Ghar portal) ----------
  // Open the list with a click, pick the one option whose text matches, check the box now shows it.
  // Proven on the live site's public State and District filter (7 Nov 2026): clicks sent from a page
  // script open the list and the form takes the choice; District unlocks once State is picked.
  const ME = String(Math.random()); document.documentElement.dataset.solaraOwner = ME;
  const isOwner = () => document.documentElement.dataset.solaraOwner === ME;
  const sleep = ms => new Promise((r, no) => setTimeout(() => isOwner() ? r() : no(new Error('replaced by a newer copy')), ms));   // an older copy stops mid-run
  // how fast it works: instant = no animation, fast (default) = quick, smooth = slow and easy to follow
  const PACES = { instant: { char: 0, step: 30, settle: 300, poll: 40 }, fast: { char: 45, step: 550, settle: 1600, poll: 90 }, smooth: { char: 90, step: 1000, settle: 2600, poll: 150 } };   // the owner: "fill it slowly, like a person, with loading time"
  const PACE = { ...PACES.fast };
  let TRUSTED = {};   // "<site><path>|<first heading>" -> when the owner first pressed Fill on that screen
  store.get({ trustedScreens: {} }).then(v => { TRUSTED = v.trustedScreens || {}; });
  try { chrome.storage.onChanged.addListener(ch => { if (ch.trustedScreens) TRUSTED = ch.trustedScreens.newValue || {}; }); } catch (e) { /* skip */ }
  // the portals the helper is made for, and Solara's own practice copies of them
  const PORTAL_SITE = /(^|\.)(pmsuryaghar\.gov\.in|jansamarth\.in|mahadigitalloans\.bankofmaharashtra\.bank\.in|mahadiscom\.in|nise\.res\.in)$/.test(location.hostname) ||
    (/^(127\.0\.0\.1|localhost)$/.test(location.hostname) && /^\/(portal|pmsg|jansamarth|msedcl|dcr)\b/.test(location.pathname));
  const screenKey = () => location.host + location.pathname + '|' + mainHead().slice(0, 60);
  const trustScreen = () => { const k = screenKey(); if (TRUSTED[k]) return; TRUSTED = { ...TRUSTED, [k]: Date.now() };
    const ks = Object.keys(TRUSTED); if (ks.length > 400) ks.sort((a, b) => TRUSTED[a] - TRUSTED[b]).slice(0, ks.length - 400).forEach(x => delete TRUSTED[x]);
    store.set({ trustedScreens: TRUSTED }); };
  let MODE = 'auto';   // 'auto': fills everything by itself. 'manual': shows each value with a Fill button
  store.get({ mode: 'auto' }).then(v => { MODE = v.mode === 'manual' ? 'manual' : 'auto'; });
  store.get({ speed: 'fast' }).then(v => Object.assign(PACE, PACES[v.speed] || PACES.fast));
  try { chrome.storage.onChanged.addListener(ch => { if (ch.mode) MODE = ch.mode.newValue === 'manual' ? 'manual' : 'auto'; if (ch.speed) Object.assign(PACE, PACES[ch.speed.newValue] || PACES.fast); }); } catch (e) { /* skip */ }
  const boxOf = el => el.closest('.p-dropdown, .p-select, mat-select, .mat-select, .ng-select, .select2-container') || el;
  const OPTS = '.p-dropdown-panel li[role=option], .p-select-overlay li[role=option], .cdk-overlay-pane mat-option, .ng-dropdown-panel .ng-option, [role=listbox] [role=option], .select2-results__option';
  const optText = o => norm(o.getAttribute('aria-label') || o.innerText);
  const isLocked = box => box.matches('.p-disabled, .disable-input, [aria-disabled=true], .select2-container--disabled') ||
    !!box.closest('.p-disabled, .disable-input') || box.querySelector('[aria-disabled=true]') !== null;
  // still showing its placeholder ("Select State"): nothing chosen yet, by anyone
  const isEmpty = el => !!boxOf(el).querySelector('.p-placeholder, .mat-select-placeholder, .mat-mdc-select-placeholder, .ng-placeholder, .select2-selection__placeholder') ||
    boxOf(el).matches('.mat-mdc-select-empty, .mat-select-empty') ||
    /^(select|choose|--)/i.test(boxOf(el).innerText.trim());
  let lastCands = [];   // the choices the last pick saw, for the fallback popup
  const optName = o => (o.getAttribute('aria-label') || o.innerText || '').trim();
  // the options on screen now; Select2's "Searching…" line (its list loads from the server) is not one
  const optsNow = () => [...document.querySelectorAll(OPTS)].filter(o => visible(o) && !o.matches('.loading-results, .select2-results__message'));
  async function pickCustom(el, value, mode) {
    const box = boxOf(el), only = value === '__only__', want = only ? '' : norm(value);
    // Select2 (DCR portal) opens on mousedown and takes a choice on mouseup; the others on click
    const sel2 = box.matches('.select2-container'), openEv = sel2 ? 'mousedown' : 'click', pickEv = sel2 ? 'mouseup' : 'click';
    for (let i = 0; i < 40 && isLocked(box); i++) await sleep(PACE.poll * 2);   // waits for the field above it
    if (isLocked(box)) return false;
    // the list above may still be fading out (PrimeNG animates the close); its options must not be read as this one's
    for (let i = 0; i < 30 && [...document.querySelectorAll(OPTS)].some(visible); i++) await sleep(PACE.poll);
    const opener = box.querySelector('.mat-mdc-select-trigger, .mat-select-trigger, .select2-selection') || box;   // a Material select listens on its trigger
    opener.dispatchEvent(new MouseEvent(openEv, { bubbles: true, button: 0 }));
    let opts = [];
    for (let i = 0; i < 50 && !opts.length; i++) { await sleep(PACE.poll); opts = optsNow(); }
    lastCands = opts.map(optName).filter(n => n && !/^no (results|records|data)/i.test(n));
    // a list with its own "Search..." box (Jan Samarth's Occupation, State, District): type the value there slowly, as a
    // person would, let the list narrow, then pick from what is left
    const search = mode !== 'list' && want && [...document.querySelectorAll('.cdk-overlay-pane input, .mat-select-search-input, .p-dropdown-filter, .p-select-filter, .ng-dropdown-panel input, [role=listbox] input, .select2-search__field, input[placeholder^="Search" i]')]
      .find(i => visible(i) && !panel.contains(i) && !i.closest(OURS_SEL) && i !== el);
    if (search) {
      search.focus(); search.select && search.select(); document.execCommand('delete');
      for (const ch of String(value)) {
        search.focus();
        if (!document.execCommand('insertText', false, ch)) { setVal(search, search.value + ch); }
        await sleep(Math.max(90, PACE.char || 0));
      }
      await sleep(Math.max(500, PACE.settle / 2));
      for (let i = 0; i < 20; i++) { opts = optsNow(); if (opts.length) break; await sleep(PACE.poll); }
    }
    if (mode === 'list') {   // only read the choices, then close the list again
      if ([...document.querySelectorAll(OPTS)].some(visible)) { if (sel2) opener.dispatchEvent(new MouseEvent(openEv, { bubbles: true, button: 0 })); else box.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
      return lastCands;
    }
    let hit = only ? (opts.length === 1 ? opts : []) : opts.filter(o => optText(o) === want);   // Branch: taken only when it is the one choice
    if (hit.length !== 1 && !only) hit = opts.filter(o => optText(o).length > 3 && (optText(o).includes(want) || want.includes(optText(o))));
    if (hit.length > 1 && new Set(hit.map(optText)).size === 1) hit = [hit[0]];   // the same name listed twice (Pune, Pune): one choice, take the first
    if (hit.length !== 1) {   // none or several: close the list again and leave it to the owner
      if ([...document.querySelectorAll(OPTS)].some(visible)) { if (sel2) opener.dispatchEvent(new MouseEvent(openEv, { bubbles: true, button: 0 })); else box.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
      return false;
    }
    const chosen = optText(hit[0]);
    hit[0].dispatchEvent(new MouseEvent(pickEv, { bubbles: true, button: 0 }));
    for (let i = 0; i < 20 && !norm(box.innerText).includes(chosen); i++) await sleep(PACE.poll);
    if (!norm(box.innerText).includes(chosen)) return false;
    box.style.outline = '2px solid #2BB673';
    return true;
  }

  // ---------- jQuery UI date picker (the DCR form's Date) ----------
  // The box takes no typing: it opens a calendar on focus. Step the months with its arrows, then click the day, as a
  // person does. Returns true, or the reason it could not ('later than the calendar allows' for a greyed-out day).
  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  async function pickDate(el, v) {
    const s = String(v).trim(), a = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/), b = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})$/);
    const [yy, mm, dd] = a ? [+a[1], +a[2], +a[3]] : b ? [+b[3], +b[2], +b[1]] : [0, 0, 0];
    if (!yy) return 'not a date';
    const cal = () => { const x = document.getElementById('ui-datepicker-div'); return x && visible(x) ? x : null; };
    el.scrollIntoView({ block: 'center', behavior: 'auto' }); el.blur(); el.focus();   // the calendar opens on focus
    for (let i = 0; i < 20 && !cal(); i++) await sleep(PACE.poll);
    if (!cal()) return 'the calendar did not open';
    // on any failure the calendar is shut again with its own Done button (it only closes the calendar)
    const fail = why => { const closeBtn = cal() && cal().querySelector('.ui-datepicker-close'); if (closeBtn) closeBtn.click(); return why; };
    for (let step = 0; step < 120; step++) {   // up to ten years either way
      const c = cal(); if (!c) return fail('the calendar closed');
      const shownM = MONTHS.indexOf(norm(c.querySelector('.ui-datepicker-month')?.innerText || '')), shownY = +(c.querySelector('.ui-datepicker-year')?.innerText || 0);
      if (shownM < 0 || !shownY) return fail('the calendar has no month shown');
      const diff = (yy * 12 + mm - 1) - (shownY * 12 + shownM);
      if (!diff) break;
      const arrow = c.querySelector(diff < 0 ? '.ui-datepicker-prev' : '.ui-datepicker-next');
      if (!arrow || arrow.classList.contains('ui-state-disabled')) return fail(diff > 0 ? 'later than the calendar allows' : 'earlier than the calendar allows');
      arrow.click(); await sleep(PACE.poll);
    }
    const day = [...(cal()?.querySelectorAll(`td[data-month="${mm - 1}"][data-year="${yy}"]`) || [])].find(td => +(td.innerText || '').trim() === dd);
    if (!day || day.getAttribute('data-handler') !== 'selectDay') return fail('that day is greyed out in the calendar');   // a greyed-out day has no handler
    day.click();
    for (let i = 0; i < 10 && !el.value; i++) await sleep(PACE.poll);
    if (!el.value) return fail('the calendar did not take the day');
    el.style.outline = '2px solid #2BB673';
    return true;
  }

  // ---------- the customer login's tracker ----------
  // Ten stages, each "Upload Agreement / Completed / 07-11-2026 7:23 pm" (seen 7 Nov 2026). Turned into
  // the same "Stage (State)" words as the vendor's list, for the first stage not Completed.
  // the 2024 manual's names for the same stages, in case a page still shows them
  const STAGES = ['Registration', 'Application', 'Feasibility', 'Vendor Selection', 'Upload Agreement', 'Installation',
    'Inspection', 'Project Commissioning', 'Subsidy Request', 'Subsidy Disbursal', 'Consumer Registered',
    'Application Submission', 'Feasibility Approval', 'Work Start', 'Solar Installation Details'];
  const STAGE_RE = new RegExp(`\\b(${STAGES.map(s => s.replace(' ', '\\s+')).join('|')})\\s*` +
    '(Completed|In\\s+Progress|Pending|Rejected|Returned?|Not\\s+Redeemed|Redeemed|Disbursed)\\b', 'gi');
  const APP_RE = /\bNP-[A-Z0-9]+-\d{6,}\b/g;
  function trackerRows() {
    const cards = new Set(), w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) {
      if (!/^\s*Subsidy\s+Disbursal\s*$/i.test(w.currentNode.nodeValue) || panel.contains(w.currentNode)) continue;
      let p = w.currentNode.parentElement;   // up to the card that also shows its application number
      while (p && p !== document.body && !(p.innerText.match(APP_RE) || []).length) p = p.parentElement;
      if (p && p !== document.body) cards.add(p);
    }
    return [...cards].map(card => {
      const nums = new Set(card.innerText.match(APP_RE));
      const st = [...card.innerText.matchAll(STAGE_RE)].map(m => [m[1], m[2]].map(s => s.replace(/\s+/g, ' ')));
      if (nums.size !== 1 || st.length < 5) return null;   // not a tracker we can read for sure: leave it
      const cur = st.find(([, s]) => !/^completed$/i.test(s)) || st[st.length - 1];
      return { app_no: [...nums][0], status: `${cur[0]} (${cur[1]})` };
    }).filter(Boolean);
  }

  // ---------- the problem cases (K4): said plainly, recorded once, nothing filed twice ----------
  // [kind, what the portal shows, what the owner does now]
  const TROUBLE = [
    ['session', /session\s+(has\s+)?(expired|timed?\s*out(?!\s*in\b))|you have been logged out|please log\s?in again|login again to continue/i,
      'The portal logged you out. Log in again and open the same page. Solara still has everything, and it checks what is already filed before filling again.'],
    ['otp_wrong', /(incorrect|invalid|wrong|mismatch(ed)?)\s+(otp|code)|(otp|code)\s+(is\s+|has\s+)?(incorrect|invalid|wrong|expired)/i,
      'The code was not accepted. Ask the customer to read the newest SMS again, slowly; an older SMS will not work. Nothing was filed, and what is filled stays.'],
    ['otp_resend', /new (otp|code) has been sent|(otp|code) (has been )?re-?sent|resent successfully/i,
      'A new code is on its way. Use only the newest SMS.'],
  ];
  const told = new Set();
  const trouble = root => {
    const text = root.innerText || '';
    const hit = TROUBLE.find(([, re]) => re.test(text));
    if (!hit) return '';
    const key = hit[0] + '|' + location.href;
    if (!told.has(key)) {
      told.add(key);
      recalled().then(rec => ask({ type: 'report', body: { customer_id: rec ? rec.cid : '', event: 'problem', kind: hit[0], page: location.host + location.pathname } }));
    }
    return `<div id="solaraTrouble" data-kind="${hit[0]}" style="margin-top:8px;padding:8px;border-radius:7px;background:#3A2E12;color:#F2C879">${hit[2]}</div>`;
  };
  // an OTP box still empty, with the portal's own Resend button beside it
  const resendHint = root => {
    const otp = [...root.querySelectorAll('input')].find(el => visible(el) && /otp|one.?time/i.test(labelOf(el)) && !el.value);
    const btn = otp && [...root.querySelectorAll('button,a,input[type=submit]')].find(b => visible(b) && /resend/i.test(b.innerText || b.value || ''));
    return btn ? '<div style="margin-top:6px;color:#8FA3B2">No SMS after a minute? Press the portal\'s <b>Resend OTP</b> yourself and use only the newest code.</div>' : '';
  };
  // the internet went away mid-form: nothing is lost, and nothing is sent twice when it is back
  let offlineSince = 0;
  addEventListener('offline', () => {
    offlineSince = Date.now();
    say('<div id="solaraOffline" style="margin-top:6px;padding:8px;border-radius:7px;background:#3A2E12;color:#F2C879">' +
      '<b>The internet is off.</b> Nothing is lost: what is filled stays on this page. When it is back, Solara reads the page again and checks what the portal already has before anything is filled or marked again.</div>');
  });
  addEventListener('online', () => {
    if (!offlineSince) return;
    offlineSince = 0;
    recalled().then(rec => ask({ type: 'report', body: { customer_id: rec ? rec.cid : '', event: 'problem', kind: 'offline', page: location.host + location.pathname } }));
    safeScan();
  });

  // ---------- the two logins side by side ----------
  // The vendor and the customer login open in two tabs; what one finishes, the other is told.
  const APPROVE_STEPS = 'In the customer login: Action &rarr; Submit Agreement Details &rarr; Approve &rarr; tick the declaration ' +
    '&rarr; the customer reads you the SMS code &rarr; you press Verify &amp; Approve.';
  const here = location.host + '/' + location.pathname.split('/')[1];
  let handoff = null;
  const banner = () => handoff && handoff.from !== here && Date.now() - handoff.at < 30 * 60 * 1000 ?
    `<div id="solaraHandoff" style="margin-top:6px;padding:8px;border-radius:7px;background:#12303A;color:#BFE9D9">${esc(handoff.text)}</div>` : '';
  const tell = text => store.set({ handoff: { text, from: here, at: Date.now() } });
  async function markApproved(cid, name, el) {
    const rep = await ask({ type: 'report', body: { customer_id: cid, event: 'customer_approved' } });
    el.textContent = rep.ok ? 'Saved in Solara: approved by the customer' : 'NOT saved: ' + rep.error;
    if (rep.ok) tell(`${name} approved the agreement. Milestone 1 is done; installation can start.`);
  }

  // ---------- the vendor's application lists ----------
  // My Application and Vendor Consent: read every row and bring the customers Solara knows up to date.
  function listRows(table) {
    const head = [...table.rows[0].cells].map(c => norm(c.innerText));
    const ai = head.findIndex(h => /application (no|number)/.test(h)), si = head.findIndex(h => /^status/.test(h));
    if (ai < 0) return null;
    return { status: si >= 0, rows: [...table.rows].slice(1).map(r => ({ app_no: (r.cells[ai] || {}).innerText?.trim(),
      status: si >= 0 ? (r.cells[si] || {}).innerText?.trim() : '' })).filter(r => /^NP-/i.test(r.app_no || '')) };
  }
  async function listMode(list) {
    if (!list.status) {   // Vendor Consent: these are waiting for the owner's approval, nothing to save yet
      say(`<div style="margin-top:4px">${list.rows.length} application(s) waiting for your approval here.</div>` +
        '<div style="margin-top:6px;color:#8FA3B2">Approve each one yourself. Then open My Application: Solara reads it and updates every customer.</div>');
      return;
    }
    say('Reading the list for Solara…');
    const r = await ask({ type: 'report', body: { event: 'portal_list', page: location.host + location.pathname, rows: list.rows } });
    if (!r.ok) { say(`<span style="color:#F2A6A0">Solara was not updated: ${esc(r.error)}</span>` + btn('solaraRetry', 'Try again'));
      panel.querySelector('#solaraRetry').onclick = safeScan; return; }
    say(`<div id="solaraList" style="margin-top:4px">` + stepsHtml(r.data || {}, `Read ${list.rows.length} application(s). Nothing new for Solara.`) + '</div>');
    stepsWire(r.data || {}, list.rows.length);
  }
  // what reading a list changed in Solara, and the customer approvals that come next
  const stepsHtml = (d, nothing) =>
      ((d.updated || []).length ? `<b>Solara updated:</b>` + d.updated.map(u => `<div style="margin-top:3px">${esc(u.name)}: ${esc(u.what)}</div>`).join('')
        : nothing) +
      ((d.problems || []).length ? `<div style="margin-top:6px;color:#F2C879">` + d.problems.map(u => `${esc(u.name)}: ${esc(u.what)}`).join('<br>') + '</div>' : '') +
      ((d.unknown || []).length ? `<div style="margin-top:6px;color:#8FA3B2">Statuses Solara does not know yet (nothing changed): ${esc(d.unknown.join(', '))}</div>` : '') +
      (d.seen || []).filter(s => s.next && s.next.act === 'approve').map(s =>
        `<div style="margin-top:8px;padding:8px;border-radius:7px;background:#12303A"><b>${esc(s.name)}: the customer approves next</b>` +
        `<div style="margin-top:3px;color:#BFE9D9">${APPROVE_STEPS}</div>` +
        `<button data-approved="${esc(s.id)}" data-name="${esc(s.name)}" style="display:block;width:100%;margin-top:8px;padding:8px;border:0;border-radius:7px;cursor:pointer;font-weight:700;background:#24343F;color:#E8EEF2">I pressed Verify &amp; Approve: mark it approved</button></div>`).join('');
  function stepsWire(d, rows) {
    panel.querySelectorAll('[data-approved]').forEach(b => b.onclick = () => markApproved(b.dataset.approved, b.dataset.name, b));
    if ((d.updated || []).some(u => /approved/.test(u.what))) tell(d.updated.filter(u => /approved/.test(u.what)).map(u => u.name).join(', ') +
      ' approved the agreement on the portal. Installation can start.');
    // the customer login shows one customer: the approval dialog opened from here is theirs
    if (rows === 1 && (d.seen || []).length === 1)
      store.set({ current: { cid: d.seen[0].id, at: Date.now(), picked: true } });
  }

  // the box's own rules, from its accept= and the words beside it ("File format only accepts PDF. Maximum Size: 500kB")
  function boxRules(input) {
    const near = ((input.closest('.fg,.form-group,td,li') || input.parentElement || {}).innerText || '') + ' ' + (input.title || '');
    const acc = (input.accept || '').toLowerCase();
    const pdfOnly = (acc.includes('pdf') && !/jpe?g|png|image/.test(acc)) || /(only accepts?|only)\s+pdf|pdf\s+only/i.test(near);
    const m = near.match(/max(?:imum)?\.?\s*(?:file\s*)?size[^0-9]{0,15}(\d+(?:\.\d+)?)\s*(kb|mb)/i);
    return { to: pdfOnly ? 'pdf' : '', max_kb: m ? Math.round(parseFloat(m[1]) * (/mb/i.test(m[2]) ? 1024 : 1)) : 0 };
  }
  async function attach(input, msg) {
    const f = await ask({ ...msg, ...boxRules(input) });
    if (!f || !f.ok) { attach.err = (f && f.error) || ''; return false; }
    const bin = Uint8Array.from(atob(f.b64), ch => ch.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bin], f.name, { type: f.type || 'application/pdf' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.style.outline = '2px solid #2BB673';
    return true;
  }

  // the radio questions on this page: [{question, radios}]
  function stepOf(root) {
    const t = (root.innerText || '').toLowerCase();
    if (/site feasibility report/.test(t)) return 'sfr';
    if (/submit solar rooftop installation|installation details/.test(t)) return 'installation';
    if (/dcr details|dcr verification/.test(t)) return 'dcr';
    if (LOAN_SITE || /jansamarth|jan samarth/.test(t)) return 'loan';
    if (/upload agreement/.test(t)) return 'agreement_uploaded';
    return '';
  }

  // a copy of the page as the owner sees it, kept by Solara as the receipt; secrets blanked
  function snapshot() {
    const src = [...document.querySelectorAll('input,select,textarea')];
    const clone = document.documentElement.cloneNode(true);
    const dst = [...clone.querySelectorAll('input,select,textarea')];
    src.forEach((el, i) => {
      const d = dst[i]; if (!d) return;
      const secret = secretField(el);
      if (el.tagName === 'SELECT') [...d.options].forEach((o, j) => j === el.selectedIndex ? o.setAttribute('selected', '') : o.removeAttribute('selected'));
      else if (el.type === 'checkbox' || el.type === 'radio') el.checked ? d.setAttribute('checked', '') : d.removeAttribute('checked');
      else if (el.type === 'file') d.replaceWith(Object.assign(document.createElement('b'), { textContent: [...(el.files || [])].map(f => f.name).join(', ') || '(no file)' }));
      else if (el.tagName === 'TEXTAREA') d.textContent = secret ? '' : el.value;
      else d.setAttribute('value', secret ? '' : el.value);
    });
    clone.querySelectorAll('#solaraPanel,script,noscript,iframe').forEach(n => n.remove());
    let css = '';
    for (const sh of document.styleSheets) { try { css += [...sh.cssRules].map(r => r.cssText).join('\n'); } catch { /* another origin's stylesheet */ } }
    clone.querySelectorAll('link,style').forEach(n => n.remove());
    const head = clone.querySelector('head') || clone;
    head.insertAdjacentHTML('beforeend', `<style>${css.replace(/<\//g, '')}</style>`);
    return clone.outerHTML.slice(0, 2500000);
  }

  // ---------- portal lists: read each row's status (no clicks) ----------
  function statusLists(root) {
    const out = { pmsg: [], msedcl: [] };
    for (const table of root.querySelectorAll('table,[role=table],[role=grid]')) {
      const rows = [...table.querySelectorAll('tr,[role=row]')];
      const cells = r => [...r.querySelectorAll('th,td,[role=columnheader],[role=cell],[role=gridcell]')];
      const head = rows.find(r => r.querySelector('th,[role=columnheader]'));
      if (!head) continue;
      const h = cells(head).map(c => norm(c.innerText));
      const at = re => h.findIndex(x => re.test(x));
      const iApp = at(/application number/), iSt = at(/^status|workflow status/), iId = at(/application id/), iDoc = at(/document status/),
            iCon = at(/consumer number/);
      for (const r of rows) {
        if (r === head) continue;
        const c = cells(r);
        if (iApp >= 0 && iSt >= 0 && c[iSt]) {
          const app = (r.innerText.match(NP) || [])[0];
          if (app) out.pmsg.push({ ref: app, status: c[iSt].innerText.trim(), consumer_no: iCon >= 0 && c[iCon] ? c[iCon].innerText.trim() : '' });
        } else if (iId >= 0 && iDoc >= 0 && c[iDoc]) {
          out.msedcl.push({ ref: c[iId].innerText.trim(), status: c[iDoc].innerText.trim(), consumer_no: iCon >= 0 && c[iCon] ? c[iCon].innerText.trim() : '' });
        }
      }
    }
    return out;
  }

  let sentLists = '', lastStatus = '', lastSteps = null;
  async function statusMode(lists) {
    const key = JSON.stringify(lists);
    if (key === sentLists && lastStatus) { say(lastStatus); if (lastSteps) stepsWire(...lastSteps); return; }   // the same list again: no second post
    const parts = [];
    let steps = null;
    for (const portal of ['pmsg', 'msedcl']) {
      if (!lists[portal].length) continue;
      const r = await ask({ type: 'status', body: { portal, rows: lists[portal] } });
    if (!r || !r.ok) { say(`<span style="color:#F2A6A0">${esc((r && r.error) || 'No answer from Solara.')}</span>`); return; }
      parts.push(`Read ${lists[portal].length} status${lists[portal].length > 1 ? 'es' : ''}: <b>${r.data.matched.length}</b> updated in Solara` +
        (r.data.unknown.length ? `, <span style="color:#F2C879">${r.data.unknown.length} not in Solara</span>` : ''));
      if (r.data.steps) steps = r.data.steps;
    }
    panel.dataset.statuses = String(lists.pmsg.length + lists.msedcl.length);
    sentLists = key;
    lastStatus = `<div style="margin-top:6px">${parts.join('<br>')}</div>` + (steps ? `<div id="solaraList" style="margin-top:6px">${stepsHtml(steps, '')}</div>` : '') +
      `<div style="margin-top:6px;color:#8FA3B2;font-size:11px">Read only. Nothing on the portal was clicked.</div>`;
    say(lastStatus);
    lastSteps = steps ? [steps, lists.pmsg.length] : null;
    if (steps) stepsWire(steps, lists.pmsg.length);
  }

  // ---------- the panel ----------
  const panel = document.createElement('div');
  panel.id = 'solaraPanel';
  panel.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:2147483647;width:310px;max-height:72vh;' +
    'overflow:auto;background:#0F1B24;color:#E8EEF2;font:13px/1.4 system-ui,Arial,sans-serif;' +
    'border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.35);padding:12px';
  const btn = (id, text, primary) => `<button id="${id}" style="display:block;width:100%;margin-top:8px;padding:8px;border:0;border-radius:7px;` +
    `cursor:pointer;font-weight:700;${primary ? 'background:#2BB673;color:#04150D' : 'background:#24343F;color:#E8EEF2'}">${text}</button>`;
  const say = html => { if (offlineSince && !/solaraOffline/.test(html)) return;
    const root = scope();
    html = trouble(root) + resendHint(root) + html;
    panel.innerHTML = `<div style="display:flex;justify-content:space-between;gap:10px"><b style="color:#5FD3A8">Solara co-pilot</b><span style="color:#5E7180;font-size:10px;align-self:center;flex:1">${esc(BUILD)}</span>` +
    `<span><span id="solaraMin" style="cursor:pointer;color:#8FA3B2;margin-right:10px" title="Make smaller or bigger">&#8211;</span>` +
    `<span id="solaraRescan" style="cursor:pointer;color:#8FA3B2" title="Read this page again">&#8635;</span></span></div>` +
    `<div id="solaraBody">${banner()}${html}` +
    `<div style="margin-top:8px;text-align:right"><a href="#" id="solaraLayout" style="color:#8FA3B2;font-size:11px">Send this page's layout to Solara</a></div></div>`; dodge(); };
  const note = (html, color) => `<div style="margin-top:6px;color:${color || '#8FA3B2'}">${html}</div>`;
  document.body.appendChild(panel);
  // the detailed panel: always on the vendor side and the other portals (it carries the mark-as-filed, attach and
  // problem messages); on the customer login the island leads, unless the owner asks for the panel in the options
  store.get({ classic: false }).then(v => { panel.style.display = v.classic || !/^consumer\./.test(location.host) ? '' : 'none'; });
  let minimised = false;
  panel.addEventListener('click', e => { if (e.target.id === 'solaraRescan') { forgetCopies(); pbDone = false; pbAsked = false; sessionStorage.removeItem('solaraPress:fetch'); if (startModal()) { startModalFlow(true); } else safeScan(); } if (e.target.id === 'solaraMin') { minimised = !minimised; dodge(); }
    if (e.target.id === 'solaraLayout') { e.preventDefault(); sendLayout(e.target); } });
  // the portal's own buttons stay reachable: the panel moves to the other corner, or folds to its
  // title bar, when it would cover a Submit, Save & Next, Upload or Approve button
  const portalButtons = () => [...document.querySelectorAll('button,input[type=submit],input[type=button],input[type=checkbox],a')].filter(b =>
    !panel.contains(b) && !b.closest('#solaraToast,#solaraFallback') && visible(b) && (b.type === 'checkbox' || /submit|next|save|upload|approve|final|login|search/i.test(b.innerText || b.value || '')));
  const CORNERS = [['right', 'bottom'], ['left', 'bottom'], ['right', 'top'], ['left', 'top']];
  // boxesToo: after a fill the person works on the page (a consent to tick, a choice to make), so the open top bar must
  // not sit on any of the page's boxes either
  const islandCovers = boxesToo => { const t = document.querySelector('#solaraToast'); if (!t) return false; const p = t.getBoundingClientRect();
    const under = b => { const r = b.getBoundingClientRect(); return r.width > 0 && r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top; };
    return portalButtons().some(under) || (!!boxesToo && [...document.querySelectorAll('input,select,textarea')].some(el => el.type !== 'hidden' && !panel.contains(el) && visible(el) && under(el))); };
  function dodge() {
    const body = panel.querySelector('#solaraBody');
    const keep = portalButtons().map(b => b.getBoundingClientRect());
    const covers = () => { const p = panel.getBoundingClientRect();
      return keep.some(r => r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top); };
    // the corner chosen in the options first, then the others
    const g = (+LAYOUT.gap || 14) + 'px', pref = [LAYOUT.panelH === 'left' ? 'left' : 'right', LAYOUT.panelV === 'top' ? 'top' : 'bottom'];
    const order = [pref, ...CORNERS.filter(c => c[0] !== pref[0] || c[1] !== pref[1])];
    const at = ([x, y]) => Object.assign(panel.style, { left: x === 'left' ? g : 'auto', right: x === 'right' ? g : 'auto',
      top: y === 'top' ? g : 'auto', bottom: y === 'bottom' ? g : 'auto' });
    if (body) body.style.display = minimised ? 'none' : '';
    for (const c of order) { at(c); if (!covers()) return; }
    if (body) body.style.display = 'none'; // folded to its title bar; press – to open it again
    for (const c of order) { at(c); if (!covers()) return; }
  }
  addEventListener('scroll', () => dodge(), { passive: true });
  addEventListener('resize', () => dodge());
  // the panel grows when a fill reports back or a list opens: step off the portal's buttons again
  try { new ResizeObserver(() => dodge()).observe(panel); } catch (e) { /* an old browser: scroll and resize still do it */ }

  // For mapping a real portal page in the live session: field names, types and list choices only.
  // What is typed in a field is never read; neither is the page's text.
  async function sendLayout(link) {
    const short = s => String(s ?? '').trim().slice(0, 80);
    const els = [...document.querySelectorAll('input,select,textarea,' + CUSTOM)].filter(el => visible(el) && !panel.contains(el) &&
      el.type !== 'hidden' && !(el.matches(CUSTOM) && el.querySelector('input,select')));
    const fields = els.slice(0, 200).map(el => ({ tag: el.tagName.toLowerCase(), type: short(el.type || el.getAttribute('role')),
      label: short(shown(el)), all_labels: short(labelOf(el)), rule: (k => k === null ? 'never' : k || 'no rule')(ruleFor(labelOf(el))), id: short(el.id),
      name: short(el.name || el.getAttribute('formcontrolname')), placeholder: short(el.placeholder), required: !!el.required,
      options: el.tagName === 'SELECT' ? [...el.options].slice(0, 60).map(o => short(o.text)) : undefined,
      section: short((() => { for (let n = el; n && n !== document.body; n = n.parentElement) { const h = n.querySelector('h1,h2,h3,h4,h5,legend,.card-title,.mat-card-title'); if (h && !h.contains(el)) return h.innerText; } return ''; })()) }));
    const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,legend')].filter(h => visible(h) && !panel.contains(h)).slice(0, 30).map(h => short(h.innerText)).filter(Boolean);
    const buttons = [...document.querySelectorAll('button,[role=button],input[type=submit]')].filter(b => visible(b) && !panel.contains(b))
      .slice(0, 40).map(b => short(b.innerText || b.value || b.getAttribute('aria-label')));
    link.textContent = 'Sending…';
    const r = await ask({ type: 'report', body: { event: 'page_layout', page: short(location.host + location.pathname + location.hash),
      title: short(document.title), headings, fields, buttons } });
    link.textContent = r.ok ? `Sent: ${fields.length} fields` : 'Not sent: ' + r.error;
  }

  // ---------- the co-pilot toast (top centre) ----------
  const toastCss = document.createElement('style');
  toastCss.textContent = '@keyframes solaraPulse{0%,100%{box-shadow:0 0 0 0 rgba(43,182,115,.55)}50%{box-shadow:0 0 0 9px rgba(43,182,115,0)}}' +
    '@keyframes solaraSpin{to{transform:rotate(360deg)}}.solara-ring{outline:3px solid #2BB673!important;outline-offset:3px;animation:solaraPulse 1.2s ease-in-out infinite}';
  document.head.appendChild(toastCss);
  // The island. Collapsed it is a small pill that says what is happening; a click opens a bento grid with the
  // customer, the steps, the values being filled and the buttons (Fill, Fetch Details, Next, Retry).
  let toastEl, toastTimer, hiddenNow = true;
  const LAYOUT = { islandV: 'top', islandH: 'center', panelV: 'bottom', panelH: 'right', gap: 14 };
  const ISL = { fresh: false, phase: 'idle', open: false, kind: 'idle', msg: '', progress: null, cust: null, steps: [], tiles: [], pend: null, actions: {} };
  const FONT = '-apple-system,BlinkMacSystemFont,"SF Pro Display","SF Pro Text",Inter,"Segoe UI",system-ui,sans-serif';
  const islCss = document.createElement('style');
  islCss.textContent = `
  #solaraToast{font-family:${FONT};-webkit-font-smoothing:antialiased;color:#F5F5F7;background:rgba(22,22,24,.82);backdrop-filter:blur(30px) saturate(180%);-webkit-backdrop-filter:blur(30px) saturate(180%);
    border:1px solid rgba(255,255,255,.12);box-shadow:0 22px 60px -18px rgba(0,0,0,.65),0 2px 6px rgba(0,0,0,.25);cursor:pointer;user-select:none}
  #solaraToast *{box-sizing:border-box}
  #solaraToast .si-head{display:flex;align-items:center;gap:10px}
  #solaraToast .si-msg{flex:1;font-weight:600;letter-spacing:-.01em}
  #solaraToast .si-chev{opacity:.55;transition:transform .35s cubic-bezier(.32,.72,0,1);font-size:12px}
  #solaraToast.open .si-chev{transform:rotate(180deg)}
  #solaraToast .si-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px;cursor:default}
  #solaraToast .si-tile{background:rgba(255,255,255,.07);border-radius:18px;padding:12px 14px;min-width:0}
  #solaraToast .fresh .si-tile{animation:siIn .5s cubic-bezier(.32,.72,0,1) both;animation-delay:calc(var(--i,0) * 45ms)}
  #solaraToast .si-2{grid-column:span 2}
  #solaraToast .si-k{font-size:11px;font-weight:500;color:rgba(245,245,247,.55);letter-spacing:.02em;text-transform:uppercase}
  #solaraToast .si-v{font-size:15px;font-weight:600;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #solaraToast .si-cust{display:flex;align-items:center;gap:12px}
  #solaraToast .si-av{width:40px;height:40px;border-radius:50%;background:linear-gradient(135deg,#0A84FF,#5E5CE6);display:grid;place-items:center;font-weight:700;font-size:16px;flex:0 0 auto}
  #solaraToast .si-steps{display:flex;flex-wrap:wrap;gap:6px}
  #solaraToast .si-step{display:flex;align-items:center;gap:6px;padding:5px 10px;border-radius:99px;background:rgba(255,255,255,.08);font-size:12px;font-weight:500;color:rgba(245,245,247,.7);transition:all .3s}
  #solaraToast .si-step.doing{background:rgba(10,132,255,.25);color:#fff}
  #solaraToast .si-step.done{background:rgba(48,209,88,.2);color:#7CE8A0}
  #solaraToast .si-step.fail{background:rgba(255,69,58,.22);color:#FF8A80}
  #solaraToast .si-dot{width:8px;height:8px;border-radius:50%;background:rgba(255,255,255,.35);flex:0 0 auto}
  #solaraToast .doing .si-dot{background:#0A84FF;animation:siPulse 1s infinite}
  #solaraToast .done .si-dot{background:#30D158}
  #solaraToast .fail .si-dot{background:#FF453A}
  #solaraToast .si-tile.ok .si-v{color:#7CE8A0}
  #solaraToast .si-tile.warn .si-v{color:#FFB84D}
  #solaraToast .si-tile.doing .si-v{color:#64B5FF}
  #solaraToast .si-act{display:flex;gap:8px;flex-wrap:wrap}
  #solaraToast .si-btn{border:0;border-radius:99px;padding:9px 16px;font:600 13px ${FONT};cursor:pointer;background:rgba(255,255,255,.12);color:#F5F5F7;transition:transform .15s,background .2s}
  #solaraToast .si-btn:hover{background:rgba(255,255,255,.2)}
  #solaraToast .si-btn:active{transform:scale(.96)}
  #solaraToast .si-btn.pri{background:#0A84FF;color:#fff}
  #solaraToast .si-btn.pri:hover{background:#2B96FF}
  #solaraToast .si-btn.ok{background:#30D158;color:#06210F}
  #solaraToast .si-btn[disabled]{opacity:.4;cursor:not-allowed}
  #solaraToast .si-link{background:none;border:0;color:#64B5FF;font:500 12px ${FONT};cursor:pointer;padding:0}
  #solaraToast .si-pick{display:flex;align-items:center;gap:10px;width:100%;border:0;background:rgba(255,255,255,.07);color:#F5F5F7;border-radius:14px;padding:10px 12px;margin-top:6px;cursor:pointer;text-align:left;font:500 13px ${FONT}}
  #solaraToast .si-pick:hover{background:rgba(255,255,255,.14)}
  @keyframes siIn{from{opacity:0;transform:translateY(10px) scale(.96);filter:blur(4px)}}
  @keyframes siMsg{from{opacity:0;transform:translateY(6px);filter:blur(3px)}}
  @keyframes siPop{0%{transform:scale(.97);box-shadow:0 0 0 0 rgba(10,132,255,.45)}55%{transform:scale(1.025)}100%{transform:scale(1);box-shadow:0 0 0 10px rgba(10,132,255,0)}}
  @keyframes siPopOk{0%{transform:scale(.97);background:rgba(48,209,88,.42)}55%{transform:scale(1.03)}100%{transform:scale(1);background:rgba(255,255,255,.07)}}
  @keyframes siShine{to{background-position:-200% 0}}
  #solaraToast .si-msg.swap{animation:siMsg .5s cubic-bezier(.22,1,.36,1)}
  #solaraToast .si-tile.pop{animation:siPop .8s cubic-bezier(.22,1,.36,1)}
  #solaraToast .si-tile.ok.pop{animation:siPopOk .9s cubic-bezier(.22,1,.36,1)}
  #solaraToast .si-tile.doing{background:rgba(10,132,255,.16)}
  @keyframes siPulse{50%{box-shadow:0 0 0 5px rgba(10,132,255,0)}0%{box-shadow:0 0 0 0 rgba(10,132,255,.6)}}`;
  document.head.appendChild(islCss);

  function islandPlace(hidden) {
    if (!toastEl) return;
    const { islandV, islandH, gap } = LAYOUT, g = (+gap || 14) + 'px';
    toastEl.style.top = islandV === 'top' ? g : 'auto'; toastEl.style.bottom = islandV === 'bottom' ? g : 'auto';
    toastEl.style.left = islandH === 'left' ? g : islandH === 'center' ? '50%' : 'auto'; toastEl.style.right = islandH === 'right' ? g : 'auto';
    const x = islandH === 'center' ? '-50%' : '0', y = hidden ? (islandV === 'top' ? '-140px' : '140px') : '0';
    toastEl.style.transform = `translate(${x},${y}) scale(${hidden ? .92 : 1})`; toastEl.style.opacity = hidden ? '0' : '1';
  }
  const STEP_GLYPH = { todo: '', doing: '', done: '', fail: '' };
  let renderQ = 0;
  function islandRender() { if (!renderQ) renderQ = requestAnimationFrame(() => { renderQ = 0; islandDraw(); }); }
  function islandDraw() {
    if (!toastEl) {
      toastEl = document.createElement('div'); toastEl.id = 'solaraToast'; toastEl.setAttribute('role', 'status');
      toastEl.style.cssText = 'position:fixed;z-index:2147483647;display:flex;flex-direction:column;overflow:hidden;' +
        'transition:transform .8s cubic-bezier(.22,1,.36,1),opacity .45s ease,padding .6s cubic-bezier(.22,1,.36,1),border-radius .6s cubic-bezier(.22,1,.36,1),width .7s cubic-bezier(.22,1,.36,1)';
      toastEl.oninput = e => { if (!e.target.matches('.si-find')) return; const q = norm(e.target.value);
        toastEl.querySelectorAll('[data-pickcust]').forEach(b => { b.style.display = !q || b.dataset.find.includes(q) ? '' : 'none'; }); };
      toastEl.onclick = e => { if (!e.isTrusted) return;
        if (e.target.closest('[data-isl="task"]')) { e.stopPropagation(); toggleTask(); return; }
        if (e.target.closest('[data-isl="subinst"]')) { e.stopPropagation(); if (ISL.actions.subinst) ISL.actions.subinst(); return; }
        if (e.target.closest('[data-isl="vendorgo"]')) { e.stopPropagation(); runVendorNow(); return; }
        if (e.target.closest('[data-isl="vendorlogin"]')) { e.stopPropagation(); window.open('https://vendor.pmsuryaghar.gov.in/', '_blank', 'noopener'); return; }
        if (e.target.closest('[data-isl="sendfields"]')) { e.stopPropagation(); sendLayout(e.target.closest('[data-isl="sendfields"]')); return; }
        if (e.target.closest('[data-isl="choose"],[data-isl="change"]')) { e.stopPropagation(); pick(undefined, true); return; }   // always there: who is this for
        const b = e.target.closest('[data-isl]');
        if (b) { e.stopPropagation(); const f = ISL.actions[b.dataset.isl]; if (f && !b.disabled) f(); return; }
        const f1 = e.target.closest('[data-fill1]');
        if (f1) { e.stopPropagation(); if (ISL.actions.fillOne) ISL.actions.fillOne(f1.dataset.fill1); return; }
        const pc = e.target.closest('[data-pickcust]');
        if (pc) { e.stopPropagation(); islandPick(pc.dataset.pickcust); return; }
        if (e.target.closest('.si-grid,.si-find')) return;
        ISL.open = !ISL.open; ISL.fresh = ISL.open; islandRender();
      };
      document.body.appendChild(toastEl); islandPlace(true);
    }
    const k = ISL.kind, open = ISL.open, compact = !open && k === 'idle';
    const dot = { idle: '<span class="si-dot" style="background:#30D158;box-shadow:0 0 0 3px rgba(48,209,88,.25)"></span>',
      busy: '<span style="width:15px;height:15px;border:2px solid rgba(255,255,255,.25);border-top-color:#fff;border-radius:50%;animation:solaraSpin .8s linear infinite;flex:0 0 auto"></span>',
      ok: '<span style="width:20px;height:20px;border-radius:50%;background:#30D158;color:#06210F;display:grid;place-items:center;font-size:12px;font-weight:800;flex:0 0 auto">&#10003;</span>',
      warn: '<span style="width:20px;height:20px;border-radius:50%;background:#FF9F0A;color:#1A1203;display:grid;place-items:center;font-size:12px;font-weight:800;flex:0 0 auto">!</span>' }[k] || '';
    toastEl.classList.toggle('open', open);
    toastEl.style.padding = compact ? '7px 14px' : open ? '14px 16px 16px' : '11px 18px 12px';
    toastEl.style.borderRadius = open ? '32px' : compact ? '999px' : '26px';
    toastEl.style.width = open ? 'min(540px,94vw)' : 'auto'; toastEl.style.maxWidth = 'min(580px,94vw)';
    toastEl.style.fontSize = compact ? '12.5px' : '14px';
    const swap = ISL.lastMsg !== ISL.msg; ISL.lastMsg = ISL.msg;
    let html = `<div class="si-head">${dot}<span class="si-msg${swap ? ' swap' : ''}">${ISL.msg || 'Solara'}</span>` + (k === 'idle' && !open ? '' : '<span class="si-chev">&#9660;</span>') + '</div>';
    if (k === 'busy' && ISL.progress != null)
      html += `<div style="height:3px;border-radius:3px;background:rgba(255,255,255,.15);margin-top:7px"><div style="height:100%;width:${Math.round(ISL.progress * 100)}%;background:linear-gradient(90deg,#0A84FF,#64D2FF,#0A84FF);background-size:200% 100%;animation:siShine 1.6s linear infinite;border-radius:3px;transition:width .7s cubic-bezier(.22,1,.36,1)"></div></div>`;
    if (open) {
      let i = 0; const T = (cls, inner) => `<div class="si-tile ${cls}" style="--i:${i++}">${inner}</div>`;
      html += `<div class="si-grid${ISL.fresh ? ' fresh' : ''}">`; ISL.fresh = false;
      if (ISL.pend && !ISL.cust) {
        html += T('si-2', '<div class="si-k">Who are you filling for?</div>' + (ISL.pend.length > 6 ? '<input class="si-find" placeholder="Type a name or a number" style="width:100%;box-sizing:border-box;margin-top:8px;padding:8px 10px;border-radius:10px;border:0;background:rgba(255,255,255,.12);color:#F5F5F7;font:inherit">' : '') +
        (ISL.pend.length ? '<div style="max-height:42vh;overflow:auto">' + ISL.pend.map(x => `<button class="si-pick" data-pickcust="${esc(x.id)}" data-find="${esc(norm(x.name + ' ' + x.id + ' ' + (x.consumer_no || '')))}"><span class="si-av" style="width:32px;height:32px;font-size:13px">${esc((x.name || '?')[0])}</span><span><b>${esc(x.name)}</b><br><span style="opacity:.6;font-size:11.5px">${esc(x.id)}${x.consumer_no ? ' &middot; ' + esc(x.consumer_no) : ''}${x.here ? ' &middot; next for this page' : ''}</span></span></button>`).join('') + '</div>' : '<div style="opacity:.6;margin-top:6px">There is no customer in Solara yet.</div>'));
      } else {
        if (ISL.cust) html += T('si-2', `<div class="si-cust"><div class="si-av">${esc((ISL.cust.name || '?')[0])}</div><div style="flex:1;min-width:0"><div class="si-k">Filling for</div><div class="si-v">${esc(ISL.cust.name)}</div><div style="opacity:.55;font-size:12px">${esc(ISL.cust.id)}</div></div><button class="si-link" data-isl="change">Change</button></div>`);
        if (ISL.steps.length) html += T('si-2', '<div class="si-steps">' + ISL.steps.map(x => `<span class="si-step ${x.s}"><span class="si-dot"></span>${esc(x.l)}</span>`).join('') + '</div>');
        ISL.tiles.forEach(t => { const b1 = ISL.actions.fillOne && t.v && t.s !== 'ok' && t.s !== 'doing' ? `<button class="si-btn pri" data-fill1="${esc(t.k)}" style="padding:6px 12px;font-size:12px">Fill</button>` : '';
          html += T((t.s || '') + (t.fx ? ' pop' : ''), `<div style="display:flex;align-items:center;gap:8px"><div style="min-width:0;flex:1"><div class="si-k">${esc(t.l)}</div><div class="si-v" title="${esc(showVal(t.k, t.v) || '')}">${esc(showVal(t.k, t.v) || '—')}</div></div>${b1}</div>`); t.fx = false; });
        const A = ISL.actions, btns = [];
        if (!ISL.cust) btns.push('<button class="si-btn pri" data-isl="choose">Choose the customer</button>');
        btns.push('<button class="si-btn" data-isl="sendfields">Send page fields</button>');
        if (/#\/signed-in\/find-vendor/i.test(location.href) || /find a vendor/i.test(document.body.innerText)) btns.push('<button class="si-btn pri" data-isl="vendorgo">Find and select vendor</button>');
        if (/^vendor\./.test(location.host)) btns.push(`<button class="si-btn${TASK && TASK.name ? ' pri' : ''}" data-isl="task">${TASK && TASK.name ? 'Mode: Submit installation (on)' : 'Mode: Submit installation'}</button>`);
        if (A.subinst) btns.push('<button class="si-btn pri" data-isl="subinst">Submit installation</button>');
        if (A.fill) btns.push('<button class="si-btn pri" data-isl="fill">Fill now</button>');
        if (A.retry) btns.push('<button class="si-btn" data-isl="retry">Retry</button>');
        if (A.fetch) btns.push('<button class="si-btn" data-isl="fetch">Fetch Details</button>');
        if (A.next) btns.push('<button class="si-btn ok" data-isl="next">Next</button>');
        if (/pmsuryaghar\.gov\.in$/.test(location.host) && !/^vendor\./.test(location.host)) btns.push('<button class="si-btn" data-isl="vendorlogin">Vendor login</button>');
        if (A.more) btns.push('<button class="si-btn" data-isl="more">More</button>');
        // which helper this is (its version, and the time it was copied when Solara runs from source), small, at the end of the row
        if (btns.length) html += T('si-2', '<div class="si-act">' + btns.join('') + `<span style="margin-left:auto;align-self:center;opacity:.4;font-size:10px">${esc(BUILD)}</span></div>`);
      }
      html += '</div>';
    }
    if (toastEl.__h !== html) { toastEl.__h = html; toastEl.innerHTML = html; }
    hiddenNow = false; islandPlace(false);
  }
  function tip(html, kind, ms, progress) {   // kind: 'idle' | 'busy' | 'ok' | 'warn'
    ISL.msg = html; ISL.kind = kind || 'busy'; ISL.progress = progress == null ? null : progress; islandRender();
    clearTimeout(toastTimer); if (ms) toastTimer = setTimeout(() => { if (!ISL.open) { hiddenNow = true; islandPlace(true); } }, ms);
  }
  const hideTip = () => { hiddenNow = true; islandPlace(true); };
  const setSteps = names => { ISL.steps = names.map(l => ({ l, s: 'todo' })); islandRender(); };
  const stepSet = (i, st) => { if (ISL.steps[i]) { ISL.steps[i].s = st; islandRender(); } };
  const TILE_KEYS = [['state', 'State'], ['district', 'District'], ['discom', 'Company'], ['consumer_no', 'Consumer no.']];
  const setTiles = c => { ISL.tiles = TILE_KEYS.map(([k, l]) => ({ k, l, v: (c.values && c.values[k]) || '', s: '' })); islandRender(); };
  const tileName = p => p.key === 'aadhaar' ? 'Aadhaar number' : shown(p.el);
  const tileSet = (k, st, v) => { const t = ISL.tiles.find(x => x.k === k); if (t) { if (t.s !== st) t.fx = true; t.s = st; if (v != null) t.v = v; islandRender(); } };
  async function islandPick(id) {
    const was = (ISL.pend || []).find(x => x.id === id) || {};
    Object.keys(sessionStorage).filter(k => k.startsWith('solaraAuto:')).forEach(k => sessionStorage.removeItem(k));   // a deliberate pick is a new go-ahead
    await store.set({ current: { cid: id, at: Date.now(), picked: true }, run: { cid: id, at: Date.now(), registered: !!was.application_no } });
    ISL.pend = null; ISL.cust = null; pbDone = false; pbAsked = false; tip('Getting the customer ready…', 'busy');
    const r = await ask({ type: 'lookup', cid: id });
    if (r.ok) { keep(id, r.data); ISL.cust = { name: r.data.name, id }; setTiles(r.data); }
    sessionStorage.removeItem('solaraRun:' + id); sessionStorage.removeItem('solaraPress:fetch');   // choosing a customer on purpose is a new run
    if (startModal()) startModalFlow(true); else scan();
  }
  // where the panel and the bottom box sit comes from the options page (top / bottom, left / right, distance)
  function applyLayout() {
    const { panelV, panelH, gap } = LAYOUT, g = (+gap || 14) + 'px';
    dodge();   // the panel: the chosen corner, unless it would sit on one of the portal's own buttons
    const fb = document.getElementById('solaraFallback');   // the help box sits on the other side, so the two never overlap
    if (fb) { fb.style.top = panelV === 'top' ? g : 'auto'; fb.style.bottom = panelV === 'bottom' ? g : 'auto';
      fb.style.left = panelH === 'right' ? g : 'auto'; fb.style.right = panelH === 'left' ? g : 'auto'; }
    islandPlace(hiddenNow);
  }
  store.get({ islandV: 'top', islandH: 'center', panelV: 'bottom', panelH: 'right', gap: 14 }).then(v => { Object.assign(LAYOUT, v); applyLayout(); });
  // a field is found again by its meaning, because the portal re-draws parts of the dialog after a dropdown changes
  const freshInput = key => [...scope().querySelectorAll('input')].find(el => visible(el) && !el.readOnly && !el.disabled &&
    !['hidden', 'checkbox', 'radio', 'submit', 'button', 'password', 'file'].includes(el.type) && !humanOnly(el) && ruleFor(labelOf(el)) === key) || null;
  // Yes / No questions drawn as radio buttons: grouped by name, the question read from the nearest label, each option by its own label
  const radioText = r => {
    const own = ((r.id && document.querySelector(`label[for="${CSS.escape(r.id)}"]`)?.innerText) || r.closest('label')?.innerText || r.getAttribute('aria-label') || '').trim();
    if (own) return own;
    const w = r.closest('.p-radiobutton'), host = w && (w.parentElement || w);
    const sib = w && ((w.nextElementSibling && (w.nextElementSibling.innerText || '').trim()) || ((host.querySelector('label') || {}).innerText || '').trim());
    if (sib) return sib;
    return r.value === 'true' ? 'Yes' : r.value === 'false' ? 'No' : (r.value || '');
  };
  function radioGroups(root) {
    const help = helpForm(), all = [...root.querySelectorAll('input[type=radio]')].filter(r => !(help && help.contains(r))), by = new Map();
    all.forEach((r, i) => { if (r.disabled) return; const k = r.name || (r.closest('[role=radiogroup]') || {}).id || 'g' + i; if (!by.has(k)) by.set(k, []); by.get(k).push(r); });
    return [...by.values()].map(rs => {
      let q = '', p = rs[0].closest('[role=radiogroup],fieldset,.p-field,.form-group,.field,.col,div');
      for (let i = 0, p2 = rs[0].closest('[role=radiogroup],mat-radio-group') || rs[0].parentElement; i < 5 && p2 && !q; i++, p2 = p2.parentElement) {
        let t = p2.innerText || ''; rs.forEach(r => { const o = radioText(r); if (o) t = t.split(o).join(' '); });
        t = t.replace(/\s+/g, ' ').trim(); if (t.length > 8 && t.length < 260) q = t;
      }
      for (let i = 0; i < 5 && p && !q; i++, p = p.parentElement) {
        const l = [...p.querySelectorAll('label,legend,h5,h6,.p-field > span')].find(e => !rs.some(r => e.contains(r)) && !rs.some(r => radioText(r) === (e.innerText || '').trim()) && (e.innerText || '').trim().length > 6);
        if (l) q = l.innerText.trim();
      }
      const camel = (rs[0].name || '').replace(/([a-z])([A-Z])/g, '$1 $2');   // roofLoadCapacity -> roof Load Capacity
      return { key: ruleFor(norm(q)) || ruleFor(norm(camel)) || (YESNO.find(([re]) => re.test(norm(q))) || [])[1], q: q.replace(/[*:\s]+$/, '') || camel, rs, opts: rs.map(r => ({ el: r, text: radioText(r) })) };
    });
  }
  function pickRadio(g, value) {
    const o = g.opts.find(x => norm(x.text) === norm(value)); if (!o) return false;
    if (o.el.checked) return true;
    (o.el.closest('.p-radiobutton') || o.el).click(); if (!o.el.checked) o.el.click();   // a plain click: the portal's own handler picks it
    return o.el.checked;
  }
  // The vendor's equipment certification on the Site Feasibility Report. It is the one declaration that is ticked, and only
  // because the owner turned the switch on in the options; the customer's declarations are never ticked.
  const CERT_RE = /certify that the proposed equipment/i;
  function certBox(root) {
    return [...root.querySelectorAll('input[type=checkbox]')].find(el => {
      if (/certification/i.test((el.closest('p-checkbox') || {}).getAttribute?.('formcontrolname') || '')) return true;   // the portal's own name for it
      let p = el;
      for (let i = 0; i < 6 && p; i++, p = p.parentElement) { const t = p.innerText || ''; if (t.length < 600 && CERT_RE.test(t)) return true; }
      return false;
    }) || null;
  }
  function tickCert(el) {
    if (el.checked) return true;
    const w = el.closest('.p-checkbox');
    ((w && w.querySelector('.p-checkbox-box')) || w || el).click(); if (!el.checked) el.click();   // the portal's checkbox answers a click on its box
    return el.checked;
  }
  // Manual mode: the Fill button next to one value. Dropdowns are picked by their text, boxes are typed.
  async function fillOne(c, key) {
    if (key === 'certify') { const el = certBox(scope()); tileSet('certify', 'doing'); tileSet('certify', el && tickCert(el) ? 'ok' : 'warn'); return; }
    const v = c.values && c.values[key]; if (!has(v)) return;
    tileSet(key, 'doing');
    let ok = false;
    try {
      const rg = radioGroups(scope()).find(x => x.key === key), cu = rg ? null : customsIn(scope()).find(x => x.key === key);
      if (rg) ok = pickRadio(rg, v);
      else if (cu) ok = isEmpty(cu.el) ? await pickCustom(cu.el, v) : true;
      else if (key === 'aadhaar') {   // the number may sit in three boxes: each gets its own four digits
        const boxes = vidChosen(scope()) ? [] : aadBoxes(); ok = boxes.length > 0;
        for (const el of boxes) { const part = aadPart(v, el); if (!has(part)) { ok = false; continue; } if (el.value !== part) ok = !!(await typeInto(el, part)) && el.value === part && ok; }
      }
      else { const el = freshInput(key); if (el) { ok = !el.value || el.value === String(v) ? true : false; if (!el.value) ok = !!(await typeInto(el, v)) && el.value === String(v); } }
    } catch (e) { ok = false; }
    tileSet(key, ok ? 'ok' : 'warn', ok ? null : 'not found or not accepted');
  }
  // type it in character by character, the way a person would, so it is easy to follow
  async function typeInto(el, value) {
    const v = String(value);
    el.scrollIntoView({ block: 'center', behavior: PACE.char > 10 ? 'smooth' : 'auto' }); el.focus && el.focus();
    const amount = /^\d{4,}(\.\d+)?$/.test(v) && /amount|income|cost|contribution|price|\binr\b|rupee/.test(labelOf(el)), same = () => el.value.replace(/[^\d.]/g, '') === v;
    if (PACE.char && v.length <= 24 && !amount) for (let i = 1; i < v.length; i++) { setVal(el, v.slice(0, i)); await sleep(PACE.char); }
    if (amount) return typeAmount(el, v, same);
    return setVal(el, v);
  }
  // An amount box that writes Indian commas as you type (Jan Samarth: 178000 -> 1,78,000). Putting the whole number in at
  // once lets the box's formatter move the caret and keep only "1". So it is typed like a person: one digit at a time,
  // the caret at the end each time, a short pause for the box to reformat, then checked; on a mismatch cleared and typed again.
  async function typeAmount(el, v, same) {
    const end = () => { try { const n = el.value.length; el.setSelectionRange(n, n); } catch (e) { /* number box */ } };
    for (let attempt = 1; attempt <= 3; attempt++) {
      el.focus(); el.select && el.select();
      document.execCommand('delete'); if (el.value) setVal(el, '');
      await sleep(120);
      for (const ch of v) {
        el.focus(); end();
        if (!document.execCommand('insertText', false, ch)) setVal(el, el.value + ch);   // as a key press: the box's own input handler runs
        await sleep(Math.max(70, PACE.char || 0));
      }
      el.dispatchEvent(new Event('change', { bubbles: true })); el.blur && el.blur();
      await sleep(250);
      if (same()) return true;
    }
    return false;   // still not right after three tries: the tile says "not accepted" and the person types it
  }

  // ---------- the fallback popup at the bottom ----------
  // Anything the co-pilot cannot fill by itself lands here: a typed value for a field Solara has no data
  // for, and a choice from the page's own list for a dropdown (also when several options match).
  // Everything in it is the owner's own input; it fills the page and, where Solara has a field, Solara.
  // ---------- suggestions ("mini AI", all plain rules, no model) ----------
  // For a field Solara has no exact value for: look through everything Solara knows about the customer and
  // offer the values whose names share words with the field's label. A dropdown is also matched against the
  // customer's address: a district named in the address is the likely district.
  const STOP = new Set(['the', 'of', 'no', 'number', 'enter', 'select', 'please', 'name', 'and', 'for', 'your', 'code', 'details']);
  const words = t => norm(t).split(' ').filter(w => w.length > 2 && !STOP.has(w));
  function suggestFor(c, label) {
    const want = new Set(words(label)); if (!want.size) return [];
    const l = norm(label), fits = v => /e ?mail/.test(l) ? /^\S+@\S+\.\S+$/.test(v) : /mobile|phone/.test(l) ? /^\d{10}$/.test(v) : /pin ?code|pincode/.test(l) ? /^\d{6}$/.test(v) : /ifsc/.test(l) ? /^[A-Z]{4}0[A-Z0-9]{6}$/i.test(v) : true;
    const pool = [...(c.fields || []).map(f => [f.label, f.value]), ...Object.entries(c.values || {}).filter(([k]) => k !== 'aadhaar' && k !== 'bank_account').map(([k, v]) => [k.replace(/_/g, ' '), v])];
    const seen = new Set(), out = [];
    pool.map(([k, v]) => ({ v: String(v ?? '').trim(), hits: words(k).filter(w => want.has(w)).length }))
      .filter(x => x.hits && x.v && x.v.length < 80 && fits(x.v)).sort((a, b) => b.hits - a.hits)
      .forEach(x => { if (!seen.has(x.v)) { seen.add(x.v); out.push(x.v); } });
    return out.slice(0, 3);
  }
  const addressText = c => norm([c.values && c.values.address, c.values && c.values.place,
    ...(c.fields || []).filter(f => /address|place/i.test(f.label)).map(f => f.value)].join(' '));
  let fallbackItems = [];
  // retry the dropdowns that have a Solara value but could not be chosen yet (the portal lists the
  // distribution companies only after the district is picked)
  async function retryPending(c, customs) {
    for (const x of customs) {
      if (x.key && has(c.values[x.key]) && isEmpty(x.el) && await pickCustom(x.el, c.values[x.key])) {
        fallbackItems.forEach(it => { if (it.el === x.el) it.done = true; });
        panel.querySelector('#solaraFilled')?.insertAdjacentHTML('beforeend', `<div style="margin-top:4px;color:#5FD3A8">${esc(x.label)}: filled.</div>`);
      }
    }
    showFallback(c);
  }
  ['focusin', 'focusout', 'keydown', 'keyup', 'keypress', 'mousedown'].forEach(t => window.addEventListener(t, e => {
    const b = document.getElementById('solaraFallback'); if (b && b.contains(e.target)) e.stopImmediatePropagation();   // a modal dialog would steal the focus back
  }, true));
  const fbBox = () => {
    let b = document.getElementById('solaraFallback');
    if (!b) {
      b = document.createElement('div'); b.id = 'solaraFallback';
      b.style.cssText = 'position:fixed;z-index:2147483646;width:min(520px,calc(100vw - 370px));min-width:300px;max-height:46vh;overflow:auto;' +
        'background:#3A2E12;color:#F7E3B0;font:14px/1.4 system-ui,Arial,sans-serif;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.4);padding:12px';
      document.body.appendChild(b); setTimeout(applyLayout, 0);
    }
    return b;
  };
  const FILE_NAMES = { bill: 'Electricity bill', aadhaar: 'Aadhaar', passbook: 'Bank passbook', roof: 'Roof photographs', agreement: 'Signed agreement', quotation: 'Quotation' };
  const fbInput = 'flex:1;min-width:0;padding:8px;border-radius:6px;border:0;color:#04150D;font-size:15px';
  function showFallback(c) {
    const box = fbBox();
    fallbackItems = fallbackItems.filter(i => !i.done);
    if (!fallbackItems.length) { box.remove(); if (lastFill) { lastFill.left = []; lastFill.failed = []; forwardStep(); } return; }
    const typed = {};   // keep what is being typed or chosen across a redraw
    box.querySelectorAll('[data-fbv],[data-fbf]').forEach(e => { typed[e.dataset.fbv !== undefined ? 'v' + e.dataset.fbv : 'f' + e.dataset.fbf] = e.value; });
    box.innerHTML = `<div style="display:flex;justify-content:space-between"><b>Solara needs your help with ${fallbackItems.length} field(s)</b>` +
      `<span id="fbClose" style="cursor:pointer" title="Hide">&#10005;</span></div>` + fallbackItems.map((it, i) =>
      `<div style="margin-top:8px"><div style="font-size:12px">${esc(it.label)}${it.why ? ` &middot; <span style="opacity:.8">${esc(it.why)}</span>` : ''}</div><div style="display:flex;gap:6px;margin-top:3px">` +
      (it.type === 'file' ? `<input type="file" data-fbfile="${i}" style="${fbInput};background:#fff">`
        : it.type === 'text' ? `<input data-fbv="${i}" style="${fbInput}" autocomplete="off">`
        : it.options ? `<input data-fbf="${i}" placeholder="type to narrow the list" style="width:36%;${fbInput}"><select data-fbv="${i}" style="${fbInput}">${it.options.map(o => `<option>${esc(o)}</option>`).join('')}</select>`
        : `<button data-fbload="${i}" style="${fbInput};cursor:pointer;font-weight:700">Show the choices</button>`) +
      (it.type === 'text' || it.options ? `<button data-fbgo="${i}" style="border:0;border-radius:6px;padding:6px 14px;cursor:pointer;font-weight:700;font-size:15px">Fill</button>` : '') +
      '</div>' + ((it.suggest || []).length ? `<div style="margin-top:4px;font-size:12px">Suggested: ${it.suggest.map((v, j) =>
        `<button data-fbs="${i}|${j}" style="border:0;border-radius:12px;padding:3px 10px;margin-right:4px;cursor:pointer;background:#F2C879;color:#04150D;font-weight:700">${esc(v)}</button>`).join('')}</div>` : '') +
      '<div data-fbmsg="' + i + '" style="font-size:12px;margin-top:2px"></div></div>').join('');
    box.querySelectorAll('[data-fbv],[data-fbf]').forEach(e => { const k = e.dataset.fbv !== undefined ? 'v' + e.dataset.fbv : 'f' + e.dataset.fbf; if (typed[k] !== undefined && typed[k] !== '') e.value = typed[k]; });
    box.querySelector('#fbClose').onclick = () => box.remove();
    const note = (i, t, bad) => { const m = box.querySelector(`[data-fbmsg="${i}"]`); m.textContent = t; m.style.color = bad ? '#F2A6A0' : '#9FE3C1'; };
    box.querySelectorAll('[data-fbfile]').forEach(inp => inp.onchange = () => {   // the owner picks the file; it goes into the portal's box
      const i = +inp.dataset.fbfile, it = fallbackItems[i], f = inp.files[0]; if (!f) return;
      const dt = new DataTransfer(); dt.items.add(f); it.el.files = dt.files; it.el.dispatchEvent(new Event('change', { bubbles: true }));
      it.el.style.outline = '2px solid #2BB673'; it.done = true; note(i, 'Attached ' + f.name); setTimeout(() => showFallback(c), 700);
    });
    box.querySelectorAll('[data-fbs]').forEach(b => b.onclick = () => {   // one tap on a suggestion fills it
      const [i, j] = b.dataset.fbs.split('|').map(Number), field = box.querySelector(`[data-fbv="${i}"]`), v = fallbackItems[i].suggest[j];
      if (field.tagName === 'SELECT') { const o = [...field.options].find(x => x.text === v); if (o) field.value = o.value; else return; } else field.value = v;
      box.querySelector(`[data-fbgo="${i}"]`).onclick();
    });
    box.querySelectorAll('[data-fbf]').forEach(f => f.oninput = () => {   // narrow a long list (36 states) while typing
      const sel = box.querySelector(`[data-fbv="${f.dataset.fbf}"]`), q = norm(f.value);
      [...sel.options].forEach(o => { o.hidden = !!q && !norm(o.text).includes(q); });
      const first = [...sel.options].find(o => !o.hidden); if (first) sel.value = first.value;
    });
    box.querySelectorAll('[data-fbload]').forEach(b => b.onclick = async () => {
      const it = fallbackItems[+b.dataset.fbload]; b.textContent = 'Reading the list…';
      const names = await pickCustom(it.el, '', 'list');
      if (names && names.length) { it.options = names; showFallback(c); } else b.textContent = 'The page would not show its list. Pick it on the page.';
    });
    box.querySelectorAll('[data-fbgo]').forEach(b => b.onclick = async () => {
      const i = +b.dataset.fbgo, it = fallbackItems[i], v = box.querySelector(`[data-fbv="${i}"]`).value.trim();
      if (!v) { note(i, 'Type or choose a value first.', true); return; }
      let ok;
      if (it.type === 'text') { ok = setVal(it.el, v); if (ok) it.el.dataset.solaraHuman = '1'; }
      else ok = await pickCustom(it.el, v);
      if (!ok) { note(i, 'The page did not take that. Pick it on the page itself.', true); return; }
      it.done = true;
      if (it.type === 'select' && c._customs) await retryPending(c, c._customs);
      if (it.type === 'select' && c._refill) {   // changing a dropdown makes the portal clear the fields below it: type them again, then fetch again
        tip('Filling the consumer number again…', 'busy'); await sleep(400);
        await c._refill();
        if (await running()) { sessionStorage.removeItem('solaraPress:fetch:' + location.href); if (openApplyCard('fetch')) { tip('Pressing <b>Fetch Details</b> again…', 'busy'); await sleep(1500); } }
      }
      const rep = await ask({ type: 'report', body: { customer_id: c.customer_id, event: 'detail', key: it.key, value: v } });
      if (rep.ok && rep.data && rep.data.saved && c.values) c.values[it.key] = v;   // the next page of this visit has it too
      note(i, rep.ok ? 'Filled' + (rep.data && rep.data.saved ? ', and saved in Solara.' : '.') : 'Filled. Solara did not save it: ' + rep.error);
      setTimeout(() => showFallback(c), 900);
    });
  }

  // `picked` means the owner chose this customer in the panel on purpose; that choice is respected
  const remember = async c => { const { current } = await store.get('current');
    // a finished registration is not carried to the next blank form; only an explicit pick keeps it
    if (c.application_no && !(current && current.cid === c.customer_id && current.picked)) {
      if (current && current.cid === c.customer_id) store.remove('current');
      return;
    }
    store.set({ current: { cid: c.customer_id, at: Date.now(), picked: !!(current && current.cid === c.customer_id && current.picked) } }); };
  const recalled = async () => { const { current } = await store.get('current');
    return current && Date.now() - current.at < 45 * 60 * 1000 ? { cid: current.cid, picked: !!current.picked } : null; };
  // the application number nearest to what the owner last clicked (a row's Action menu): the
  // dialog it opens often does not repeat whose it is
  document.addEventListener('click', e => {
    if (panel.contains(e.target)) return;
    for (let p = e.target; p && p !== document.body; p = p.parentElement) {
      const m = new Set(noExamples((p.innerText || '').slice(0, 4000)).match(NP) || []);
      if (m.size === 1) { chrome.storage.local.set({ clicked: { app: [...m][0], at: Date.now(), site: site() } }); return; }
      if (m.size > 1) return;
    }
  }, true);
  const site = () => location.host + '/' + location.pathname.split('/')[1];
  const clicked = async () => { const { clicked: c, current } = await chrome.storage.local.get(['clicked', 'current']);
    return c && c.site === site() && Date.now() - c.at < 10 * 60 * 1000 && !(current && current.at > c.at) ? c.app : ''; };

  let scanId = 0, busy = false, sig = '';
  const signature = () => { const r = scope(); return location.href + '|' + (r === document.body ? 'page' : 'dialog') + '|' +
    [...r.querySelectorAll('input,select,textarea')].filter(el => visible(el) && !el.closest('#solaraPanel,#solaraToast,#solaraFallback')).length + '|' +   // the page's own boxes, never the panel's
    ((r.innerText || '').match(/submitted successfully|generated successfully|reference no|not available in your stock/i) || [''])[0] + '|' +
    (TROUBLE.find(([, re]) => re.test(r.innerText || '')) || [''])[0]; };  // a portal message alone (wrong OTP, logged out) is a new page

  // a re-read asked for a moment from now never interrupts a fill that started meanwhile
  const rescanSoon = ms => setTimeout(() => { if (!busy && !fillBusy && !pbActive) safeScan(); }, ms);
  // a problem on a page the co-pilot has not seen before is shown, never swallowed
  const safeScan = () => scan().catch(err => { busy = false; panel.dataset.err = String(err && err.stack || err).slice(0, 400);
    say(note(`Co-pilot could not read this page: ${esc(err && err.message || err)}. Press &#8635; to try again.`, '#F2A6A0')); });
  // After Start, the owner has typed the OTP and CAPTCHA and is signed in. Exactly three buttons are
  // ever pressed for the owner, each once per page address, and none of them submits anything:
  //   card  : the "Apply for Solar Rooftop" card (opens the form)
  //   vendor: "Yes" on "do you want your vendor to fill the application" (the owner's standing answer)
  //   fetch : "Fetch Details", which only loads the bill's data into the form
  const PRESS = {
    card: { find: 'a,button,[role=button],div,span,h1,h2,h3,h4,p', text: /apply\s+for\s+(a\s+)?solar\s+roof\s*top/i, up: 'a,button,[role=button],[routerlink],.card,[class*=card]' },
    vendor: { find: 'button,[role=button]', text: /^\s*yes\s*$/i, needs: /vendor[^.]{0,40}fill/i },
    fetch: { find: 'button,[role=button]', text: /^\s*fetch\s+details\s*$/i },
    forward: { find: 'button,[role=button],input[type=submit]', text: /^\s*(save\s*(&|and)\s*continue|upload\s*(&|and)?\s*(continue)?|next|submit(\s+application)?)\s*$/i },
  };
  const PAGE_T0 = Date.now();
  const profileOpen = () => !!profileDialog();
  // right after the login the portal needs a few seconds to show its profile box: Apply is not pressed before that has been seen or has not come
  const profileMayAppear = () => /(^|\.)consumer\./.test(location.host) && !sessionStorage.getItem('solaraProfileSeen') && Date.now() - PAGE_T0 < 7000;
  function openApplyCard(kind) {
    if (profileOpen() || profileMayAppear()) return false;   // the profile first; Apply only after it is saved
    const spec = PRESS[kind], seenKey = 'solaraPress:' + kind + (kind === 'fetch' ? '' : ':' + location.href);
    if (!spec || Date.now() - (+sessionStorage.getItem(seenKey) || 0) < (kind === 'fetch' ? 600000 : 1e12)) return false;   // Fetch is rate-limited by the portal: once, never because the URL changed
    if (spec.needs && !spec.needs.test(scope().innerText)) return false;
    const hit = [...document.querySelectorAll(spec.find)]
      .filter(el => visible(el) && !panel.contains(el) && !el.disabled && spec.text.test((el.innerText || '').trim()) && (el.innerText || '').length < 120)
      .sort((x, y) => x.innerText.length - y.innerText.length)[0];
    if (!hit) return false;
    sessionStorage.setItem(seenKey, String(Date.now()));
    (spec.up && hit.closest(spec.up) || hit).click();
    return true;
  }
  // The portal's forward button. Pressed only when the owner turned "Press Next / Submit for me" on in the
  // options AND the page is fully filled: nothing missing, nothing waiting in the popup, OTP and CAPTCHA typed,
  // and any declaration box ticked by the person (a consent is never ticked for them).
  function forwardButton(root) {
    const spec = PRESS.forward;
    return [...root.querySelectorAll(spec.find)].filter(el => visible(el) && !panel.contains(el) && !el.disabled &&
      spec.text.test(((el.innerText || el.value || '') + '').trim()))[0] || null;
  }
  function readyToPress(root, left, failed) {
    const pending = fallbackItems.filter(i => !i.done).map(i => i.label);
    if (pending.length) return pending.join(', ') + ' still to fill in the box below';
    if (left.length || failed.length) return 'some fields are still empty';
    if ([...root.querySelectorAll('input')].some(el => visible(el) && !el.value && !el.readOnly && humanOnly(el) && el.type !== 'password'))
      return 'the OTP or CAPTCHA is still to be typed';
    if ([...root.querySelectorAll('input[type=checkbox]')].some(el => visible(el) && !el.checked && /declar|agree|consent|guideline|terms/i.test(labelOf(el) + ' ' + (el.closest('label,div') || {}).innerText)))
      return 'the declaration is still to be ticked by you';
    return '';
  }
  // a click the way a mouse sends it, so the portal's framework reacts
  const realClick = el => { ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(t => el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window }))); };
  const waitFor = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(250); } return ''; };
  const digits = v => String(v || '').replace(/\D/g, '');
  const customsIn = root => [...root.querySelectorAll(CUSTOM)].filter(el => visible(el) && !el.closest('select') && !el.querySelector('input:not([type=hidden]),select'))
    .map(el => { const key = ruleFor(labelOf(el)); return key === null ? null : { el, key, label: shown(el) || key }; }).filter(Boolean);
  const shownOf = el => (boxOf(el).innerText || '').trim().split('\n')[0];
  // the Start a new Application box always asks State, District, Company, in that order: a dropdown whose label cannot be
  // read is taken by its place, but only when the box shows exactly those three
  const startBox = (idx, key) => {
    const m = startModal(); if (!m) return null;
    const named = customsIn(m).find(z => z.key === key); if (named) return named;
    const raw = [...m.querySelectorAll(CUSTOM)].filter(el => visible(el) && !el.closest('select') && !el.querySelector('input:not([type=hidden]),select'));
    return raw.length === 3 ? { el: raw[idx], key, label: shown(raw[idx]) || key } : null;
  };

  // ---- the rule for the "Start a new Application" box: what to do, in this order, each step confirmed and retried ----
  //   1 State  2 District  3 Company  (pause)  4 Consumer Account Number  5 Fetch Details  6 check all, fix, ready for Next
  const START_RE = /start a new application/i;
  const startModal = () => [...document.querySelectorAll('.p-dialog,[role=dialog],.p-dynamic-dialog,.modal.show')].filter(visible).find(d => START_RE.test(d.innerText || ''));
  let fillBusy = false, screensDone = new Set(), afterNextGo = false, pbStarting = false, pbActive = false, pbDone = false, pbAsked = false, pbAbsent = 0, pbLastRun = 0;   // pbDone: this opening of the box has been handled; it is not run again until Retry or the box is closed and reopened
  async function startAppPlaybook(c) {
    if (pbActive) return; pbActive = true; pbDone = false; pbLastRun = Date.now(); ISL.phase = 'filling';
    const v = c.values || {}, caWant = String(v.consumer_no || '');
    ISL.cust = { name: c.name, id: c.customer_id }; setSteps(['State', 'District', 'Company', 'Consumer no.', 'Fetch', 'Ready']); setTiles(c);
    const pressFetchNow = () => { const b = [...scope().querySelectorAll('button,[role=button]')].find(z => visible(z) && !z.disabled && PRESS.fetch.text.test((z.innerText || '').trim())); if (b) { tip('Pressing Fetch Details…', 'busy'); realClick(b); } };
    ISL.actions = { retry: () => { if (!pbActive) { pbDone = false; sessionStorage.removeItem('solaraRun:' + c.customer_id); sessionStorage.removeItem('solaraPress:fetch'); startAppPlaybook(c); } }, fetch: pressFetchNow, change: () => pick() };
    try {
      tip(`Start a new Application: filling for ${esc((c.name || '').split(' ')[0])}`, 'busy', 0, 0.02); await sleep(PACE.step);
      const untilProfileClear = async () => { if (profileDialog()) tip('My Profile is open. I finish it first, then go on with Apply.', 'busy', 0, 0.3); while (profileDialog()) await sleep(500); };
      const dd = async (idx, key, label, want) => {
        await untilProfileClear();
        stepSet(idx, 'doing'); tileSet(key, 'doing'); tip(`Filling ${esc(label)}…`, 'busy', 0, idx / 6);
        for (let a = 1; a <= 3; a++) {
          const x = startBox(idx, key); if (!x) { await sleep(PACE.step * 2); continue; }
          if (!isEmpty(x.el)) { tileSet(key, 'ok', shownOf(x.el)); stepSet(idx, 'done'); return true; }   // already chosen, by the portal or the owner
          x.el.scrollIntoView({ block: 'center', behavior: 'auto' }); await sleep(PACE.step / 2);
          if (has(want)) { if (await pickCustom(x.el, want)) { await sleep(PACE.step); tileSet(key, 'ok', shownOf(x.el)); stepSet(idx, 'done'); return true; } }
          else break;
          tip(`${esc(label)}: trying again (${a + 1} of 3)…`, 'busy', 0, idx / 6); await sleep(PACE.step * 2);
        }
        const x = startBox(idx, key); if (!x) { stepSet(idx, 'fail'); tileSet(key, 'warn', 'not found'); return false; }
        const names = (await pickCustom(x.el, '', 'list')) || [], hay = addressText(c), inAddr = names.filter(n => norm(n).length > 3 && hay.includes(norm(n)));
        if (inAddr.length === 1 && await pickCustom(x.el, inAddr[0])) { tileSet(key, 'ok', shownOf(x.el)); stepSet(idx, 'done'); return true; }   // the one named in the address
        const item = { type: 'select', el: x.el, key, label, options: names.length ? names : null, suggest: inAddr.slice(0, 3), why: has(want) ? `“${want}” is not in the list` : 'Solara has no data' };
        fallbackItems.push(item); showFallback(c); tileSet(key, 'warn', 'choose below'); ISL.open = false;
        tip(`Choose the ${esc(label.toLowerCase())} in the box below.`, 'warn');
        await waitFor(() => item.done, 300000);
        const y = startBox(idx, key);
        if (item.done && y) { tileSet(key, 'ok', shownOf(y.el)); stepSet(idx, 'done'); return true; }
        stepSet(idx, 'fail'); return false;
      };
      const caStep = async () => {
        await untilProfileClear();
        stepSet(3, 'doing'); tileSet('consumer_no', 'doing'); tip('The portal needs a moment. The consumer number is next…', 'busy', 0, 0.5); await sleep(PACE.settle);
        for (let a = 1; a <= 3; a++) {
          tip(`Typing the consumer number${a > 1 ? ` (try ${a} of 3)` : ''}…`, 'busy', 0, 0.6);
          const el = freshInput('consumer_no'); if (!el) { await sleep(PACE.step * 2); continue; }
          if (digits(el.value) !== digits(caWant)) { setVal(el, ''); await typeInto(el, caWant); await sleep(PACE.step); }
          const e2 = freshInput('consumer_no'); if (e2 && digits(e2.value) === digits(caWant)) { tileSet('consumer_no', 'ok', caWant); stepSet(3, 'done'); return true; }
        }
        stepSet(3, 'fail'); tileSet('consumer_no', 'warn', 'could not type it'); return false;
      };
      const fetchStep = async () => {
        await untilProfileClear();
        stepSet(4, 'doing'); let last = 'none';
        for (let a = 1; a <= 3; a++) {
          const b = [...scope().querySelectorAll('button,[role=button]')].find(z => visible(z) && PRESS.fetch.text.test((z.innerText || '').trim()));
          if (!b) { await sleep(PACE.step * 2); continue; }
          if (b.disabled) { await sleep(PACE.step * 3); continue; }
          tip(`Pressing Fetch Details${a > 1 ? ` (try ${a} of 3)` : ''}…`, 'busy', 0, 0.8); await sleep(PACE.step); sessionStorage.setItem('solaraPress:fetch', String(Date.now())); realClick(b);
          last = await waitFor(() => { const t = scope().innerText; return /data\s+not\s+available/i.test(t) ? 'nodata' : /consumer details/i.test(t) ? 'ok' : ''; }, 9000) || 'none';
          if (last === 'ok' || last === 'nodata') break;
        }
        if (last === 'ok') { stepSet(4, 'done'); return 'ok'; }
        stepSet(4, 'fail'); return last;
      };
      let okAll = (await dd(0, 'state', 'State', v.state)) && (await dd(1, 'district', 'District', v.district)) && (await dd(2, 'discom', 'Company', v.discom));
      let got = '';
      if (okAll) {
        if (await caStep()) {
          // one last look before Fetch: the portal clears the number when a dropdown changes
          const ca0 = freshInput('consumer_no'); if (!ca0 || digits(ca0.value) !== digits(caWant)) await caStep();
          got = await fetchStep();
        }
      }
      // Fetch Details has been pressed (or failed). From here nothing more is done until the person acts.
      if (got === 'nodata') { tip('The portal has no data for this consumer number. Check it on the bill and correct it.', 'warn'); stepSet(5, 'fail'); return; }
      const nextBtn = [...scope().querySelectorAll('button,[role=button]')].find(z => visible(z) && /^\s*next\s*$/i.test((z.innerText || '').trim()));
      if (okAll && got === 'ok' && nextBtn) {
        for (let i = 0; i < 20 && nextBtn.disabled; i++) await sleep(300);
        stepSet(5, 'done'); nextBtn.classList.add('solara-ring');
        ISL.actions = { retry: () => { if (!pbActive) { pbDone = false; sessionStorage.removeItem('solaraRun:' + c.customer_id); sessionStorage.removeItem('solaraPress:fetch'); startAppPlaybook(c); } }, fetch: pressFetchNow, next: () => realClick(nextBtn), change: () => pick() };
        ISL.phase = 'waiting';
        tip(`Filled. Check it, then press <b>Next</b> when you are ready. I will wait.`, 'ok');
        const { autoSubmit } = await store.get({ autoSubmit: false });
        if (autoSubmit && !nextBtn.disabled) { await sleep(900); realClick(nextBtn); }
      } else { ISL.phase = 'waiting'; stepSet(5, 'fail'); tip('Something did not go through. Press Retry, or fill the rest yourself. I will wait.', 'warn'); }
    } finally { pbActive = false; pbDone = true; }   // done or failed: stop. Only Retry runs it again
  }
  // opening the box by hand starts the rule by itself, with the customer you picked; the refresh icon is no longer needed
  const handled = new WeakSet();   // dialog nodes already run: a node is never run twice, however often the page re-renders around it
  async function startModalFlow(force) {
    if (!isOwner()) return;
    const d = startModal(); if (!d || pbActive || profileOpen() || profileMayAppear()) return;   // the profile first; the box waits a few seconds in case the profile is about to appear
    if (handled.has(d) && !force) return;
    if (pbDone && !force) return;
    if (!force && Date.now() - pbLastRun < 20000) return;   // never in a loop
    if (pbAsked && !force) return;   // already asked who this is for; wait for the answer, do not ask again
    if (pbStarting) return; pbStarting = true; if (force) handled.delete(d);   // one start at a time: the watcher, the timer and the page-change scan all land here
    try { await startModalFlow2(force); } finally { pbStarting = false; }
  }
  async function startModalFlow2(force) {
    const rec = await recalled();
    if (pbActive || (pbDone && !force)) return;
    if (!rec) { pbAsked = true; await pick(); return; }   // ask once for this opening of the box
    const cached = fresh(rec.cid);
    const r = cached ? { ok: true, data: cached } : await ask({ type: 'lookup', cid: rec.cid });
    if (!r.ok) { pbDone = true; ISL.actions = { retry: () => { pbDone = false; pbAsked = false; startModalFlow(true); } }; tip(`Could not reach Solara: ${esc(r.error)}. Press Retry when it is back.`, 'warn'); return; }
    if (!cached) keep(rec.cid, r.data);
    const d2 = startModal();
    if (pbActive || (pbDone && !force) || !d2 || (handled.has(d2) && !force)) return;   // a run finished or the box closed while we were asking
    const lockKey = 'solaraRun:' + rec.cid;   // the same customer is not filled again within 3 minutes, even if the portal rebuilt the box
    if (!force && Date.now() - (+sessionStorage.getItem(lockKey) || 0) < 180000) { pbDone = true; return; }
    sessionStorage.setItem(lockKey, String(Date.now())); handled.add(d2);
    if (MODE === 'manual') {   // show the values; the person presses Fill for each, or Fill all
      const c = r.data; pbDone = true;
      ISL.cust = { name: c.name, id: c.customer_id }; ISL.pend = null; ISL.steps = []; setTiles(c);
      ISL.actions = { fillOne: k => fillOne(c, k), fill: () => { pbDone = false; startAppPlaybook(c); }, change: () => pick() };
      ISL.open = true; ISL.fresh = true; ISL.phase = 'waiting';
      tip('Manual: press Fill next to a value, or Fill now for all of them.', 'idle');
      return;
    }
    await startAppPlaybook(r.data);
  }
  let modalTimer;
  const OURS = '#solaraToast,#solaraPanel,#solaraFallback';
  try {
    new MutationObserver(muts => {
      if (pbActive || pbDone || pbAsked) return;   // working, finished, or waiting for an answer: nothing to watch
      if (muts.every(m => m.target.nodeType === 1 ? m.target.closest(OURS) : m.target.parentElement && m.target.parentElement.closest(OURS))) return;
      clearTimeout(modalTimer); modalTimer = setTimeout(() => startModalFlow(false), 350);
    }).observe(document.body, { childList: true, subtree: true });
  } catch (e) { /* skip */ }
  setInterval(() => {
    if (pbActive) return;
    if (!document.querySelector('.p-dialog,[role=dialog],.p-dynamic-dialog,.modal.show')) { if (++pbAbsent >= 2 && (pbDone || pbAsked)) { pbDone = false; pbAsked = false; ISL.phase = 'idle'; } return; }   // no box at all: cheap, and a closed box means the next opening is new
    if (startModal()) { pbAbsent = 0; if (!pbDone && !pbAsked) startModalFlow(false); }   // the box was closed (not just re-drawn): the next opening is a new application
  }, 1500);
  const running = async () => { const { run, vendorFills } = await store.get({ run: null, vendorFills: true });
    return run && Date.now() - run.at < 60 * 60 * 1000 ? { run, vendorFills } : null; };

  // On the vendor's My Application a dialog (Site Feasibility Report) does not name its customer; the application whose row is opened behind it does.
  const openRowApp = () => {
    const hits = [...document.querySelectorAll('tbody tr')].filter(r => visible(r) && !panel.contains(r)).filter(r => { const n = r.nextElementSibling; return n && visible(n) && [...n.querySelectorAll('button')].some(b => /^\s*action\s*$/i.test(b.innerText || '')); })
      .map(r => ((r.innerText || '').match(/\bNP-[A-Z0-9]+-\d{6,}\b/) || [])[0]).filter(Boolean);
    return hits.length === 1 ? hits[0] : '';
  };
  async function scan() {
    if (/^vendor\./.test(location.host) && /#\/signed-in\/(submit|update)-installation/i.test(location.href)) return;   // its own flow fills it
    { const ff = document.querySelector('form.p-vendor-filter-form'); if (ff && visible(ff)) return; }   // My Application's own search box is not a customer form
    const my = ++scanId;
    panel.dataset.scans = String(my);
    sig = signature();
    if (startModal()) { startModalFlow(false); return; }   // not forced: a page change must not run the rule again
    const go = await running();
    if (go && go.vendorFills && openApplyCard('vendor')) { say('<div style="margin-top:4px">Answering <b>Yes</b>: the vendor fills the form.</div>'); return; }
    if (go && !go.run.registered && openApplyCard('card')) { say('<div style="margin-top:4px">Opening <b>Apply for Solar Rooftop</b>…</div>'); return; }
    const root = scope();
    if (/want (the |your )?vendor to fill/i.test(root.innerText) && !(await running())) {
      const { vendorFills } = await store.get({ vendorFills: true });
      say(`<div style="margin-top:4px"><b>Answer ${vendorFills ? 'Yes' : 'No'}.</b> ${vendorFills ? 'The vendor fills the application.' : 'You fill it here yourself.'} Press Start and Solara answers for you.</div>`);
      return;
    }
    const track = root === document.body ? trackerRows() : [];
    if (track.length) return listMode({ status: true, rows: track });
    if (root === document.body) {
      const lists = statusLists(root);
      if (lists.pmsg.length || lists.msedcl.length) return statusMode(lists);
    }
    const step = stepOf(root);
    const consumer = labelled('Consumer Number', root, /^\d{9,14}$/) || one(/\b\d{12}\b/g, root);
    let app = labelled('Application Number', root, /^NP-/) || one(NP, root) || (root !== document.body && /^vendor\./.test(location.host) ? openRowApp() : '');
    const fields = [...root.querySelectorAll('input,select,textarea')].filter(el => visible(el) &&
      !['hidden', 'checkbox', 'submit', 'button', 'password'].includes(el.type));
    const result = /generated successfully|reference no|in-principle/i.test(root.innerText);
    // Vendor Consent (no status column): waiting for the owner; a plain list with a status: read it
    const list = !consumer && !app && root === document.body &&
      [...document.querySelectorAll('table')].filter(t => t.rows.length > 1).map(listRows).find(x => x && x.rows.length);
    if (list) return listMode(list);
    let cid = '';
    if (!consumer && !app) {
      app = await clicked();
      if (!app) {
        if (!fields.length && !result) { say('<span style="color:#8FA3B2">Nothing to do on this page.</span>'); return; }
        const rec = await recalled();
        if (!rec) return pick(step);
        cid = rec.cid;
      }
    }
    const cached = cid && fresh(cid);
    if (!cached) say('Looking up this customer…');
    const r = cached ? { ok: true, data: cached } : await ask({ type: 'lookup', consumer_no: consumer, app_no: app, cid });
    if (r.ok && cid && !cached) keep(cid, r.data);
    if (my !== scanId) return; // a newer scan took over
    if (r && !r.ok && /not in solara/i.test(r.error || '')) { say('<span style="color:#8FA3B2">Nothing to do on this page.</span>'); return; }   // a number Solara does not have is no error: nothing to show, nothing to press
    if (!r || !r.ok) { say(`<span style="color:#F2A6A0">${esc((r && r.error) || 'No answer from Solara.')}</span>` + (fields.length ? btn('solaraPick', 'Choose the customer') : '') + btn('solaraRetry', 'Try again'));
      const p = panel.querySelector('#solaraPick'); if (p) p.onclick = () => pick(step);
      panel.querySelector('#solaraRetry').onclick = safeScan; return; }
    const c = r.data;
    remember(c);
    ISL.cust = { name: c.name, id: c.customer_id }; ISL.pend = null; ISL.tiles = []; ISL.actions.change = () => pick();
    tip(`Solara &middot; ${esc((c.name || '').split(' ')[0])}`, 'idle');
    const head = `<div style="margin-top:6px;padding:7px 9px;border-radius:7px;background:#16303A"><div style="font-size:10px;letter-spacing:.08em;color:#8FA3B2">FILLING FOR</div>` +
      `<b style="font-size:14px">${esc(c.name)}</b> <span style="color:#8FA3B2">&middot; ${esc(c.customer_id)}</span> ` +
      `<a href="#" id="solaraChange" style="color:#8FA3B2;font-size:11px;margin-left:6px">change</a></div>` +
      (c.paused ? note(`Paused by ${esc(c.paused.by)}: ${esc(c.paused.reason)}`, '#F2C879') : '');
    const msRows = [...root.querySelectorAll('input[type=file]')].map(input => {
      const hit = MSEDCL.find(([, re]) => re.test((input.closest('tr') || input.parentElement).innerText));
      return hit && { input, key: hit[0] };
    }).filter(Boolean);
    if (msRows.length) return msedclAttach(c, msRows, head);
    const uploaded = [...root.querySelectorAll('tr')].filter(tr => /verification pending|approved/i.test(tr.innerText))
      .map(tr => (MSEDCL.find(([, re]) => re.test(tr.innerText)) || [])[0]).filter(Boolean);
    if (uploaded.length) {
      // said only once Solara has it: a refusal or no answer is shown, never reported as saved
      const rep = await ask({ type: 'report', body: { customer_id: c.customer_id, portal: 'msedcl', uploaded } });
      if (my !== scanId) return;
      say(head + `${uploaded.length} of 6 documents are on the portal. ` + (rep && rep.ok ? 'Solara has been updated.'
        : `<span style="color:#F2A6A0">Solara was NOT updated: ${esc((rep && rep.error) || 'no answer from Solara')}. Press &#8635; to try again.</span>`));
      wireChange(); return;
    }
    let saved = '';
    // a page showing the application number this customer was just given: save it
    if (!c.application_no && app && consumer === (c.values.consumer_no || '') || (!c.application_no && app && !consumer && cid)) {
      const rep = await ask({ type: 'report', body: { customer_id: c.customer_id, event: 'app_no', app_no: app } });
      // this registration is finished: the next blank form must ask who it is for, never assume
      if (rep && rep.ok) { c.application_no = app; store.remove('current'); }
      saved = rep && rep.ok ? note(`Application number <b>${esc(app)}</b> saved in Solara.`, '#5FD3A8')
        : note(`Application number <b>${esc(app)}</b> was NOT saved: ${esc((rep && rep.error) || 'no answer from Solara')}. Type it into Solara yourself.`, '#F2A6A0');
    }
    saved += await results(c, root);
    if (my !== scanId) return;
    formMode(c, root, head, saved, step);
    ISL.actions.more = () => { panel.style.display = panel.style.display === 'none' ? '' : 'none'; };
  }

  // numbers and errors a portal shows after a submit
  async function results(c, root) {
    const t = root.innerText;
    const cert = labelled('Certificate Number', root, /^[A-Z0-9][A-Z0-9/-]{5,}$/) ||
      ((t.match(/certificate (?:no|number)\.?\s*[:.]?\s*([A-Z0-9][A-Z0-9/-]{5,})/i) || [])[1] || '');
    // a number has digits: "Search DCR Certificate No." on the installation page is followed by the word Search
    if (cert && /\d{4}/.test(cert) && /dcr|generated/i.test(t) && (c.values.dcr_cert_no || '') !== cert.toUpperCase()) {
      const rep = await ask({ type: 'report', body: { customer_id: c.customer_id, event: 'dcr_cert', ref: cert, receipt: snapshot(), page: location.href } });
      return rep && rep.ok ? note(`DCR certificate <b>${esc(cert)}</b> saved in Solara, with the page as the receipt.`, '#5FD3A8')
        : note(esc((rep && rep.error) || 'Could not save the certificate number'), '#F2A6A0');
    }
    if (/not available in your stock|not transferred|not credited|insufficient stock/i.test(t)) {
      await ask({ type: 'report', body: { customer_id: c.customer_id, event: 'dealer_wait', message: t.match(/[^\n]*(stock|transferred|credited)[^\n]*/i)?.[0] } });
      return note('The dealer has not transferred these panels yet. Solara now shows this customer as <b>waiting for the dealer</b>.', '#F2C879');
    }
    const ref = (t.match(/reference (?:no|number)\.?\s*[:.]?\s*([A-Z0-9][A-Z0-9/-]{5,})/i) || [])[1];
    if (ref && /loan|jansamarth|in-principle/i.test(t)) {
      panel.dataset.loanRef = ref;
      return note(`Loan reference <b>${esc(ref)}</b>.`) + btn('solaraLoan', 'Save the reference and the approval letter', true);
    }
    return '';
  }

  function wireChange() { const a = panel.querySelector('#solaraChange'); if (a) a.onclick = e => { e.preventDefault(); pick(stepOf(scope())); }; }

  async function pick(step, asked) {
    if (step === undefined) step = stepOf(scope());   // a filing page lists the customers at that step
    const r = await ask({ type: 'pending', step });
    if (r && r.ok) { ISL.pend = r.data; ISL.cust = null; ISL.steps = []; ISL.tiles = []; ISL.actions = { more: () => { panel.style.display = panel.style.display === 'none' ? '' : 'none'; } }; ISL.open = true; tip('Choose the customer you are filling for', 'idle');
      // offered by itself, the list folds to its title when it would sit on the portal's own button; a press opens it again
      if (!asked) setTimeout(() => { if (ISL.pend && ISL.open && islandCovers()) { ISL.open = false; islandRender(); } }, 700); }
    if (!r || !r.ok) { say(`<span style="color:#F2A6A0">${esc((r && r.error) || 'No answer from Solara.')}</span>`); return; }
    if (!r.data.length) { say('There is no customer in Solara yet. Add one in Solara first.'); return; }
    // every customer, the ones this page is next for at the top; a box to find one by name or number when there are many
    say('<div style="margin-top:4px">Fill this page for:</div>' +
      (r.data.length > 6 ? '<input id="solaraFind" placeholder="Type a name or a number" style="width:100%;box-sizing:border-box;margin-top:6px;padding:6px 8px;border-radius:6px;border:1px solid #33495A;background:#0F1A22;color:#E8EEF2">' : '') +
      r.data.map(x =>
      `<button data-pick="${esc(x.id)}" data-find="${esc(norm(x.name + ' ' + x.id + ' ' + x.consumer_no))}" style="display:block;width:100%;text-align:left;margin-top:6px;padding:7px 9px;border:0;border-radius:7px;background:${x.here ? '#24403A' : '#24343F'};color:#E8EEF2;cursor:pointer">` +
      `<b>${esc(x.name)}</b><br><span style="color:#8FA3B2;font-size:11px">${esc(x.id)}${x.consumer_no ? ' &middot; consumer ' + esc(x.consumer_no) : ''}${x.here ? ' &middot; next for this page' : ''}</span></button>`).join(''));
    const find = panel.querySelector('#solaraFind');
    if (find) find.oninput = () => { const q = norm(find.value); panel.querySelectorAll('[data-pick]').forEach(b => { b.style.display = !q || b.dataset.find.includes(q) ? 'block' : 'none'; }); };
    panel.querySelectorAll('[data-pick]').forEach(b => b.onclick = async ev => { if (!ev.isTrusted) return;
      Object.keys(sessionStorage).filter(k => k.startsWith('solaraAuto:')).forEach(k => sessionStorage.removeItem(k));   // a deliberate pick is a new go-ahead
      await store.set({ current: { cid: b.dataset.pick, at: Date.now(), picked: true }, clicked: null });
      const x = r.data.find(y => y.id === b.dataset.pick);
      ask({ type: 'lookup', cid: x.id }).then(pre => { if (pre.ok) keep(x.id, pre.data); });
      await store.set({ run: { cid: x.id, at: Date.now(), registered: !!x.application_no } });   // choosing who it is for is the go-ahead: the page is filled now
      sessionStorage.removeItem('solaraRun:' + x.id); pbDone = false; pbAsked = false;
      if (startModal()) startModalFlow(true); else safeScan();
    });
  }

  function msedclAttach(c, rows, head) {
    const have = new Set(c.files.map(f => f.key));
    const ready = rows.filter(x => have.has(x.key));
    say(head + `${ready.length} of ${rows.length} documents ready in Solara.` +
      (c.not_ready.length ? `<br><span style="color:#F2C879">Not ready: ${c.not_ready.map(n => esc(n.title)).join(', ')}</span>` : '') +
      btn('solaraAttach', `Attach ${ready.length} file(s)`, true));
    wireChange();
    panel.querySelector('#solaraAttach').onclick = async () => {
      busy = true;
      let n = 0;
      for (const { input, key } of ready) n += await attach(input, { type: 'file', cid: c.customer_id, key }) ? 1 : 0;
      panel.dataset.attached = String(n);
      say(head + `<b>${n} file(s) attached.</b> Check each row, then press the portal's Upload button yourself.`);
      wireChange();
      ask({ type: 'report', body: { customer_id: c.customer_id, portal: 'msedcl', attached: n } });
      sig = signature(); busy = false;
    };
  }

  let lastFill = null;   // what the last Fill left over, so the forward step can run again once the popup is done
  async function forwardStep() {
    if (!lastFill) return;
    const { root, left, failed } = lastFill, box = panel.querySelector('#solaraFilled');
    if (panel.querySelector('#solaraGo') || (box && /Pressing <b>/.test(box.innerHTML))) return;
    const why = readyToPress(root, left, failed);
    let fwd = forwardButton(root);
    if (!fwd) { const all = [...root.querySelectorAll(PRESS.forward.find)].filter(el => visible(el) && !panel.contains(el) && PRESS.forward.text.test(((el.innerText || el.value || '') + '').trim())); fwd = all[0] || null; }
    if (!fwd || !box) { if (!why) tip('All filled. Check the page, then continue.', 'ok', 9000); else tip(`Still needed: ${esc(why)}`, 'warn', 9000); return; }
    const label = ((fwd.innerText || fwd.value || '') + '').trim(), { autoSubmit } = await store.get({ autoSubmit: false }), key = 'solaraPress:forward:' + location.href;
    box.querySelector('#solaraWhy')?.remove();
    if (why) { tip(`Not ready to continue: ${esc(why)}.`, 'warn', 12000); box.insertAdjacentHTML('beforeend', `<div id="solaraWhy" style="margin-top:6px;color:#F2C879">Not pressing “${esc(label)}”: ${esc(why)}.</div>`); return; }
    for (let i = 0; i < 20 && fwd.disabled; i++) await sleep(300);   // Next stays locked until Fetch Details has answered
    if (fwd.disabled) {
      const fetchBtn = [...root.querySelectorAll('button,[role=button]')].find(b => visible(b) && !b.disabled && PRESS.fetch.text.test((b.innerText || '').trim()));
      if (fetchBtn) { tip('All filled. Press <b>Fetch Details</b>, then <b>' + esc(label) + '</b>.', 'ok'); fetchBtn.classList.add('solara-ring'); }
      else tip(`All filled. <b>${esc(label)}</b> unlocks when the portal has the details.`, 'warn', 12000);
      return;
    }
    tip(`All filled. Press <b>${esc(label)}</b> to continue.`, 'ok');
    fwd.classList.add('solara-ring');
    if (autoSubmit && await running() && !sessionStorage.getItem(key)) {
      sessionStorage.setItem(key, '1');
      box.insertAdjacentHTML('beforeend', `<div style="margin-top:6px;color:#5FD3A8">Everything is filled. Pressing <b>${esc(label)}</b>…</div>`);
      await sleep(900); fwd.click();
    } else {
      box.insertAdjacentHTML('beforeend', btn('solaraGo', `Looks right: press ${esc(label)}`, true));
      const go = panel.querySelector('#solaraGo'); if (go) go.onclick = () => { go.textContent = 'Pressed'; fwd.click(); };
    }
  }

  // fixed words of each screen of the portal: a screen is "known" only when most of its words are on the page
  const SCREENS = [
    ['My Profile', [/my profile|complete your profile/i, /communication address/i, /pin ?code/i, /\bdistrict\b/i, /\bemail\b/i]],   // consumer portal, first after login
    ['Financial details', [/complete your financial details/i, /gross annual income/i, /net annual income/i]],   // Jan Samarth
    ['Details of Applicant', [/details of applicant/i, /name as per electricity bill/i, /\bgender\b/i, /type of location/i, /pin ?code/i]],
    ['Electricity Distribution Company Details', [/electricity distribution company details/i, /consumer (account )?(no|number)|ca no/i]],
    ['Site Feasibility Report', [/site feasibility report/i, /roof has enough load|load bearing/i, /shadow ?free roof/i, /permissible rts installation capacity|permissible/i, /quotation (amount|document)/i]],
    ['Upload Agreement', [/upload agreement/i, /agreement copy/i, /total cost of rts installation/i, /application number/i]],
    ['Solar Rooftop Details', [/solar rooftop details/i, /proposed solar plant capacity/i, /latitude/i, /longitude/i, /category/i]],
    // DCR portal, Sell (B2C) form: strict (6 of 7), and when it is found no other portal's screen counts
    // (its Pin Code, Email and District once read as PM Surya Ghar's My Profile)
    ['DCR Details (B2C)', [/dcr details \(b2c\)|add dcr \(b2c\)/i, /purchase order ref/i, /subsidy scheme/i, /project name/i,
      /consumer application n(o|umber)/i, /customer contact person/i, /customer contact email/i], 6],
  ];
  function screenOf(root) {
    const t = root.innerText || '';
    const scored = SCREENS.map(([name, words, min]) => ({ name, hit: words.filter(w => w.test(t)).length, total: words.length, min }));
    const strict = scored.find(s => s.min && s.hit >= s.min); if (strict) return strict;
    const best = scored.filter(s => !s.min).sort((a, b) => b.hit / b.total - a.hit / a.total)[0];
    return best && best.hit / best.total >= 0.6 ? best : null;
  }
  // the portal's own red messages ("Urban Local Body Name must be filled", "capacity is more than the sanctioned load")
  function portalErrors() {
    const seen = new Set();
    return [...document.querySelectorAll('.p-error,.text-danger,.invalid-feedback,.error-message,small.error,[class*=error-msg],[class*=errormsg]')]
      .filter(e => visible(e) && !panel.contains(e) && !e.closest('#solaraToast,#solaraFallback') && (e.innerText || '').trim().length > 3 && (e.innerText || '').length < 220)
      .map(e => ({ lab: ((e.closest('.form-group,.field,.col,.p-field,div') || e).querySelector('label')?.innerText || '').replace(/[*\s]+$/, '').trim(), t: e.innerText.trim() }))
      .filter(x => !seen.has(x.t) && seen.add(x.t));
  }
  function showErrors() {
    const list = portalErrors(); if (!list.length) return false;
    ISL.errors = list;
    tip('<b>The portal says:</b><br>' + list.slice(0, 4).map(e => (e.lab ? '<b>' + esc(e.lab) + '</b>: ' : '') + esc(e.t)).join('<br>'), 'warn');
    return true;
  }
  function formMode(c, root, head, saved, step, opened) {
    const page = norm(root.innerText);
    const mapBox = el => /^(lat|lng|invoice_date|dcr_qty)$/.test(ruleFor(labelOf(el), page) || '');   // filled by the page's map or date picker: read-only to typing
    const els = [...root.querySelectorAll('input,select,textarea')].filter(el => visible(el) && (mapBox(el) || (!el.readOnly && !el.disabled)) &&
      !['hidden', 'checkbox', 'radio', 'submit', 'button', 'file'].includes(el.type) && !humanOnly(el) && !isSearch(el) &&
      !el.classList.contains('select2-hidden-accessible'));   // a Select2's own <select> is chosen through its Select2 box
    // custom dropdowns are picked by their visible option text; one that cannot be matched is named for the owner
    const customsAll = [...root.querySelectorAll(CUSTOM)].filter(el => visible(el) && !el.closest('select') &&
      !el.querySelector('input:not([type=hidden]),select')).map(el => {
        const key = ruleFor(labelOf(el), page); return key === null ? null : { el, key, label: shown(el) || key }; })
      .filter(Boolean);
    const customs = customsAll.filter(x => x.key && (has(c.values[x.key]) || x.key === 'only_option'));   // Branch: its one choice
    const lackCustoms = customsAll.filter(x => x.key && x.key !== 'only_option' && !has(c.values[x.key]) && isEmpty(x.el) && !x.el.closest('header,nav,.p-menubar,.p-menu,.navbar,.dropdown-menu'));   // only fields Solara has a rule for: never menus or boxes it does not know
    const radios = radioGroups(root).filter(g => g.key && g.key !== 'aadhaar');   // a number is never the answer to a choice ("Aadhaar number / Virtual ID")
    const known = screenOf(root);
    if (known) { ISL.screen = known.name + ' (' + known.hit + ' of ' + known.total + ' marks seen)'; }
    else if (els.length <= 6 && [...root.querySelectorAll('input')].some(el => visible(el) && /aadha?ar/i.test(el.id + ' ' + el.name + ' ' + labelOf(el)))) {
      ISL.screen = ''; tip(has(c.values.aadhaar) ? 'Aadhaar screen: Solara fills the number. Tick the consent yourself; the OTP comes to the customer\'s phone.'
        : 'Aadhaar screen: Solara has only the last four digits of this customer\'s Aadhaar. Type the number here, or keep it under Details in Solara.', 'idle'); }
    else ISL.screen = '';
    const issues = c.issues || [];
    c._customs = customs;
    const seen = new Map(), vid = vidChosen(root); // a repeating table (one row per make): fill its first row only
    const plan = els.map(el => {
      let key = ruleFor(labelOf(el), page);
      if (key === undefined && !otherPerson(el)) key = shapeKey(el);   // no name the helper knows: the box's own kind says what it takes
      if (key === 'only_option' && el.tagName !== 'SELECT') key = undefined;  // a typed Branch Name is left for the person
      if (key === 'aadhaar' && vid) key = null;
      const tb = tableOf(el);
      if (tb && key) {
        const s = seen.get(tb.table) || new Set(); seen.set(tb.table, s);
        if (s.has(key) && key !== 'module_serials') return { el, key, extra: true };
        s.add(key);
      }
      return { el, key };
    });
    // since Apr 2025 the installation page fetches the panels from the 16-digit DCR number (a Search
    // button): the portal fills those rows and serials itself, so they are left to it
    const dcrFetch = plan.some(p => p.key === 'dcr_cert_no') && [...root.querySelectorAll('button,a,input[type=button]')]
      .some(b => !panel.contains(b) && visible(b) && /^\s*(search|fetch|get details)\s*$/i.test(b.innerText || b.value || ''));
    if (dcrFetch) plan.forEach(p => { if (/^module_/.test(p.key || '')) p.key = null; });
    // the vendor's own phone on the loan sites and the site report; a login page, and Jan Samarth's step that checks the
    // mobile registered on PM Surya Ghar, keep the customer's
    const loginish = /captcha|log ?in|sign ?in/i.test(pageText()) || /\broof ?top application id\b/.test(norm(pageText()));
    const vendorPhone = c.values.portal_phone && !loginish && (LOAN_SITE || step === 'sfr');
    const valueOf = key => key === 'only_option' ? '__only__' : key === 'mobile' && vendorPhone ? c.values.portal_phone : c.values[key];
    // the DCR form takes the panel numbers typed or as Excel: Solara's saved Excel goes in (the owner's choice, 10 Dec
    // 2026) and the box is left for the portal to fill from it. Its one file box is that Excel.
    let dcrSerialBox = null;
    if (step === 'dcr' && root.querySelector('input[type=file]')) plan.forEach(p => { if (p.key === 'module_serials') { dcrSerialBox = p.el; p.key = null; } });
    const fillable = plan.filter(p => !p.extra && p.key && has(valueOf(p.key)));
    const hasSerialBox = plan.some(p => p.key === 'module_serials' && !p.extra);
    // fields the page asks for that Solara knows by name but has no data for: the owner types them here
    const lacking = plan.filter(p => p.key && !p.extra && p.key !== 'only_option' && p.key !== 'aadhaar' && !has(c.values[p.key]) && !p.el.value && p.el.tagName !== 'SELECT');   // a known field with no data; unknown boxes are left alone
    const lackHtml = '';
    const ISSUE_KEY = { mobile: 'mobile', 'pin code': 'pin', 'consumer number': 'consumer_no', capacity: 'capacity', 'sanctioned load': 'sanctioned_load', 'date of birth': 'dob', gender: 'gender', pan: 'pan', ifsc: 'ifsc', bank: 'bank_name', email: 'email', address: 'address', district: 'district', state: 'state', discom: 'discom', 'distribution company': 'discom', category: 'category', name: 'name' };
    const keyOfIssue = i => ISSUE_KEY[norm(i.field)] || (Object.entries(ISSUE_KEY).find(([w]) => norm(i.field).includes(w)) || [])[1];
    const onPage = new Set(plan.filter(q => q.key && !q.extra).map(q => q.key).concat(customsAll.map(x => x.key).filter(Boolean)));
    const here = issues.filter(i => onPage.has(keyOfIssue(i))), elsewhere = issues.length - here.length;
    const takesFiles = [...root.querySelectorAll('input[type=file]')].some(el => !el.disabled);
    const issueHtml = (here.length ? `<div style="margin-top:8px;padding:8px;border-radius:7px;background:#3A2E12;color:#F2C879">` +
      `<b>${here.length} to check on this page</b>` + here.map(i => `<div style="margin-top:3px">${esc(i.field)}: ${esc(i.message)}</div>`).join('') + '</div>' : '') +
      (elsewhere ? `<div style="margin-top:6px;color:#5E7180;font-size:11px">${elsewhere} more note(s) about this customer in Solara, not for this page.</div>` : '') +
      (c.build_error && takesFiles ? `<div style="margin-top:6px;color:#F2A6A0">${esc(c.build_error)}</div>` : '');
    const issueWhy = key => { const i = here.find(x => keyOfIssue(x) === key) || issues.find(x => keyOfIssue(x) === key); return i ? i.message : ''; };
    fallbackItems = [...lacking.map(p => ({ type: 'text', el: p.el, key: p.key, label: shown(p.el) || p.key, why: p.key ? (issueWhy(p.key) || 'Solara has no data') : 'Solara does not know this field', suggest: p.key === 'rts_cost' && (c.cost_options || []).length ? c.cost_options : suggestFor(c, shown(p.el) || p.key || '') })),
      ...lackCustoms.map(x => ({ type: 'select', el: x.el, key: x.key || '', label: x.label, why: x.key ? 'Solara has no data' : 'Solara does not know this field', suggest: suggestFor(c, x.label) }))];
    showFallback(c);
    const suggestLists = async () => {   // read each empty dropdown's list; a name that appears in the customer's address is the likely answer
      const hay = addressText(c), going = !!(await running());
      for (const it of fallbackItems.filter(i => i.type === 'select' && !i.options)) {
        const names = await pickCustom(it.el, '', 'list');
        if (!names || !names.length) continue;
        it.options = names;
        const inAddr = names.filter(n => norm(n).length > 3 && hay.includes(norm(n)));
        it.suggest = [...new Set([...inAddr, ...(it.suggest || []).filter(v => names.includes(v))])].slice(0, 3);
        if (going && inAddr.length === 1 && await pickCustom(it.el, inAddr[0])) {   // one clear match in the address: take it
          it.done = true;
          panel.querySelector('#solaraFilled')?.insertAdjacentHTML('beforeend', `<div style="margin-top:4px;color:#F2C879">${esc(it.label)}: chose <b>${esc(inAddr[0])}</b> from the customer's address. Check it.</div>`);
        }
      }
      showFallback(c);   // (it only reads the lists; filling is the Fill step's job, never this)
    };
    // reading the dropdown lists opens them, so it waits until the automatic fill (if any) has finished
    store.get({ auto: false, run: null }).then(({ auto, run }) => { if (!(auto || (run && run.cid === c.customer_id && Date.now() - run.at < 3600000)) && MODE === 'auto') suggestLists(); });
    const helpBox2 = helpForm(), files = [...root.querySelectorAll('input[type=file]')].filter(el => !el.disabled && !(helpBox2 && helpBox2.contains(el))).map(el => {
      const own = norm(labelOf(el));   // the box's own label first: a wrapper that holds several boxes must not name this one
      let hit = FILES.find(([re]) => re.test(own));
      if (!hit) {   // a label that is not linked to the box: the nearest label or text just before it
        let near = '', q = el;
        for (let i = 0; i < 4 && q && !near; i++, q = q.parentElement) { let sib = q.previousElementSibling; while (sib && !near) { const t = (sib.innerText || '').trim(); if (t && t.length < 80 && !/^(choose file|browse|upload|select file|view file)$/i.test(t)) near = t; sib = sib.previousElementSibling; } }
        hit = FILES.find(([re]) => re.test(norm(near)));
      }
      if (!hit) { const t = norm((el.closest('tr,.upr,.fg,.form-group') || el.parentElement).innerText); if (t.length < 200) hit = FILES.find(([re]) => re.test(own + ' ' + t)); }
      return hit && !(hit[2] === 'xlsx' && hasSerialBox) && { el, kind: hit[1], from: hit[2] };
    }).filter(Boolean);
    // "+ Add Serial Number" opens a row's serial box: tables whose first row's box is still closed
    const inert = b => b.tagName === 'BUTTON' ? b.type === 'button' : b.tagName === 'INPUT' ? b.type === 'button' : /^(#|javascript:(void\(0\);?|;)?)?$/i.test(b.getAttribute('href') || '');
    const addSerial = t => [...t.querySelectorAll('button,a')].find(b => visible(b) && /add serial/i.test(b.innerText));
    const shut = [...root.querySelectorAll('table')].filter(t => addSerial(t) &&
      ![...t.querySelectorAll('textarea,input')].some(x => visible(x) && /serial/.test(labelOf(x))));
    // pressed for the owner only when it opens a box already in the row; on the live portal (Dec 2026) it opens a
    // dialog over the page, so the page is filled first and the owner opens it (the dialog is then filled by itself)
    const closedSerial = shut.filter(t => inert(addSerial(t)) && [...t.querySelectorAll('textarea,input')].some(x => !visible(x) && /serial/.test(labelOf(x))));
    const pressYourself = shut.length > closedSerial.length; // this portal's button might submit, or opens a dialog: the owner presses it
    const ready = new Set(c.files.map(f => f.key));
    // the customer's OTP (registration, Aadhaar) goes on Today as a call; the owner's own login OTP does not
    const ownLogin = [...root.querySelectorAll('input[type=password]')].some(el => !keptBox(el)) || els.some(el => /user ?id|username|register email|login/.test(labelOf(el)));
    // all inputs: the OTP box itself is kept out of els (the co-pilot never fills it)
    const otpBox = !ownLogin && [...root.querySelectorAll('input')].find(el => visible(el) && /otp/.test(labelOf(el)) && !el.value);
    if (otpBox) ask({ type: 'report', body: { customer_id: c.customer_id, event: 'otp_waiting', page: location.host + location.pathname } });
    const ap = step && c.approvals && c.approvals[step];
    const apNote = ap ? (ap.current ? note(`&#10003; Reviewed and approved by ${esc(ap.by)}`, '#5FD3A8')
      : note(`Changed since ${esc(ap.by)} approved it. Review it again in Solara.`, '#F2C879')) : '';
    const markable = MARK[step] && (step !== 'installation' || /final submit|submitted successfully/i.test(root.innerText));
    const agreementBox = step === 'agreement_uploaded' || [...root.querySelectorAll('input[type=file]')].some(el => /agreement/.test(labelOf(el)));
    // the customer login's Submit Agreement Details dialog: the OTP and Verify & Approve are the person's
    const approveBox = !agreementBox && /verify\s*&\s*approve|submit agreement details/i.test(root.innerText);
    // a blank form says nothing about whose it is: the button names the customer, so a carried-over
    // customer is seen before anything is filled
    const pickable = customs.filter(x => isEmpty(x.el));
    // boxes the page has that Solara has no rule for: the owner says once which value goes there, and it is remembered
    const strangers = plan.filter(p => p.key === undefined && !p.extra && !p.el.value && shown(p.el)).slice(0, 8);
    const taughtHere = Object.keys(LEARNED).some(k => k.startsWith(location.host + '|'));
    const teachOpts = Object.keys(c.values).filter(k => has(c.values[k]) && k !== 'aadhaar').sort()
      .map(k => `<option value="${esc(k)}">${esc(k.replace(/_/g, ' '))}: ${esc(String(showVal(k, c.values[k])).split('\n')[0].slice(0, 26))}</option>`).join('');
    const teachHtml = (strangers.length ? `<details id="solaraTeach" open style="margin-top:8px"><summary style="cursor:pointer;color:#F2C879">${strangers.length} box(es) Solara does not know: teach it once</summary>` +
      strangers.map((p, i) => `<div style="padding:4px 0;border-top:1px solid #23323E"><div style="color:#8FA3B2;font-size:11px">${esc(shown(p.el))}</div>` +
        `<select data-teach="${i}" style="width:100%;padding:5px;border-radius:6px;border:1px solid #33495A;background:#0F1A22;color:#E8EEF2"><option value="">leave it to me</option>${teachOpts}</select></div>`).join('') + '</details>' : '') +
      (taughtHere ? `<div style="margin-top:4px"><a href="#" id="solaraForget" style="color:#8FA3B2;font-size:11px">forget what I was taught on this site</a></div>` : '');
    // A screen Solara mostly does not know: its layout (labels and options, never what is typed) goes to Solara once, so
    // rules can be added; again when the screen shows a different number of boxes (a choice opened more of the form).
    // "Once" is remembered in the helper's own storage: a portal may clear the page's storage at any time.
    const layoutKey = location.host + location.pathname + location.hash + '|' + mainHead().slice(0, 60) + '|' + els.length + '.' + customsAll.length;
    const mapping = LOAN_SITE && els.length + customsAll.length >= 1;   // shortcut: Jan Samarth only, until its ten steps are mapped
    if ((mapping || (els.length >= 4 && plan.filter(p => p.key === undefined).length * 2 > els.length)) && !layoutsSent.has(layoutKey)) {
      layoutsSent.add(layoutKey);
      store.get({ layoutsSent: {} }).then(v => { const sent = v.layoutsSent || {}; if (sent[layoutKey]) return;
        sent[layoutKey] = Date.now(); const ks = Object.keys(sent);
        if (ks.length > 300) ks.sort((a, b) => sent[a] - sent[b]).slice(0, ks.length - 300).forEach(k => delete sent[k]);
        store.set({ layoutsSent: sent }); sendLayout({}); });
    }
    const filedNote = k => note(panel.dataset.marked === k ? '&#10003; Saved in Solara, with the page as the receipt.' : '&#10003; Solara has this step as filed.', '#5FD3A8');
    const n = fillable.length + pickable.length + radios.filter(g => has(c.values[g.key]) && !g.rs.some(r => r.checked)).length, first = esc((c.name || '').split(' ')[0]);
    const filedAlready = markable && (c.done || {})[step];
    say(head + saved + apNote + issueHtml + lackHtml +
      (dcrFetch ? note('After Fill, press <b>Search</b> beside the DCR number yourself: the portal fills the panel rows and serial numbers from the certificate.', '#BFE9D9') : '') +
      (filedAlready ? note(`<b>Solara already has this filed.</b> Check My Application before filling it again; fill again only if the portal sent it back.`, '#F2C879') : '') +
      (n || files.length || closedSerial.length || radios.length ? btn('solaraFill', (filedAlready ? 'Fill again anyway: ' : 'Fill ') + `${n} field(s)${first ? ' for ' + first : ''}` +
      (files.length ? ` and attach ${files.length} file(s)` : ''), !filedAlready) : note('No field here that Solara knows.')) +
      (agreementBox && (c.done || {}).customer_approved ? note('The customer already approved this agreement. A new upload sends it back to them to approve again.', '#F2A6A0') : '') +
      (agreementBox && c.agreement_draft ? note('This agreement is a DRAFT format; the client has not approved the wording yet.', '#F2C879') : '') +
      (markable && !(c.done || {})[step] ? btn(step === 'agreement_uploaded' ? 'solaraMarkUploaded' : 'solaraMark', MARK[step]) : '') +
      (!markable && agreementBox && !(c.done || {}).agreement_uploaded ? btn('solaraMarkUploaded', MARK.agreement_uploaded) : '') +
      (markable && (c.done || {})[step] ? filedNote(step) : !markable && agreementBox && (c.done || {}).agreement_uploaded ? filedNote('agreement_uploaded') : '') +
      (approveBox ? `<div style="margin-top:8px;color:#BFE9D9">${APPROVE_STEPS}</div>` + btn('solaraMarkApproved', 'I pressed Verify &amp; Approve: mark it approved') : '') +
      teachHtml +
      `<details style="margin-top:8px"><summary style="cursor:pointer;color:#8FA3B2">Copy a value</summary>` +
      c.fields.map((f, i) => `<div style="display:flex;gap:6px;align-items:center;padding:3px 0;border-top:1px solid #23323E">` +
        `<div style="flex:1;min-width:0"><div style="color:#8FA3B2;font-size:11px">${esc(f.label)}</div><div style="word-break:break-all">${esc(f.value)}</div></div>` +
        `<button data-copy="${i}" style="border:0;border-radius:5px;padding:4px 8px;cursor:pointer">Copy</button></div>`).join('') + '</details>');
    wireChange();
    panel.querySelectorAll('[data-copy]').forEach(b => b.onclick = () =>
      navigator.clipboard.writeText(c.fields[+b.dataset.copy].value).then(() => { b.textContent = 'Copied'; }));
    const mark = panel.querySelector('#solaraMark,#solaraMarkUploaded');
    if (mark) mark.onclick = async () => {
      mark.disabled = true; mark.textContent = 'Saving the receipt…';
      const up = mark.id === 'solaraMarkUploaded';
      const body = up ? { event: 'agreement_uploaded' } : { event: 'filed', step };
      const rep = await ask({ type: 'report', body: { customer_id: c.customer_id, ...body, receipt: snapshot(), page: location.href } });
      mark.textContent = rep && rep.ok ? (up ? 'Saved in Solara: agreement uploaded, with the page as the receipt'
        : 'Saved in Solara, with the page as the receipt') : 'NOT saved: ' + ((rep && rep.error) || 'no answer from Solara');
      panel.dataset.marked = rep && rep.ok ? (up ? 'agreement_uploaded' : step) : '';
      if (rep && rep.ok) { COPIES.delete(c.customer_id); rescanSoon(50); }   // what Solara knows just changed: read the page again and say so
      if (up && rep && rep.ok) tell(`${c.name}'s agreement is uploaded. Now the customer approves it: ${APPROVE_STEPS.replace(/&rarr;/g, '>').replace(/&amp;/g, '&')}`);
    };
    const loan = panel.querySelector('#solaraLoan');
    if (loan) loan.onclick = async () => {
      loan.disabled = true;
      const a = [...root.querySelectorAll('a[href]')].find(x => /approval letter|in-principle|sanction/i.test(x.innerText) &&
        (x.hasAttribute('download') || /\.pdf(\?|#|$)|download/i.test(x.getAttribute('href'))));
      let letter = '';
      if (a) try { // same site as the page, with the customer's session: the bank's PDF itself
        const buf = new Uint8Array(await (await fetch(a.href, { credentials: 'include' })).arrayBuffer());
        let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        letter = btoa(s);
      } catch { /* the letter stays on the portal; the reference is still saved */ }
      const rep = await ask({ type: 'report', body: { customer_id: c.customer_id, event: 'loan_ref', ref: panel.dataset.loanRef, letter, receipt: snapshot(), page: location.href } });
      loan.textContent = rep && rep.ok ? `Saved: reference${letter ? ' and approval letter' : ''}` : (rep && rep.error) || 'Could not save';
    };
    const appr = panel.querySelector('#solaraMarkApproved');
    if (appr) appr.onclick = () => markApproved(c.customer_id, c.name, appr);
    panel.querySelectorAll('[data-teach]').forEach(sel => sel.onchange = async () => {   // (the Aadhaar number is never in this list)
      const p = strangers[+sel.dataset.teach], key = sel.value; if (!key || humanOnly(p.el)) return;
      LEARNED[location.host + '|' + labelOf(p.el)] = key; await store.set({ learned: LEARNED });
      const ok = p.el.tagName === 'SELECT' ? setVal(p.el, c.values[key]) : await typeInto(p.el, c.values[key]);
      panel.dataset.taught = key;
      sel.outerHTML = `<span style="color:#5FD3A8">&#10003; remembered${ok ? ' and filled' : '; fill it yourself this once'}</span>`;
      rescanSoon(900);   // the page is read again with what was just taught
    });
    const forget = panel.querySelector('#solaraForget');
    if (forget) forget.onclick = async e => { e.preventDefault();
      Object.keys(LEARNED).filter(k => k.startsWith(location.host + '|')).forEach(k => delete LEARNED[k]);
      await store.set({ learned: LEARNED }); safeScan(); };
    const fill = panel.querySelector('#solaraFill');
    if (!fill) { delete ISL.actions.fill; return; }
    ISL.actions.fill = () => { trustScreen(); if (fill.onclick) fill.onclick(); };
    fill.addEventListener('click', e => { if (e.isTrusted) trustScreen(); });
    ISL.actions.fillOne = k => fillOne(c, k);
    // Sure of this screen? Then it is filled by itself (below). New to the helper: what matches is shown, Fill now fills it.
    // on the government portals every box Solara knows is filled by itself; boxes it does not know are left and listed
    const sure = !!known || !!TRUSTED[screenKey()] || PORTAL_SITE;
    if (MODE === 'manual' || !sure) {   // show every value this screen can take; nothing is filled until the person presses
      ISL.cust = { name: c.name, id: c.customer_id }; ISL.steps = [];
      const keys = [...customs.map(x => [x.key, shown(x.el)]), ...plan.filter(p => p.key && has(c.values[p.key]) && !p.el.value).map(p => [p.key, tileName(p)]), ...radios.filter(g => has(c.values[g.key]) && !g.rs.some(r => r.checked)).map(g => [g.key, g.q]), ...(certBox(root) && !certBox(root).checked ? [['certify', 'Equipment certification']] : [])];
      ISL.tiles = keys.filter(([k], i) => keys.findIndex(z => z[0] === k) === i).map(([k, l]) => ({ k, l, v: k === 'certify' ? 'tick' : String(c.values[k] || ''), s: '' }));
      ISL.open = true; ISL.fresh = true; ISL.phase = 'waiting';
      tip(MODE === 'manual' ? `Manual: ${ISL.tiles.length} value(s) ready. Press Fill next to one, or Fill now for all.`
        : `New screen for me: ${ISL.tiles.length} box(es) match ${esc((c.name || '').split(' ')[0])}'s details. Check them, then press <b>Fill now</b>. Next time I fill this screen by myself.`, 'idle');
    }
    const fillAll = async () => {
      panel.dataset.fill = 'start';
      busy = true;
      if (closedSerial.length && !opened) { // opens an input box only; nothing is submitted
        closedSerial.forEach(t => addSerial(t).click());
        await new Promise(r => setTimeout(r, 400));
        formMode(c, scope(), head, saved, step, true);
        busy = false;
        return 'again';   // the boxes are open now: the new Fill button carries on
      }
      panel.dataset.fill = 'fields';
      let filled = 0, kept = 0, attached = 0;
      const left = pressYourself ? ['press + Add Serial Number yourself: Solara fills the serial in the box that opens'] : [], done = [], failed = [];
      // live status on the island: one tile per value, each goes blue (typing), then green (done) or amber (needs you)
      ISL.phase = 'filling'; ISL.cust = { name: c.name, id: c.customer_id }; ISL.steps = [];
      ISL.tiles = [...customs.map(x => ({ k: x.key, l: shown(x.el), v: String(c.values[x.key] || ''), s: '' })),
        ...plan.filter(p => p.key && !p.extra && has(c.values[p.key])).map(p => ({ k: p.key, l: tileName(p), v: String(c.values[p.key]), s: '' })),
        ...radios.filter(g => has(c.values[g.key])).map(g => ({ k: g.key, l: g.q, v: String(c.values[g.key]), s: '' })),
        ...(certBox(root) ? [{ k: 'certify', l: 'Equipment certification', v: 'tick', s: '' }] : [])]
        .filter((t, i, a) => a.findIndex(z => z.k === t.k) === i);   // one line per value: a number split over three boxes is still one number
      ISL.open = true; ISL.fresh = true; islandRender();
      // dropdowns first, top to bottom: a later box (District) often waits for the one above it (State)
      const total = customs.length + plan.filter(p => p.key && has(c.values[p.key])).length; let stepNo = 0;
      for (const { el, key } of customs) {
        const label = shown(el);
        stepNo += 1; tip(`Filling ${esc(label)} (${stepNo} of ${total})`, 'busy', 0, (stepNo - 1) / total);
        el.scrollIntoView({ block: 'center', behavior: 'auto' }); await sleep(PACE.step / 2);
        if (!isEmpty(el)) { kept += 1; continue; }   // someone already chose; theirs stays
        tileSet(key, 'doing');
        if (await pickCustom(el, key === 'only_option' ? '__only__' : c.values[key])) { filled += 1; done.push(label); tileSet(key, 'ok'); await sleep(PACE.step); }
        else {
          tileSet(key, 'warn', 'choose below');
          const cands = lastCands.slice(), want = norm(c.values[key]);
          const several = cands.filter(o => norm(o).includes(want) || want.includes(norm(o))).length > 1;
          left.push(`${label} (${several ? 'several match; choose below' : 'choose below'})`);
          fallbackItems.push({ type: 'select', el, key, label, options: cands.length ? cands : null,
            why: several ? `several options match “${c.values[key]}”` : `“${c.values[key]}” is not in the list` });
        }
      }
      let caFilled = false;
      // one serial per box when the page gives each panel its own box
      const serialEls = plan.filter(p => p.key === 'module_serials' && p.el.tagName !== 'TEXTAREA');
      const serialList = (c.values.module_serials || '').split('\n').filter(Boolean);
      // a value that sits in several boxes (the Aadhaar number in three) is done when all of them are
      const settle = key => { const s = plan.filter(q => q.key === key && !q.extra), bad = s.some(q => q.failed);
        tileSet(key, bad ? 'warn' : s.every(q => q.filled || q.kept) ? 'ok' : 'doing', bad ? 'not accepted' : null); };
      const fillTexts = async () => {
        for (const p of plan) {
          let { el } = p; const { key } = p;
          if (p.extra || key === null) continue; // a table's further rows; OTP, CAPTCHA: the person types these
          if (key === 'dcr_qty') continue;   // DCR Quantity: last, once the Excel's numbers are in (below)
          if (!el.isConnected) el = (key && freshInput(key)) || el;   // the portal re-drew it: use the one on the page now
          const label = tileName({ key, el });
          const v0 = key === 'module_serials' && serialEls.length > 1 ? serialList[serialEls.findIndex(q => q === p)] : key && valueOf(key);
          const v = (key === 'dob' || key === 'invoice_date') && has(v0) ? asDate(v0, el) : key === 'aadhaar' && has(v0) ? aadPart(v0, el) : key === 'jansamarth_id' && has(v0) ? jsId(v0, el) : v0;
          if (!key || !has(v)) { if (!el.value && key !== 'only_option' && !p.asked) { p.asked = true; left.push(label); } continue; }
          if (p.filled && (el.tagName === 'SELECT' || el.value)) continue;   // filled on an earlier pass and still there
          // never overwrite what a person typed or chose
          const ours = el.dataset.solaraFor && el.dataset.solaraFor !== c.customer_id && el.value === el.dataset.solaraVal;   // typed by the helper for another customer
          const chosen = !ours && (el.tagName === 'SELECT' ? el.value !== '' && !/^\s*(select|--|choose)/i.test(el.selectedOptions[0]?.text || '')
            : el.value && !zeroish(el.value));
          // the portal's own guess at a name part (Jan Samarth puts the whole Aadhaar name, "Shankar Shingade", in First Name) is replaced
          const prefill = chosen && !el.dataset.solaraHuman && ((/^(first|middle|last)_name$/.test(key) && norm(el.value) !== norm(v)) ||
            (/@/.test(el.value) && !/e-?mail|contact_email/.test(key || '') && !/@/.test(String(v))));   // an e-mail the browser put in an address or invoice box
          if (ours || prefill) setVal(el, '');
          if ((chosen && !prefill) || el.dataset.solaraHuman) { if (!p.kept) { p.kept = true; kept += 1; } continue; }
          if (key === 'consumer_no' && !el.value) { tip('The portal needs a moment. The consumer number is next…', 'busy', 0, stepNo / total); await sleep(PACE.settle); }   // let the portal settle after the dropdowns
          if (!total || stepNo < total) { stepNo += 1; tip(`Filling ${esc(label)} (${stepNo} of ${total})`, 'busy', 0, (stepNo - 1) / total); }
          tileSet(key, 'doing');
          const cal = el.classList.contains('hasDatepicker');   // a jQuery UI calendar box: picked, never typed
          const picked = cal ? await pickDate(el, v) : null;
          const ok = cal ? picked === true : el.tagName === 'SELECT' || el.type === 'date' ? setVal(el, v) : await typeInto(el, v);
          if (cal && !ok) { left.push(`${label} (${picked}: ${v})`); p.failed = true; tileSet(key, 'warn', picked); continue; }
          if (ok && (el.tagName === 'SELECT' || cal || el.value === String(v) || (/^[\d.,\s]+$/.test(el.value) && el.value.replace(/[,\s]/g, '') === String(v).replace(/[,\s]/g, '')))) { filled += 1; done.push(label); p.el = el; p.filled = true; p.failed = false; el.dataset.solaraFor = c.customer_id; el.dataset.solaraVal = el.value; settle(key); if (key === 'consumer_no') caFilled = true; await sleep(PACE.step); }
          else if (key !== 'only_option') { left.push(label); failed.push(label); p.failed = true; settle(key); }   // the page refused or changed the value
        }
      };
      for (const g of radios) {   // Yes / No answers: only what Solara knows from the site visit; the rest is left for the person
        if (g.rs.some(r => r.checked)) { kept += 1; continue; }
        if (!has(c.values[g.key])) { left.push(g.q + ' (answer on the page)'); continue; }
        tileSet(g.key, 'doing');
        if (pickRadio(g, c.values[g.key])) { filled += 1; done.push(g.q); tileSet(g.key, 'ok'); await sleep(PACE.step); } else { left.push(g.q); tileSet(g.key, 'warn', 'choose on the page'); }
      }
      const cb = certBox(root);   // the certification box: ticked only when the owner's switch is on
      if (cb && !cb.checked) {
        if ((await store.get({ certify: false })).certify) { tileSet('certify', 'doing'); if (tickCert(cb)) { filled += 1; done.push('Equipment certification'); tileSet('certify', 'ok'); await sleep(PACE.step); } else { left.push('Equipment certification (tick it)'); tileSet('certify', 'warn'); } }
        else left.push('Equipment certification (tick it yourself)');
      }
      await fillTexts();
      c._refill = fillTexts;
      const checkNames = plan.filter(p => (c.derived || []).includes(p.key) && done.includes(labelOf(p.el).split(' | ')[0]))
        .map(p => labelOf(p.el).split(' | ')[0]);
      panel.dataset.fill = 'files';
      for (const { el, kind, from } of files) {
        if (el.files && el.files.length) { kept += 1; continue; }   // a file you chose stays
        attach.err = '';
        // the quotation: the client's own template for this price, as a PDF; the paper Solara made when there is no template
        const ok = kind === 'quotation' ? (await attach(el, { type: 'draft', cid: c.customer_id, kind: 'quotation', fmt: /doc/i.test(el.accept || '') ? '' : 'pdf' })
            || (ready.has('quotation') && await attach(el, { type: 'file', cid: c.customer_id, key: 'quotation' })))
          : kind === 'agreement' ? await attach(el, ready.has('agreement') ? { type: 'file', cid: c.customer_id, key: 'agreement' } : { type: 'draft', cid: c.customer_id, kind: 'agreement' })
          : from === 'file' ? ready.has(kind) && await attach(el, { type: 'file', cid: c.customer_id, key: kind })
          : from === 'xlsx' ? await attach(el, { type: 'xlsx', cid: c.customer_id })
          : c.docs.includes(kind) && await attach(el, { type: 'doc', cid: c.customer_id, kind });
        if (ok) attached += 1;
        else {
          left.push(kind + (attach.err ? ` (${attach.err})` : c.docs.includes(kind) || kind === 'agreement' ? ' (could not be fetched from Solara)' : ' (not on file)'));
          el.style.outline = '2px solid #F2A6A0';
          fallbackItems.push({ type: 'file', el, key: null, label: FILE_NAMES[kind] || kind, why: 'not in Solara: choose the file' });
        }
      }
      await retryPending(c, customs);
      await suggestLists();
      await retryPending(c, customs);
      await fillTexts();   // the portal clears the CA number when a dropdown above it changes: fill it last
      // pending boxes (the page refused a value, or a list had not loaded): tried again, twice, after a longer wait each time
      for (let round = 1; round <= 2; round++) {
        const bad = plan.filter(q => q.failed && q.el && q.key);
        // only a plain list still without its options is waited for again; one that loaded without Solara's value, or a
        // custom dropdown (already tried again just above), is the person's to choose: a longer wait cannot change it
        const pend = customs.filter(x => x.key && has(c.values[x.key]) && isEmpty(x.el) && x.el.tagName === 'SELECT' && x.el.options.length <= 1);
        if (!bad.length && !pend.length) break;
        tip(`${bad.length + pend.length} box(es) are still pending: trying again (round ${round} of 2)…`, 'busy', 0, 0.95);
        await sleep(PACE.settle * round + 600);
        bad.forEach(q => {
          const label = tileName({ key: q.key, el: q.el });
          for (const arr of [left, failed]) for (let i = arr.length - 1; i >= 0; i--) if (arr[i] === label) arr.splice(i, 1);
          q.failed = false; q.filled = false;
        });
        await retryPending(c, customs);
        await fillTexts();
      }
      // DCR Quantity, then its own Add: only after the portal has read the Excel into Panel Numbers (reading it resets
      // the quantity). Add puts the panels in the item table: a row, not the form's submission; pressed once, and only
      // when it cannot submit.
      const qtyP = step === 'dcr' && (plan.find(q => q.key === 'dcr_qty') ||
        [...root.querySelectorAll('input')].filter(visible).map(el => ({ el })).find(({ el }) => ruleFor(labelOf(el), page) === 'dcr_qty'));
      const lines = () => (dcrSerialBox ? dcrSerialBox.value : '').split(/\n/).filter(x => x.trim()).length;
      if (step === 'dcr' && !qtyP) left.push('Quantity: box not found');
      else if (qtyP && !has(c.values.dcr_qty) && !dcrSerialBox) left.push('Quantity: no panel count in Solara');
      if (qtyP && (has(c.values.dcr_qty) || dcrSerialBox)) {
        let want = +c.values.dcr_qty || 0;
        for (let i = 0; i < 60 && dcrSerialBox && lines() < (want || 1); i++) await sleep(250);
        want = want || lines();
        await sleep(PACE.step);
        const q = qtyP.el.isConnected ? qtyP.el : (freshInput('dcr_qty') || qtyP.el);
        if (!want) left.push('Quantity: Panel Numbers stayed empty');
        else if (setVal(q, String(want)) && q.value === String(want)) {
          filled += 1; done.push(tileName({ key: 'dcr_qty', el: q }));
          // Add: in the Quantity box's own group, or the row it sits in (an <input type=button>, a link or a button)
          const near = [q.closest('.input-group'), q.parentElement, q.parentElement && q.parentElement.parentElement, q.closest('.row,.form-group,tr')].filter(Boolean);
          const addBtn = near.map(n => [...n.querySelectorAll('button, a, input[type=button], [role=button]')]
            .find(x => /^\s*\+?\s*add\s*$/i.test(x.innerText || x.value || x.getAttribute('title') || '') && inert(x))).find(Boolean);
          if (addBtn && !addBtn.dataset.solaraAdded) { addBtn.dataset.solaraAdded = '1'; await sleep(PACE.step); realClick(addBtn); done.push('Add (quantity)'); }
          else if (!addBtn) left.push('Add beside Quantity (press it yourself)');
        } else left.push('Quantity');
        if (dcrSerialBox && lines() !== want) left.push(`Panel Numbers show ${lines()} of ${want}: check the Excel loaded`);
      }
      // a box can appear after an earlier choice (Urban: Urban Local Body Name; Rural: Block and Panchayat): look again, a few times
      const tried = new WeakSet(customs.map(x => x.el));
      for (let pass = 0; pass < 4; pass++) {
        await sleep(PACE.settle);
        const fresh = customsIn(scope()).filter(x => x.key && !tried.has(x.el) && isEmpty(x.el));
        if (!fresh.length) { if (pass) break; continue; }
        for (const x of fresh) {
          tried.add(x.el);
          if (has(c.values[x.key]) && await pickCustom(x.el, c.values[x.key])) { filled += 1; done.push(x.label); await sleep(PACE.step); continue; }
          const names = (await pickCustom(x.el, '', 'list')) || [], hay = addressText(c), inAddr = names.filter(n => norm(n).length > 3 && hay.includes(norm(n)));
          if (inAddr.length === 1 && await pickCustom(x.el, inAddr[0])) { filled += 1; done.push(x.label); left.push(x.label + ' (chosen from the address: check it)'); continue; }
          fallbackItems.push({ type: 'select', el: x.el, key: x.key, label: x.label, options: names.length ? names : null, suggest: inAddr.slice(0, 3), why: has(c.values[x.key]) ? `“${c.values[x.key]}” is not in the list` : 'Solara has no data' });
          showFallback(c);
        }
      }
      ISL.phase = 'waiting';
      if (!showErrors()) tip(left.length ? `Filled ${filled}. ${left.length} left for you.` : `Filled ${filled}${attached ? ' and attached ' + attached : ''}. Check it, then press <b>Next</b>.`, left.length ? 'warn' : 'ok');
      // The vendor's two dialogs (Upload Agreement, Site Feasibility Report): when everything is filled and every document is attached, press Submit once.
      const sc0 = /^vendor\./.test(location.host) ? screenOf(root) : null;
      if (sc0 && /^(Upload Agreement|Site Feasibility Report)$/.test(sc0.name) && MODE !== 'manual' && (await store.get({ autoSubmit: false })).autoSubmit) {
        const files = [...root.querySelectorAll('input[type=file]')], skey = 'solaraSubmit:' + sc0.name + ':' + (c.application_no || c.customer_id);
        const sub = [...root.querySelectorAll('button')].find(b => visible(b) && /^\s*submit\s*$/i.test((b.innerText || '').trim()));
        if (left.length || failed.length || fallbackItems.length) tip(`${sc0.name}: not submitted. ${left.length + failed.length + fallbackItems.length} item(s) need you first.`, 'warn');
        else if (files.some(f => !f.files.length)) tip(`${sc0.name}: a document is not attached yet. Not submitted.`, 'warn');
        else if (!sub) tip(`${sc0.name}: filled. I cannot see the Submit button.`, 'warn');
        else if (sessionStorage.getItem(skey)) tip(`${sc0.name}: already submitted once. Press Submit yourself if it is still open.`, 'idle');
        else {
          sessionStorage.setItem(skey, String(Date.now()));
          for (let i = 0; i < 20 && sub.disabled; i++) await sleep(300);
          tip(`${sc0.name}: filled and attached. Submitting…`, 'busy', 0, 0.9); await sleep(1200); sub.click();
          const gone = await waitFor(() => !document.contains(root) || !visible(root), 8000);
          tip(gone ? `${sc0.name}: submitted.` : `${sc0.name}: Submit pressed; the portal still shows the box. Check it for an error.`, gone ? 'ok' : 'warn');
        }
      }
      setTimeout(() => { if (!left.length && !fallbackItems.length && ISL.phase === 'waiting') { ISL.open = false; islandRender(); } }, 3500);
      // the portal's own buttons stay reachable: an open island that sits on Submit or a declaration box folds to its pill
      setTimeout(() => { if (ISL.phase === 'waiting' && ISL.open && islandCovers(true)) { ISL.open = false; islandRender(); } }, 700);
      panel.dataset.filled = String(filled);
      panel.dataset.attached = String(attached);
      if (!fill.isConnected) { busy = false; return; } // the page was read again meanwhile; the new panel stands
      fill.outerHTML = `<div id="solaraFilled" style="margin-top:8px"><b>Filled ${filled}${attached ? `, attached ${attached}` : ''}.</b>` +
        (kept ? ` Kept ${kept} you had typed.` : '') +
        (failed.length ? `<br><span style="color:#F2A6A0">The page did not accept: ${esc(failed.join(', '))}</span>` : '') +
        (done.length ? `<div style="margin-top:4px;color:#8FA3B2">Filled: ${esc([...new Set(done)].join(', '))}</div>` : '') +
        (checkNames.length ? `<div style="margin-top:4px;color:#F2C879">Check these, Solara worked them out: ${esc(checkNames.join(', '))}</div>` : '') +
        (left.length ? `<br><span style="color:#F2C879">Left for you: ${esc([...new Set(left)].join(', '))}</span>` : '') +
        '<br>Check the page, then press the portal\'s button yourself.</div>';
      const mine = [...root.querySelectorAll('input')].filter(el => visible(el) && !el.value && !el.readOnly && humanOnly(el) && el.type !== 'password');
      if (mine.length) {
        mine.forEach(el => { el.style.outline = '2px solid #F2C879'; });
        mine[0].focus();
        panel.querySelector('#solaraFilled').insertAdjacentHTML('beforeend',
          `<div style="margin-top:6px;padding:6px;border-radius:6px;background:#3A2E12;color:#F2C879"><b>Your turn:</b> type the ${esc(mine.map(el => labelOf(el).split(' | ')[0] || 'code').join(' and '))}, then press the portal's button. Solara fills the next page by itself.</div>`);
      }
      if ((caFilled || await running()) && (() => { const f = freshInput('consumer_no'); return f && f.value; })()) { tip('Consumer number is in. Pressing <b>Fetch Details</b>…', 'busy'); await sleep(600); }
      if ((caFilled || await running()) && (() => { const f = freshInput('consumer_no'); return f && f.value; })() && openApplyCard('fetch'))
      {
        panel.querySelector('#solaraFilled').insertAdjacentHTML('beforeend', '<div id="solaraFetch" style="margin-top:6px;color:#5FD3A8">Pressed <b>Fetch Details</b>…</div>');
        // the portal answers in a few seconds: details, or "Data not Available" (seen live with an unknown CA number)
        for (let i = 0; i < 30; i++) {
          await sleep(300);
          const dlg = (document.querySelector('.p-dialog, [role=dialog]') || document.body).innerText, note = panel.querySelector('#solaraFetch');
          if (/data\s+not\s+available/i.test(dlg)) {
            note.style.color = '#F2A6A0';
            note.innerHTML = 'The portal has <b>no data for this consumer number</b>. Check the CA number on the bill and type the right one below.';
            const caEl = freshInput('consumer_no');
            tip('The portal has no data for this consumer number. Check it and correct it below.', 'warn');
            if (caEl) { fallbackItems.push({ type: 'text', el: caEl, key: 'consumer_no', label: shown(caEl) || 'Consumer number', why: 'the portal found no data for ' + caEl.value }); showFallback(c); }
            break;
          }
          if (!/fetch\s+details/i.test(dlg) || /^\s*next\s*$/im.test(dlg) && !/please fill required/i.test(dlg)) { note.innerHTML = 'Fetch Details done. Check the details that appear, then press Next yourself.'; break; }
        }
      }
      lastFill = { root, left: [...left], failed: [...failed] };
      await forwardStep();
      ask({ type: 'report', body: { customer_id: c.customer_id, portal: location.host, attached: filled + attached,
        page: location.host + location.pathname, left: [...new Set(left)] } }).then(r => {
        if (r && !r.ok) panel.querySelector('#solaraFilled')?.insertAdjacentHTML('beforeend',
          `<br><span style="color:#F2A6A0">Solara could not be told what was filled: ${esc(r.error)}</span>`); });
      sig = signature(); busy = false;
    };
    fill.onclick = async () => {
      if (fillBusy) return; fillBusy = true;
      let res;
      try { res = await fillAll(); }
      catch (err) { // never leave the owner with a button that silently did nothing
        const at = panel.querySelector('#solaraFill,#solaraFilled');
        if (at) at.outerHTML = note(`Could not finish filling: ${esc(err.message || err)}. Press &#8635; and try again, or type the rest.`, '#F2A6A0');
        ask({ type: 'report', body: { customer_id: c.customer_id, page: location.host + location.pathname, left: ['co-pilot error: ' + String(err.message || err).slice(0, 50)] } });
      } finally { fillBusy = false; busy = false; }
      if (res === 'again') { const next = panel.querySelector('#solaraFill'); if (next) next.onclick(); }
    };
    // hands-free mode (options page): fill as soon as the page opens, then ask the owner for the
    // OTP / CAPTCHA, which only a person types. Never submits, never types the OTP or CAPTCHA.
    store.get({ auto: false, run: null }).then(({ auto, run }) => {
      const going = run && run.cid === c.customer_id && Date.now() - run.at < 60 * 60 * 1000;
      const onceKey = 'solaraAuto:' + location.pathname + location.hash + ':' + c.customer_id;
      // by itself only on a page that is safe to fill: nothing to sort out first, not filed already, not just submitted
      const safe = !filedAlready && !/submitted successfully|updated successfully|generated successfully/i.test(root.innerText);
      const now = afterNextGo; afterNextGo = false;   // one new screen, one fill: a later re-read of the page does not fill again
      if (MODE === 'auto' && sure && safe && (now || ((auto || going) && !sessionStorage.getItem(onceKey) && Date.now() - pbLastRun > 600000))) { sessionStorage.setItem(onceKey, '1'); fill.onclick(); }
    });
  }

  store.get('handoff').then(x => { handoff = x.handoff || null; }).finally(safeScan);
  try { chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ['islandV', 'islandH', 'panelV', 'panelH', 'gap'].some(k => ch[k])) { Object.keys(LAYOUT).forEach(k => { if (ch[k]) LAYOUT[k] = ch[k].newValue; }); applyLayout(); return; }
    if (area !== 'local' || !ch.handoff) return;
    handoff = ch.handoff.newValue || null;
    panel.querySelector('#solaraHandoff')?.remove();
    panel.querySelector('#solaraBody')?.insertAdjacentHTML('afterbegin', banner());
  }); } catch (e) { /* dead page */ }
  // ---------- vendor portal: open "Site Feasibility Report" from the application's Action menu ----------
  // On the vendor's My Applications: the application's row has a chevron that opens an expansion row; its Action button opens a menu
  // (Upload Agreement, View Application, Site Feasibility Report). Seen on the real portal.
  async function openVendorAction(c, re) {
    const app = c.application_no; if (!app) return false;
    const row = await waitFor(() => [...document.querySelectorAll('tbody tr')].find(r => visible(r) && !panel.contains(r) && (r.innerText || '').includes(app) && r.querySelectorAll('td').length > 3), 6000);
    if (!row) return false;
    const actionBtn = () => { const n = row.nextElementSibling; return n && [...n.querySelectorAll('button')].find(b => visible(b) && /^\s*action\s*$/i.test(b.innerText || '')); };
    if (!actionBtn()) { const chev = row.querySelector('td:last-child button'); if (chev) chev.click(); await waitFor(actionBtn, 4000); }
    const act = actionBtn(); if (!act) return false;
    act.click();
    const item = await waitFor(() => [...document.querySelectorAll('.p-menuitem a,.p-menuitem-link,li[role=menuitem],li a')].find(e => visible(e) && !panel.contains(e) && re.test((e.innerText || '').trim())), 5000);
    if (!item) return false;
    const here = location.href; item.click();
    await sleep(1500);
    if (location.href === here && visible(item)) { realClick(item); await sleep(1500); }   // a plain click was not taken: the full pointer sequence
    if (location.href === here && visible(item) && item.parentElement) { realClick(item.parentElement); }
    return true;
  }
  const openFeasibility = c => openVendorAction(c, /^\s*site feasibility report\s*$/i);
  let sfrBusy = false;
  setInterval(async () => {
    if (sfrBusy || fillBusy || pbActive || !isOwner() || !/^vendor\./.test(location.host)) return;
    if (scope() !== document.body || screenOf(document.body)) return;   // a dialog is already open
    const rec = await recalled(); if (!rec) return;
    let c = null;
    c = fresh(rec.cid);
    if (!c) { const r = await ask({ type: 'lookup', cid: rec.cid }); if (r && r.ok) c = keep(rec.cid, r.data); }
    if (!c || !c.application_no || !(document.body.innerText || '').includes(c.application_no)) return;
    const fl = (await store.get({ flow: null })).flow;
    if (fl && fl.step === 'applications' && !fl.agr && MODE !== 'manual') {   // the flow: the agreement first
      sfrBusy = true;
      try { await store.set({ flow: { ...fl, agr: Date.now() } }); tip('Opening Upload Agreement…', 'busy', 0, 0.2); if (!(await openVendorAction(c, /^\s*upload agreement\s*$/i))) tip('I could not open Upload Agreement. Use Action on the application.', 'warn'); } catch (err) { /* newer copy */ } finally { sfrBusy = false; }
      return;
    }
    const key = 'solaraSFR:' + c.application_no;
    if (Date.now() - (+sessionStorage.getItem(key) || 0) < 600000) return;
    sfrBusy = true;
    try {
      sessionStorage.setItem(key, String(Date.now()));
      if (MODE === 'manual') {
        ISL.tiles = [{ k: 'sfr', l: 'Open Site Feasibility Report', v: c.application_no, s: '' }]; ISL.cust = { name: c.name, id: c.customer_id };
        ISL.actions = { fillOne: async () => { tileSet('sfr', 'doing'); tileSet('sfr', (await openFeasibility(c)) ? 'ok' : 'warn'); }, change: () => pick() };
        ISL.open = true; ISL.fresh = true; tip('Manual: open the Site Feasibility Report.', 'idle'); return;
      }
      tip('Opening the Site Feasibility Report…', 'busy', 0, 0.2);
      const ok = await openFeasibility(c);
      if (ok && fl) store.remove('flow');   // the flow ends here
      if (!ok) tip('I could not open the Site Feasibility Report. Use Action on the application.', 'warn');
    } catch (err) { if (!/newer copy/.test(err && err.message)) tip('Site Feasibility: ' + esc((err && err.message) || err), 'warn'); } finally { sfrBusy = false; }
  }, 1800);
  // ---------- Find A Vendor: search the vendor, pick it from the list, press Select Vendor ----------
  const OURS_SEL = '#solaraToast,#solaraPanel,#solaraFallback';
  const textBoxes = () => [...document.querySelectorAll('input,textarea,[contenteditable=true]')].filter(el => visible(el) && !el.readOnly && !el.disabled &&
    !['hidden', 'checkbox', 'radio', 'submit', 'button', 'file', 'password', 'number', 'date'].includes(el.type) && !el.closest('.p-dropdown,.p-select,.p-multiselect') && !el.closest(OURS_SEL));
  const vendorBox = () => {
    const boxes = textBoxes();
    // 1. under the "Search Vendor" heading, whatever tag it is in: the nearest text box below it
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let h = null;
    while (w.nextNode()) { const n = w.currentNode; if (/^\s*search vendor\s*$/i.test(n.nodeValue) && n.parentElement && visible(n.parentElement) && !n.parentElement.closest(OURS_SEL)) h = n.parentElement; }
    if (h) {
      const hr = h.getBoundingClientRect();
      const near = boxes.map(el => ({ el, r: el.getBoundingClientRect() })).filter(x => x.r.top >= hr.bottom - 8 && x.r.top - hr.bottom < 220 && x.r.left < hr.left + 400).sort((p, q) => p.r.top - q.r.top)[0];
      if (near) return near.el;
    }
    // 2. a box that says "Search" in the left sidebar, below the page header
    return boxes.filter(el => { const r = el.getBoundingClientRect(); return /search/i.test([el.placeholder, el.getAttribute('aria-label'), el.name, el.id].join(' ')) && r.left < window.innerWidth * 0.4 && r.top > 120; })
      .sort((p, q) => p.getBoundingClientRect().top - q.getBoundingClientRect().top)[0] || null;
  };
  const vendorTerm = async () => {
    const typed = ((await store.get({ vendorSearch: '' })).vendorSearch || '').trim(); if (typed) return typed;
    const rec = await recalled();   // the company name Solara prints on the documents (SOLARA_VENDOR_NAME)
    const kept = rec && fresh(rec.cid); if (kept && kept.values.vendor) return String(kept.values.vendor).trim();
    const r = rec && await ask({ type: 'lookup', cid: rec.cid });
    return ((r && r.ok && r.data.values.vendor) || '').trim();
  };
  // the "Select Vendor" buttons whose own card (the smallest block holding just that one button) names the vendor
  const vendorCards = term => {
    const all = [...document.querySelectorAll('button,[role=button]')].filter(b => visible(b) && !panel.contains(b) && /^\s*select\s+vendor\s*$/i.test((b.innerText || '').trim()));
    return all.filter(b => {
      let card = b;
      while (card.parentElement && card.parentElement !== document.body && all.filter(x => card.parentElement.contains(x)).length === 1) card = card.parentElement;
      return norm(card.innerText).includes(norm(term));
    });
  };
  async function vendorSearchStep(term) {
    tileSet('vendor', 'doing');
    const el = vendorBox(); if (!el) { tileSet('vendor', 'warn', 'search box not found'); return false; }
    if (!norm(el.value).includes(norm(term))) { setVal(el, ''); await typeInto(el, term); }
    // either a list of suggestions appears (click the line), or the page filters its cards while typing (one card is left)
    const got = await waitFor(() => [...document.querySelectorAll('li,[role=option],.p-autocomplete-item,.dropdown-item,.autocomplete-item,.suggestion')]
      .find(o => visible(o) && !panel.contains(o) && norm(o.innerText).includes(norm(term)) && (o.innerText || '').length < 120) || (vendorCards(term).length === 1 ? 'cards' : null), 8000);
    const hit = got && got !== 'cards' ? got : null;
    if (hit) { realClick(hit); await sleep(PACE.step * 3); }
    const ok = !!hit || vendorCards(term).length === 1;
    tileSet('vendor', ok ? 'ok' : 'warn', ok ? null : 'not in the list');
    return ok;
  }
  async function vendorSelectStep(term, byOwner) {
    tileSet('select', 'doing');
    const b = await waitFor(() => { const c = vendorCards(term); return c.length === 1 ? c[0] : null; }, 8000);
    if (!b) { tileSet('select', 'warn', 'not exactly one match: press it yourself'); return false; }
    // byOwner: the owner pressed the island's own button for this. Otherwise only with the options switch on.
    if (!byOwner && !(await store.get({ autoSubmit: false })).autoSubmit) {
      b.classList.add('solara-ring'); b.scrollIntoView({ block: 'center', behavior: 'auto' });
      tileSet('select', 'warn', 'press it yourself'); return 'wait';
    }
    await sleep(PACE.step); realClick(b); tileSet('select', 'ok', 'pressed'); return true;
  }
  // Screen awareness: the island says which screen it recognises while it is idle.
  const SCREEN_NAMES = [[/#\/signed-in\/(submit|update)-installation/i, 'Submit Installation', 'url'], [/#\/signed-in\/find-vendor/i, 'Find A Vendor', 'url'], [/find a vendor/i, 'Find A Vendor'], [/consumer request list/i, 'Consumer Request List'], [/my application/i, 'My Application']];
  let lastAware = '';
  // the customer chosen earlier is shown on every screen, with Change beside the name
  const showWho = async () => { if (ISL.cust) return; const rec = await recalled(); if (!rec) return;
    let c = fresh(rec.cid); if (!c) { const r = await ask({ type: 'lookup', cid: rec.cid }); if (r && r.ok) c = r.data; }
    if (c && !ISL.cust) { ISL.cust = { name: c.name, id: c.customer_id }; islandRender(); } };
  setInterval(() => {
    if (!isOwner() || fillBusy || pbActive || vendorBusy || ISL.kind === 'busy') return;
    const t = document.body.innerText || '';
    const name = startModal() ? 'Start a new Application' : (screenOf(document.body) || {}).name || (SCREEN_NAMES.find(([re, , url]) => re.test(url ? location.href : t)) || [])[1] || '';
    if (name && name !== lastAware && ISL.kind === 'idle') { lastAware = name; tip(`Screen: ${esc(name)}`, 'idle'); showWho(); }
    else if (!name) lastAware = '';
  }, 2000);
  let vendorBusy = false;
  setInterval(async () => {
    if (vendorBusy || !isOwner()) return;
    const onFind = /#\/signed-in\/find-vendor/i.test(location.href) || /find a vendor/i.test(document.body.innerText);
    if (!onFind) return;
    if (fillBusy || pbActive) { if (/find-vendor/i.test(location.href)) { fillBusy = false; pbActive = false; } else return; }   // a stale run from the earlier box must not hold this screen
    if (!vendorBox()) {
      if (Date.now() - (+sessionStorage.getItem('solaraVendorWarn') || 0) > 30000) { sessionStorage.setItem('solaraVendorWarn', String(Date.now())); ISL.open = true; ISL.fresh = true; tip(`Find A Vendor: I cannot see the Search Vendor box yet (${textBoxes().length} text boxes on the page).`, 'warn'); }
      return;
    }
    const key = 'solaraVendor:' + location.href;
    if (Date.now() - (+sessionStorage.getItem(key) || 0) < 600000) return;   // done once; a failed try may repeat after 20 s; Retry repeats at once
    vendorBusy = true;
    try {
      sessionStorage.setItem(key, String(Date.now() - 580000));   // counts as done only when Select Vendor was pressed
      const term = await vendorTerm();
      ISL.pend = null; ISL.steps = [];
      ISL.tiles = [{ k: 'vendor', l: 'Search vendor', v: term, s: '' }, { k: 'select', l: 'Select Vendor button', v: 'press it', s: '' }];
      ISL.actions = { retry: () => { sessionStorage.removeItem(key); }, change: () => pick() };
      if (MODE === 'manual') {
        ISL.actions.fillOne = k => k === 'vendor' ? vendorSearchStep(term) : vendorSelectStep(term, true);
        ISL.open = true; ISL.fresh = true; tip('Manual: search the vendor, then press Select Vendor.', 'idle'); return;
      }
      ISL.open = true; ISL.fresh = true; ISL.phase = 'filling';
      tip(`Find A Vendor. Searching “${esc(term)}”…`, 'busy', 0, 0.1);
      const ok = (await vendorSearchStep(term)) && (await vendorSelectStep(term));
      ISL.phase = 'waiting'; if (ok) sessionStorage.setItem(key, String(Date.now()));
      tip(ok === 'wait' ? 'Your company is found. Press <b>Select Vendor</b> yourself: it cannot be changed for 45 days.'
        : ok ? 'Vendor selected. Continue on the next screen.' : 'I could not select the vendor by myself. Do it on the page.', ok === true ? 'ok' : 'warn');
      if (ok === true && (await store.get({ flowOn: false })).flowOn) handToVendor();
    } catch (err) { /* a newer copy took over */ } finally { vendorBusy = false; }
  }, 600);
  // ---------- the whole flow in one go ----------
  // consumer login -> details -> Next -> Select Vendor -> (here) sign out -> vendor login -> My Applications -> Upload Agreement -> Site Feasibility Report.
  // The state lives in chrome.storage (shared by both portals). Passwords, CAPTCHAs and OTPs are always the person's.
  const VENDOR_HOME = 'https://vendor.pmsuryaghar.gov.in/';
  const clickable = re => [...document.querySelectorAll('a,button,li,span,div,p-button')].filter(e => visible(e) && !panel.contains(e) && re.test((e.innerText || '').trim()) && (e.innerText || '').length < 40).pop();
  async function handToVendor() {
    await store.set({ flow: { step: 'vendor-login', at: Date.now() } });
    tip('Vendor selected. Signing out of the consumer login…', 'busy', 0, 0.8);
    await sleep(2500);
    let out = clickable(/^\s*(log ?out|sign ?out)\s*$/i);
    if (!out) { const me = clickable(/^\s*(profile|my profile|account)\s*$/i) || document.querySelector('.p-avatar,.profile,[class*=user-menu],[class*=avatar]'); if (me) { me.click(); await sleep(700); out = clickable(/^\s*(log ?out|sign ?out)\s*$/i); } }
    if (out) { out.click(); const yes = await waitFor(() => [...document.querySelectorAll('button')].find(b => visible(b) && !panel.contains(b) && /^\s*(yes|ok|confirm|log ?out|sign ?out)\s*$/i.test((b.innerText || '').trim())), 2500); if (yes) yes.click(); await sleep(1500); }
    else tip('I could not find Logout on the consumer side. Going to the vendor login anyway.', 'warn', 3000);
    location.href = VENDOR_HOME;
  }
  setInterval(async () => {
    if (!isOwner() || !/^vendor\./.test(location.host)) return;
    const fl = (await store.get({ flow: null })).flow; if (!fl || fl.step !== 'vendor-login') return;
    if (Date.now() - fl.at > 3 * 3600000) { await store.remove('flow'); return; }
    if (!/signed-in/i.test(location.href)) { if (!sessionStorage.getItem('solaraFlowTold')) { sessionStorage.setItem('solaraFlowTold', '1'); ISL.open = true; ISL.fresh = true; tip('Vendor login: sign in yourself (password, CAPTCHA, OTP). I continue the moment you are in.', 'idle'); } return; }
    if (!/#\/signed-in\/my-application/i.test(location.href)) { await store.set({ flow: { ...fl, step: 'applications', at: Date.now() } }); tip('Signed in. Opening My Applications…', 'busy', 0, 0.3); location.hash = '#/signed-in/my-application'; return; }   // the sidebar is icons only: the route is used
  }, 2000);
  // The island's button: search the vendor and press Select Vendor now, whatever the earlier tries did.
  async function runVendorNow() {
    if (vendorBusy) return;
    vendorBusy = true;
    try {
      const term = await vendorTerm();
      ISL.pend = null; ISL.steps = [];
      ISL.tiles = [{ k: 'vendor', l: 'Search vendor', v: term, s: '' }, { k: 'select', l: 'Select Vendor button', v: 'press it', s: '' }];
      ISL.open = true; ISL.fresh = true; ISL.phase = 'filling';
      tip(`Searching “${esc(term)}”…`, 'busy', 0, 0.15);
      const ok = (await vendorSearchStep(term)) && (await vendorSelectStep(term, true));
      ISL.phase = 'waiting'; if (ok) sessionStorage.setItem('solaraVendor:' + location.href, String(Date.now()));
      tip(ok ? 'Vendor selected. Continue on the next screen.' : 'I could not find or select the vendor. Check the search box, or do it on the page.', ok ? 'ok' : 'warn');
      if (ok === true && (await store.get({ flowOn: false })).flowOn) handToVendor();
    } catch (err) { /* a newer copy took over */ } finally { vendorBusy = false; }
  }
  // ---------- consumer login: the mobile number is filled for the chosen customer; the CAPTCHA and the OTP are the person's ----------
  const loginBoxes = () => {
    const ins = [...document.querySelectorAll('input')].filter(el => visible(el) && !el.closest(OURS_SEL) && !['hidden', 'checkbox', 'radio', 'submit', 'button', 'file'].includes(el.type));
    const mob = ins.find(el => !el.readOnly && !el.disabled && !humanOnly(el) && ruleFor(labelOf(el)) === 'mobile');
    const human = ins.filter(el => humanOnly(el) && !el.readOnly && !el.disabled);
    return mob && (human.length || /captcha|otp/i.test(document.body.innerText)) ? { mob, human } : null;
  };
  let loginBusy = false, loginAsked = false;
  setInterval(async () => {
    if (loginBusy || !isOwner() || !/^consumer\.|jansamarth\.in$/.test(location.host) || /signed-in/i.test(location.href)) return;
    const b = loginBoxes(); if (!b) { loginAsked = false; return; }
    const key = 'solaraLogin:' + location.href;
    if (Date.now() - (+sessionStorage.getItem(key) || 0) < 120000) return;
    loginBusy = true;
    try {
      const rec = await recalled();
      if (!rec) { if (!loginAsked) { loginAsked = true; await pick(); } return; }   // who is logging in? asked once
      let c = null;
      c = fresh(rec.cid);
      if (!c) { const r = await ask({ type: 'lookup', cid: rec.cid }); if (r && r.ok) c = keep(rec.cid, r.data); }
      if (!c) return;
      sessionStorage.setItem(key, String(Date.now()));
      const mobile = digits(c.values && c.values.mobile).slice(-10);
      ISL.pend = null; ISL.steps = []; ISL.cust = { name: c.name, id: c.customer_id };
      ISL.tiles = [{ k: 'mobile', l: 'Mobile number', v: mobile, s: '' }, { k: 'human', l: 'CAPTCHA and OTP', v: 'you type these', s: '' }];
      ISL.actions = { change: () => pick(), retry: () => sessionStorage.removeItem(key) };
      ISL.open = true; ISL.fresh = true;
      if (!/^[6-9]\d{9}$/.test(mobile)) { tileSet('mobile', 'warn', 'not in Solara'); tip('Consumer login: Solara has no mobile number for this customer. Type it yourself.', 'warn'); return; }
      if (MODE === 'manual') { ISL.actions.fillOne = k => { if (k !== 'mobile') return; const el = loginBoxes()?.mob; if (el) { tileSet('mobile', 'doing'); typeInto(el, mobile).then(ok => { tileSet('mobile', ok ? 'ok' : 'warn'); if (ok) { const h = loginBoxes()?.human[0]; if (h) h.focus(); } }); } };
        tip('Consumer login: press Fill for the mobile number.', 'idle'); return; }
      tip('Consumer login: filling the mobile number…', 'busy', 0, 0.3);
      tileSet('mobile', 'doing');
      if (digits(b.mob.value) !== mobile) { setVal(b.mob, ''); await typeInto(b.mob, mobile); }
      const ok = digits(b.mob.value) === mobile;
      tileSet('mobile', ok ? 'ok' : 'warn', ok ? null : 'not accepted');
      tileSet('human', 'doing');
      if (b.human[0]) b.human[0].focus();
      tip(ok ? 'Mobile number is in. Type the CAPTCHA, press Send OTP, then type the OTP. I wait for you.' : 'The portal did not take the mobile number. Type it yourself, then the CAPTCHA and the OTP.', ok ? 'ok' : 'warn');
    } catch (err) { /* a newer copy took over */ } finally { loginBusy = false; }
  }, 1200);
  // Next pressed: if the portal refuses, say why. A new screen is found by the watcher below.
  document.addEventListener('click', e => {
    const b = e.target && e.target.closest && e.target.closest('button,[role=button],input[type=submit]');
    if (!b || panel.contains(b) || !isOwner()) return;
    if (!/^\s*(next|save\s*(&|and)\s*(continue|next)|continue)\s*$/i.test(((b.innerText || b.value || '') + '').trim())) return;
    setTimeout(() => { if (!showErrors() && !fillBusy) tip('Looking for the next screen…', 'busy'); }, 700);
  }, true);
  // The screen watcher: each new screen of the application form is filled by itself 2 seconds after it appears,
  // with the status live on the island. One fill per screen and address; the island's Fill button can repeat it.
  let watchBusy = false;
  setInterval(async () => {
    if (watchBusy || fillBusy || pbActive || !isOwner() || (startModal() && !profileDialog())) return;
    const sc = screenOf(document.body); if (!sc) return;
    // the vendor's View Application shows the same words with nothing to type in (seen on the 6 Dec 2026 call)
    if (![...scope().querySelectorAll('input,select,textarea')].some(el => visible(el) && !el.readOnly && !el.disabled && !panel.contains(el) &&
      !['hidden', 'checkbox', 'radio', 'submit', 'button', 'file'].includes(el.type))) return;
    const sig = sc.name + '|' + location.href; if (screensDone.has(sig)) return;
    watchBusy = true;
    try {
      if (!(await recalled()) && sc.name !== 'Upload Agreement' && !openRowApp()) return;   // the Upload Agreement dialog names its own customer
      screensDone.add(sig);
      if (MODE === 'manual') { await scan(); return; }
      const quick = sc.name === 'Financial details' || sc.name === 'My Profile';   // two amount boxes: no waiting
      ISL.phase = 'filling'; tip(quick ? `Found <b>${esc(sc.name)}</b>. Filling…` : `Found <b>${esc(sc.name)}</b>. Filling in 2 seconds…`, 'busy', 0, 0.05);
      await sleep(quick ? 250 : 2000);
      if (!screenOf(document.body)) { screensDone.delete(sig); return; }
      if (fillBusy || busy || panel.querySelector('#solaraFilled') || panel.dataset.marked) return;   // the owner pressed Fill meanwhile: theirs stands
      if (quick) {   // the income boxes: the amounts are per customer, kept in Solara's Details; say plainly when they are not there yet
        const rec = await recalled(), r = rec && await ask({ type: 'lookup', cid: rec.cid }), v = (r && r.ok && r.data.values) || {};
        if (r && r.ok && !(v.annual_income && v.net_income)) {
          ISL.open = true; ISL.fresh = true;
          tip(`${esc(r.data.name || 'This customer')}: ${[!v.annual_income && 'gross annual income', !v.net_income && 'net annual income'].filter(Boolean).join(' and ')} not in Solara yet. Enter it in Details, then press Fill.`, 'warn');
        }
      }
      afterNextGo = true; await scan();
      setTimeout(() => { afterNextGo = false; }, 6000);
    } catch (err) { /* a newer copy took over */ } finally { watchBusy = false; }
  }, 1200);
  // ---------- the profile box: wait for it, fill it, press Save, then Apply ----------
  const profSaved = new WeakSet(), profFilled = new WeakSet();
  let profBusy = false, profNoted = 0;
  // Name, e-mail, address, state, district and PIN from Solara, typed slowly into the profile box. The mobile number is the portal's own.
  async function fillProfile(d, rec) {
    const r = fresh(rec.cid) ? { ok: true, data: fresh(rec.cid) } : await ask({ type: 'lookup', cid: rec.cid });
    if (!r || !r.ok) { tip('My Profile: could not reach Solara.', 'warn'); profFilled.delete(d); return; }
    keep(rec.cid, r.data);
    const v = r.data.values || {};
    ISL.cust = { name: r.data.name, id: r.data.customer_id };
    tip(`My Profile: filling for ${esc((r.data.name || '').split(' ')[0])}…`, 'busy', 0, 0.2);
    const keyOf = el => { const l = labelOf(el); return /e-?mail/.test(l) ? 'email' : /communication|address/.test(l) ? 'address' : /pin ?code|pincode/.test(l) ? 'pin' : /mobile|phone/.test(l) ? null : /\bname\b/.test(l) ? 'name' : undefined; };
    for (const el of [...d.querySelectorAll('input')].filter(i => visible(i) && !i.readOnly && !i.disabled && !['hidden', 'checkbox', 'radio'].includes(i.type) && !i.closest('.p-dropdown,.p-select'))) {
      const k = keyOf(el); if (!k || !has(v[k]) || String(el.value || '').trim()) continue;
      await typeInto(el, String(v[k])); await sleep(PACE.step);
    }
    for (const el of [...d.querySelectorAll(CUSTOM)].filter(visible)) {
      if (!isEmpty(el)) continue;
      const l = labelOf(el), k = /district/.test(l) ? 'district' : /state/.test(l) ? 'state' : null;
      if (k && has(v[k])) { await pickCustom(el, v[k]); await sleep(PACE.step); }
    }
  }
  setInterval(async () => {
    if (profBusy || !isOwner()) return;
    const d = profileDialog(); if (!d) return;
    sessionStorage.setItem('solaraProfileSeen', '1');
    if (profSaved.has(d) || MODE === 'manual') return;
    const rec = await recalled(); if (!rec) { if (!profNoted) { profNoted = Date.now(); await pick(); } return; }
    profBusy = true;
    try {
      const inputs = [...d.querySelectorAll('input')].filter(i => visible(i) && !i.readOnly && !i.disabled && !['hidden', 'checkbox', 'radio'].includes(i.type) && !i.closest('.p-dropdown,.p-select'));
      const drops = [...d.querySelectorAll(CUSTOM)].filter(visible);
      const need = inputs.filter(i => /name|address|pin|e-?mail/i.test(labelOf(i)) && !/mobile/i.test(labelOf(i)));
      if (!profFilled.has(d)) { profFilled.add(d); await fillProfile(d, rec); return; }
      const done = need.length && need.every(i => String(i.value || '').trim()) && drops.every(x => !isEmpty(x));
      if (!done) { if (Date.now() - profNoted > 6000) { profNoted = Date.now(); tip('My Profile: waiting for it to be filled…', 'busy', 0, 0.5); } return; }
      const save = [...d.querySelectorAll('button')].find(b => visible(b) && /^\s*save\s*$/i.test(b.innerText || ''));
      if (!save) return;
      if (save.disabled) { if (Date.now() - profNoted > 15000) { profNoted = Date.now(); ISL.open = true; ISL.fresh = true; tip('My Profile is filled. Save is not available yet: if the portal asks you to verify the e-mail with an OTP, do it. I press Save and go on with Apply after.', 'warn'); } return; }
      if (portalErrors().length) return;
      profSaved.add(d); tip('My Profile is filled. Saving…', 'busy', 0, 0.9); await sleep(PACE.step * 2);
      save.click();
      const gone = await waitFor(() => !profileDialog(), 12000);
      tip(gone ? 'Profile saved. Next: Apply for Solar Rooftop.' : 'Save was pressed; the profile box is still open. Check it for a message.', gone ? 'ok' : 'warn');
      if (gone) { fillBusy = false; pbDone = false; pbAsked = false; pbLastRun = 0; setTimeout(() => { if (startModal()) startModalFlow(true); else rescanSoon(100); }, 800); }   // the Apply box, if it is open, goes on now
    } catch (err) { /* a newer copy took over */ } finally { profBusy = false; }
  }, 1200);
  // ---------- vendor: Submit Installation (My Application > Action > Submit Installation, five steps) ----------
  // Asked first: on My Application the island offers "Submit installation" for the chosen customer; only after the owner presses it
  // are steps 1 and 2 filled (location, the map, the inverter row and its serial, the DCR certificate, channel partner No) and
  // Save & Next pressed on each. Steps 3 to 5 (plant photo, protection checklist, final submission) are the owner's.
  const INST_KEY = 'solaraInst';
  const instGo = () => { try { const x = JSON.parse(sessionStorage.getItem(INST_KEY) || 'null'); return x && Date.now() - x.at < 15 * 60 * 1000 ? x : null; } catch (e) { return null; } };
  const nearly = (a, b) => Math.abs(parseFloat(a) - parseFloat(b)) < 0.0002;
  const btnByText = (root, re) => [...root.querySelectorAll('button,[role=button],a.p-button')].find(b => visible(b) && !panel.contains(b) && re.test((b.innerText || b.getAttribute('aria-label') || '').trim()));
  let instOfferFor = '';
  setInterval(async () => {
    if (!isOwner() || !/^vendor\./.test(location.host) || !/#\/signed-in\/my-application/i.test(location.href) || fillBusy || pbActive || instBusy) return;
    const rec = await recalled(); if (!rec) return;
    const c = (fresh(rec.cid)) || ((await ask({ type: 'lookup', cid: rec.cid })).data);
    if (!c || !c.application_no || !(document.body.innerText || '').includes(c.application_no)) return;
    if (instOfferFor === c.application_no && ISL.actions && ISL.actions.subinst) return;
    instOfferFor = c.application_no;
    ISL.cust = { name: c.name, id: c.customer_id }; ISL.pend = null; ISL.steps = []; ISL.tiles = [];
    ISL.actions = { ...(ISL.actions || {}), subinst: () => startSubmitInstallation(c), change: () => pick() };
    ISL.open = true; ISL.fresh = true;
    tip(`Installation pending for ${esc((c.name || '').split(' ')[0])}. Submit the installation now?`, 'idle');
  }, 2500);
  let instBusy = false;
  async function startSubmitInstallation(c) {
    sessionStorage.setItem(INST_KEY, JSON.stringify({ cid: c.customer_id, app: c.application_no, at: Date.now(), step: 1 }));
    tip('Opening Action → Submit Installation…', 'busy', 0, 0.1);
    if (!(await openVendorAction(c, /^\s*(submit|update) installation\s*$/i))) tip('I could not open Submit Installation. Use Action on the application.', 'warn');
  }
  async function pickFromMap(c) {
    const lat = String(c.values.lat || ''), lng = String(c.values.lng || '');
    if (!/^-?\d+(\.\d+)?$/.test(lat) || !/^-?\d+(\.\d+)?$/.test(lng)) return 'no latitude and longitude in Solara';
    const main = () => [...document.querySelectorAll('input[placeholder*="latitude" i],input[placeholder*="longitude" i]')].filter(visible);
    const have = () => { const [a, b] = main(); return a && b && nearly(a.value, lat) && nearly(b.value, lng); };
    if (have()) return true;
    const open = btnByText(document, /pick from map/i); if (!open) return 'no "Pick from map" button';
    open.click();
    const dlg = await waitFor(() => [...document.querySelectorAll('.p-dialog,[role=dialog]')].find(d => visible(d) && /map picker/i.test(d.innerText || '')), 8000); if (!dlg) return 'the map did not open';
    const find = await waitFor(() => dlg.querySelector('input[placeholder*="Find address" i],.esri-search__input'), 12000); if (!find) return 'no "Find address or place" box';
    tip('Map: searching the latitude and longitude…', 'busy', 0, 0.5); await sleep(PACE.step);
    find.focus(); await typeInto(find, `${lat}, ${lng}`); await sleep(PACE.step);
    (dlg.querySelector('.esri-search__submit-button,[aria-label=Search]') || { click() { /* none */ } }).click();
    find.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    await sleep(2500);
    // the panel under the map shows what is chosen; when the search did not set it, the two boxes are typed
    const la = dlg.querySelector('#latitude,input[id*=lat i]'), lo = dlg.querySelector('#longitude,input[id*=lon i]');
    if (la && lo && !(nearly(la.value, lat) && nearly(lo.value, lng))) { await typeInto(la, lat); await typeInto(lo, lng); await sleep(PACE.step); }
    const sel = btnByText(dlg, /^\s*select\s*$/i); if (!sel) return 'no Select button on the map';
    sel.click();
    await waitFor(() => !visible(dlg), 6000); await sleep(PACE.settle / 2);
    return have() ? true : 'the page did not take the coordinates';
  }
  async function instStep1(c) {
    const v = c.values, say1 = t => tip(`Submit Installation, step 1: ${t}`, 'busy', 0, 0.3);
    const dd = (name) => { const h = document.querySelector(`p-dropdown[formcontrolname=${name}]`); return h && (h.querySelector('.p-dropdown') || h); };
    for (const [name, key, label] of [['location', 'location_type', 'Type of Location'], ['localBody', 'ulb', 'Urban Local Body Name']]) {
      const box = dd(name); if (!box || !has(v[key])) continue;
      if (isEmpty(box) || !norm(box.innerText).includes(norm(v[key]))) { say1(label); await pickCustom(box, v[key]); await sleep(PACE.step); }
    }
    say1('latitude and longitude from the map');
    const m = await pickFromMap(c);
    if (m !== true) { tip(`Step 1: ${esc(m)}. Do the map yourself, then press Save & Next.`, 'warn'); return false; }
    await sleep(PACE.step); const next = btnByText(document, /^\s*save\s*(&|and)\s*next\s*$/i);
    if (!next || next.disabled) { tip('Step 1 is filled. Save & Next is not available: check the page.', 'warn'); return false; }
    next.click(); return true;
  }
  // the words around a box (its label may be a heading above it): the nearest ancestor whose text is short enough to be about this box alone
  const around = el => { for (let p = el.parentElement, i = 0; p && i < 5; p = p.parentElement, i++) { const t = (p.innerText || '').trim(); if (t.length > 8 && t.length < 260) return t; } return ''; };
  async function instStep2(c) {
    const v = c.values, say2 = t => tip(`Submit Installation, step 2: ${t}`, 'busy', 0, 0.3);
    const phase = await waitFor(() => [...document.querySelectorAll('.p-dropdown')].find(x => visible(x) && /solar connection|single phase|three phase/i.test(x.innerText || '')), 15000);
    if (phase && has(v.phase) && (isEmpty(phase) || /select/i.test(phase.innerText))) { say2('phase of the inverter'); await pickCustom(phase, v.phase); await sleep(PACE.step); }
    // the inverter table: one row, its manufacturer (searched, the first match), capacity, quantity, then the serial in a pop-up
    if (has(v.inverter_make)) {
      say2('inverter row');
      const rowsBefore = document.querySelectorAll('tbody tr').length;
      (btnByText(document, /^\s*add row\s*$/i) || { click() { /* none */ } }).click();
      const row = await waitFor(() => [...document.querySelectorAll('tbody tr')].find(r => visible(r) && /select manufacturer/i.test(r.innerText || '')), 6000);
      if (!row) { tip('Step 2: the inverter row did not appear. Add it yourself.', 'warn'); return false; }
      const man = row.querySelector('.p-dropdown') || row.querySelector('p-dropdown'); if (man) { await pickCustom(man, v.inverter_make); await sleep(PACE.step); }
      const boxes = [...row.querySelectorAll('input.p-inputnumber-input')].filter(i => visible(i) && !i.readOnly);
      const typeNum = async (el, t) => { el.focus(); el.select(); document.execCommand('delete'); await sleep(120); for (const ch of String(t)) { document.execCommand('insertText', false, ch); await sleep(90); } el.blur(); await sleep(350); };
      if (boxes[0] && has(v.inverter_kw)) { await typeNum(boxes[0], v.inverter_kw); await sleep(PACE.step); }
      if (boxes[1]) { await typeNum(boxes[1], v.inverter_qty || 1); await sleep(PACE.step); }
      const add = btnByText(row, /add serial number/i) || [...row.querySelectorAll('a,span,div')].find(e => visible(e) && /add serial number/i.test(e.innerText || ''));
      if (add && has(v.inverter_serial)) {
        say2('inverter serial number'); add.click();
        const dlg = await waitFor(() => [...document.querySelectorAll('.p-dialog,[role=dialog]')].find(d => visible(d) && /serial number for inverter/i.test(d.innerText || '')), 8000);
        if (dlg) {
          const want = String(v.inverter_serial).toUpperCase(), inp = dlg.querySelector('input');
          inp.focus(); await typeInto(inp, want); await sleep(PACE.step);
          // the box suggests the number it knows, in dark blue under the box: that line is clicked, and only then is it added
          const SUG = '[role=option],li.p-autocomplete-item,.p-autocomplete-panel li,.p-autocomplete-items li,.ui-autocomplete li,.dropdown-item,.suggestion,.autocomplete-item,mat-option';
          const sugg = await waitFor(() => [...document.querySelectorAll(SUG)].find(e => visible(e) && !panel.contains(e) && (e.innerText || '').toUpperCase().includes(want)), 8000);
          if (sugg) { sugg.scrollIntoView({ block: 'nearest' }); await sleep(PACE.step); realClick(sugg); }
          else { inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true })); }
          const save = await waitFor(() => { const b = btnByText(dlg, /^\s*save\s*$/i); return b && !b.disabled ? b : null; }, 6000);
          if (save) { await sleep(PACE.step); save.click(); await waitFor(() => !visible(dlg), 6000); }
          else tip('Step 2: the serial is typed but not added. Click the blue line under the box, then Save.', 'warn');
        }
      } else if (!has(v.inverter_serial)) tip('Step 2: no inverter serial in Solara. Add the inverter photo under Installation details.', 'warn');
    }
    // the PV modules: the DCR certificate is searched; installation by an authorized channel partner is No
    const dcr = [...document.querySelectorAll('input')].find(i => visible(i) && !i.readOnly && !['radio', 'checkbox', 'hidden'].includes(i.type) && /dcr certificate|certificate no/i.test(labelOf(i) + ' ' + around(i)));
    if (dcr && has(v.dcr_cert_no)) {
      say2('DCR certificate'); await typeInto(dcr, String(v.dcr_cert_no)); await sleep(PACE.step);
      dcr.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      let sb = null; for (let q = dcr.parentElement, n = 0; q && n < 5 && !sb; q = q.parentElement, n++) sb = btnByText(q, /^\s*search\s*$/i);
      if (sb) { await sleep(PACE.step); sb.click(); await sleep(PACE.settle); } else tip('Step 2: the certificate is typed; press its Search button.', 'warn');
      await sleep(PACE.settle);
    } else if (dcr) tip('Step 2: no DCR certificate number in Solara. Add it under Installation details.', 'warn');
    const ch = [...document.querySelectorAll('.p-dropdown,p-dropdown')].find(x => visible(x) && /authori[sz]ed channel partner/i.test((x.closest('div,form') || {}).innerText || '') ) ||
      [...document.querySelectorAll('input[type=radio]')].find(r => /authori[sz]ed channel partner/i.test(labelOf(r) + ' ' + around(r)) && /^\s*no\s*$/i.test(radioText(r)));
    if (ch) { say2('channel partner: No'); if (ch.matches && ch.matches('input[type=radio]')) pickRadio({ opts: [{ el: ch, text: 'No' }] }, 'No'); else await pickCustom(ch, 'No'); await sleep(PACE.step); }
    // the portal can clear a list after a later action (the certificate search): each choice is looked at again, and made again, before Next
    for (let again = 0; again < 2; again++) {
      const ph2 = [...document.querySelectorAll('.p-dropdown')].find(x => visible(x) && /solar connection|single phase|three phase/i.test(x.innerText || ''));
      if (ph2 && has(v.phase) && /solar connection|^\s*select/i.test(ph2.innerText || '')) { say2('phase of the inverter, again'); await pickCustom(ph2, v.phase); await sleep(PACE.step); } else break;
    }
    const next = btnByText(document, /^\s*save\s*(&|and)\s*next\s*$/i);
    if (!next || next.disabled) { tip('Step 2 is filled as far as I could. Check it, then press Save & Next.', 'warn'); return false; }
    next.click(); return true;
  }
  // ---------- the island's "Submit installation" mode: choose the customer, then the helper goes to My Application,
  // searches the application number in the filter, opens the row, then Action, then Submit Installation ----------
  const MYAPP = 'https://vendor.pmsuryaghar.gov.in/vendor/#/signed-in/my-application';
  async function toggleTask() {
    if (TASK && TASK.name) { TASK = null; await store.remove('task'); tip('Mode off: the helper only fills the page you open.', 'idle'); return; }
    const rec = await recalled();
    TASK = { name: 'submit_installation', cid: rec ? rec.cid : '', stage: 'go', at: Date.now() };
    await store.set({ task: TASK });
    if (!rec) { tip('Mode: Submit installation. Choose the customer.', 'busy'); await pick(); return; }
    taskGo();
  }
  function taskGo() {
    if (/#\/signed-in\/my-application/i.test(location.href)) return;   // already there: the watcher below takes over
    tip('Mode: Submit installation. Going to My Application…', 'busy', 0, 0.1);
    if (/^vendor\./.test(location.host)) location.hash = '#/signed-in/my-application'; else location.href = MYAPP;
  }
  async function searchApplication(app) {
    const filter = await waitFor(() => btnByText(document, /^\s*filter\s*$/i), 10000);
    if (!filter) return 'no Filter button on My Application';
    let box = document.getElementById('applicationNumber');
    if (!box || !visible(box)) { filter.click(); box = await waitFor(() => { const b = document.getElementById('applicationNumber'); return b && visible(b) ? b : null; }, 6000); }
    if (!box) return 'the filter did not open';
    box.focus(); await typeInto(box, app); await sleep(PACE.step);
    const go = await waitFor(() => btnByText(box.closest('form') || document, /^\s*search\s*$/i), 4000);
    if (!go) return 'no Search button in the filter';
    go.click();
    const row = await waitFor(() => { const rs = [...document.querySelectorAll('tbody tr')].filter(r => visible(r) && r.querySelectorAll('td').length > 3 && (r.innerText || '').replace(/\s+/g, '').includes(app)); return rs.length === 1 && document.querySelectorAll('tbody tr').length <= 2 ? rs[0] : null; }, 12000);
    return row ? true : `${app} was not found on My Application`;
  }
  let taskBusy = false;
  setInterval(async () => {
    if (!TASK || TASK.name !== 'submit_installation' || taskBusy || !isOwner() || !/^vendor\./.test(location.host)) return;
    if (TASK.stage !== 'go') { TASK = null; await store.remove('task'); return; }   // the run is over: the mode goes back off
    if (!TASK.cid) { const rec = await recalled(); if (rec) { TASK = { ...TASK, cid: rec.cid }; await store.set({ task: TASK }); } return; }   // the customer was chosen after the mode was turned on
    if (TASK.stage !== 'go') return;
    if (!/#\/signed-in\/my-application/i.test(location.href)) { if (/#\/signed-in\/(dashboard)?$/i.test(location.href) || /#\/signed-in\//i.test(location.href)) taskGo(); return; }
    taskBusy = true;
    try {
      const r = await ask({ type: 'lookup', cid: TASK.cid }), c = r && r.ok && r.data;
      if (!c) { tip('Mode: Submit installation. Solara could not find the chosen customer.', 'warn'); TASK = { ...TASK, stage: 'stopped' }; await store.set({ task: TASK }); return; }
      ISL.cust = { name: c.name, id: c.customer_id }; ISL.open = true; ISL.fresh = true; ISL.pend = null;
      if (!c.application_no) { tip(`Mode: Submit installation. ${esc(c.name)} has no application number in Solara yet.`, 'warn'); TASK = { ...TASK, stage: 'stopped' }; await store.set({ task: TASK }); return; }
      const slow = { ...PACE }; Object.assign(PACE, { char: 8, step: 160, settle: 450, poll: 50 });
      try {
        tip(`Mode: Submit installation. Searching ${c.application_no}…`, 'busy', 0, 0.3);
        const found = await searchApplication(c.application_no);
        if (found !== true) { tip(`Mode: Submit installation. ${esc(found)}.`, 'warn'); TASK = { ...TASK, stage: 'stopped' }; await store.set({ task: TASK }); return; }
        tip('Mode: Submit installation. Opening the row, Action, Submit Installation…', 'busy', 0, 0.7);
        const ok = await openVendorAction(c, /^\s*(submit|update) installation\s*$/i);   // an installation already submitted offers Update Installation instead
        if (!ok) { tip('Mode: Submit installation. The Action menu has neither "Submit Installation" nor "Update Installation" for this application.', 'warn'); }
        TASK = { ...TASK, stage: ok ? 'opened' : 'stopped' }; await store.set({ task: TASK });
      } finally { Object.assign(PACE, slow); }
    } catch (err) { if (!/newer copy/.test(err && err.message)) tip('Mode: ' + esc((err && err.message) || err), 'warn'); } finally { taskBusy = false; }
  }, 900);
  // The Submit Installation page: whoever opens it, it is filled. The customer is the one whose application number the page shows.
  let tile_note = '';
  const instState = app => { try { return JSON.parse(sessionStorage.getItem(INST_KEY + ':' + app) || '{}'); } catch (e) { return {}; } };
  const instSave = (app, o) => sessionStorage.setItem(INST_KEY + ':' + app, JSON.stringify(o));
  setInterval(async () => {
    if (instBusy || !isOwner() || !/^vendor\./.test(location.host)) return;
    if (!/#\/signed-in\/(submit|update)-installation/i.test(location.href)) {   // leaving the page ends the visit: the next visit is filled again
      for (const k of Object.keys(sessionStorage)) if (k.startsWith(INST_KEY + ':')) sessionStorage.removeItem(k);
      return;
    }
    const txt = document.body.innerText || '';
    const which = /pick from map/i.test(txt) ? 1 : /solar inverter details/i.test(txt) ? 2 : 0;
    const app = (textOf(document.body).match(NP) || [])[0];
    if (!which || !app) return;
    const st = instState(app); if (st.done >= which && st.step >= which) return;   // each step once per application; Retry runs it again
    if (st.done === which) return;
    instBusy = true;
    try {
      // the customer chosen in the island is the one filled; when none is chosen, the one whose application number the page shows
      const rec = await recalled();
      let r = rec ? await ask({ type: 'lookup', cid: rec.cid }) : await ask({ type: 'lookup', app_no: app });
      if ((!r || !r.ok) && rec) r = await ask({ type: 'lookup', app_no: app });
      const c = r && r.ok && r.data;
      if (!c) { instSave(app, { ...st, done: which }); ISL.open = true; ISL.fresh = true; ISL.tiles = []; ISL.steps = []; ISL.pend = null; ISL.actions = { ...(ISL.actions || {}), retry: () => { instSave(app, {}); } };
        tip(`${app} cannot be matched to a customer in Solara and no customer is chosen. Choose one in the island (change), then press Retry.`, 'warn'); return; }
      const miss = [!c.values.lat && 'latitude/longitude', !c.values.inverter_make && 'inverter photo (make)', !c.values.inverter_serial && 'inverter serial'].filter(Boolean);
      if (miss.length) tile_note = `Solara has no ${miss.join(', ')} for ${c.name}: those parts are left for you.`;
      keep(c.customer_id, c);
      ISL.cust = { name: c.name, id: c.customer_id }; ISL.open = true; ISL.fresh = true; ISL.pend = null;
      ISL.actions = { ...(ISL.actions || {}), retry: () => { instSave(app, {}); }, change: () => pick() };
      instSave(app, { ...st, done: which });   // marked first: a step never loops
      tip(`Submit Installation, step ${which}: filling for ${esc((c.name || '').split(' ')[0])} now…`, 'busy', 0, 0.05);
      const slow = { ...PACE }; Object.assign(PACE, { char: 8, step: 160, settle: 450, poll: 50 });   // this page is filled quickly: it starts at once and does not wait between boxes
      let ok = false;
      try { ok = which === 1 ? await instStep1(c) : await instStep2(c); } finally { Object.assign(PACE, slow); }
      instSave(app, { done: which, step: which + (ok ? 1 : 0) });
      if (ok) tip(which === 1 ? 'Step 1 saved. Waiting for step 2…' : 'Step 2 saved. Steps 3 to 5 (photo, checklist, final submission) are yours.', 'ok');
      else if (tile_note) tip(tile_note, 'warn');
    } catch (err) { if (!/newer copy/.test(err && err.message)) tip('Submit Installation: ' + esc((err && err.message) || err), 'warn'); } finally { instBusy = false; }
  }, 400);
  // single-page portals change screens without reloading; read the page again when they do
  let last = location.href;
  setInterval(() => { if (location.href !== last) { last = location.href; rescanSoon(800); } }, 700);
  // wizard steps, dialogs and the portal's own messages appear in place: read the page again whenever what is on it changes
  setInterval(() => { if (busy || fillBusy || pbActive) return; const s = signature(); if (s !== sig) { sig = s; rescanSoon(300); } }, 800);
})();
