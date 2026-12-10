/* Solara dashboard. Every panel is fed by the API; the browser pane shows real JPEG
   frames streamed off the Chromium session the agent is driving. */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ROLES = { viewer: 0, operator: 1, supervisor: 2 };

const STAGES = [
  ['lead', 'Lead captured', 'idle'], ['docs', 'Documents pending', 'warn'],
  ['register', 'Portal registration', 'info'], ['feasible', 'DISCOM feasibility', 'info'],
  ['install', 'Installation', 'live'], ['netmeter', 'Net metering', 'info'],
  ['claim', 'Subsidy claim filed', 'live'], ['disbursed', 'Subsidy disbursed', 'ok']
];
const stage = k => STAGES.find(s => s[0] === k) || STAGES[0];

const TITLES = {
  inst: ['Installation', 'Agreement uploaded to six documents on MSEDCL: feasibility report, loan, field photos and serials, DCR, the 5 installation steps.'],
  pipeline: ['Pipeline', 'Every live application and the stage it is sitting at.'],
  run: ['Agent Runs', 'A real browser session filing an application. It stops for OTP, CAPTCHA, corrections and approval.'],
  docs: ['Document Intake', 'Parses the actual PDFs on disk and flags anything that does not agree. Drop in your own bill to try it.'],
  today: ['Today', 'What to do now, for every customer. Do the top line first.'],
  reg: ['Registration', 'From the customer’s documents to the customer approving the agreement on PM Surya Ghar.'],
  closeout: ['Close-out', 'Installation done to six MSEDCL documents: enter it once, the customer e-signs, the co-pilot attaches the files.'],
  numbers: ['Number Pool', 'One dedicated mobile number per registration, held for 90 days.'],
  calls: ['AI Calling', 'Reminder, status and scheduling calls in Marathi, Hindi and English.'],
  audit: ['Audit Trail', 'Who did what, and when. Append-only, written by the server.'],
  reports: ['Reports', 'How each milestone stands, the owner’s time, backups and people, and the exports.'],
  import: ['Import from portal', 'Customers already on PM Surya Ghar: bring in the portal’s own list once, then carry on with them in Solara.']
};

const S = {
  view: 'today', me: null, today: null, board: null, inst: [], instCid: null, instData: null, customers: [], numbers: [], calls: [], audit: [], llm: {},
  runs: [], activeRun: null, callSel: 0, showEn: true, docCid: 'SS-2045', extract: null,
  reports: null, steps: [], events: [], shots: [], hold: null, runStatus: 'idle', speed: 1,
  headless: true, es: null, lastFrame: null, t0: null,
  runCid: 'SS-2045', runWf: null, runKw: null, workflows: [], followups: [],
  co: [], coCid: 'SS-2042', coData: null, reg: [], regCid: null, regData: null
};

const can = lvl => S.me && ROLES[S.me.role] >= ROLES[lvl];

/* ------------------------------ transport ------------------------------ */
async function api(path, opts = {}) {
  const r = await fetch('/api' + path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  if (r.status === 401) { S.me = null; showGate('Your session expired. Sign in again.'); throw new Error('unauthorised'); }
  const txt = await r.text();
  let data; try { data = txt ? JSON.parse(txt) : null; } catch { data = txt; }
  if (!r.ok) { const err = new Error((data && data.detail) || r.statusText); err.status = r.status; err.data = data; throw err; }
  // a customer's details saved: the Chrome helper fills the open portal page again with what is now on file
  const saved = (opts.method === 'PUT' || opts.method === 'POST') && path.match(/^\/(registration|closeout|filing)\/([A-Z]{2}-\d{3,6})\b/);
  if (saved) window.postMessage({ solara: 'saved', cid: saved[2] }, location.origin);
  return data;
}

let toastT;
function toast(msg, bad) {
  $('#toastmsg').textContent = msg;
  $('#toast').hidden = false;
  $('#toast').classList.toggle('bad', !!bad);
  clearTimeout(toastT); toastT = setTimeout(() => { $('#toast').hidden = true; }, 4200);
}
/* A slim bar at the top while Gemini (or the rules) read a document, so nobody wonders if it hung. */
const busyBar = (() => {
  let el, t0, tick, depth = 0;
  const make = () => { el = document.createElement('div'); el.id = 'busyBar'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
    el.innerHTML = '<div class="bsweep"></div><div class="bpill"><span class="bspin"></span><span class="btext"></span><span class="bsec"></span></div>'; document.body.appendChild(el); };
  return {
    on(text) { depth += 1; if (!el) make(); el.querySelector('.btext').textContent = text; t0 = Date.now(); el.classList.add('show');
      clearInterval(tick); el.querySelector('.bsec').textContent = '0s';
      tick = setInterval(() => { el.querySelector('.bsec').textContent = Math.round((Date.now() - t0) / 1000) + 's'; }, 500); },
    off() { depth = Math.max(0, depth - 1); if (depth) return; clearInterval(tick); if (el) el.classList.remove('show'); }
  };
})();
const readerName = () => { const l = S.regData && S.regData.llm; return l && l.enabled ? (l.provider === 'gemini' ? 'Gemini' : 'the AI model') : 'Solara'; };

function modal(title, sub, body, foot) {
  $('#mtitle').textContent = title; $('#msub').textContent = sub;
  $('#mbody').innerHTML = body; $('#mfoot').innerHTML = foot;
  $('#scrim').hidden = false;
}
const closeModal = () => { $('#scrim').hidden = true; };

/* ------------------------------ sign in ------------------------------ */
function showGate(err) {
  $('#gate').hidden = false; $('#shell').hidden = true;
  $('#gateErr').hidden = !err; $('#gateErr').textContent = err || '';
  if (S.es) { S.es.close(); S.es = null; }
}
async function login(username, password) {
  try {
    S.me = await api('/login', { method: 'POST', body: { username, password } });
    $('#gate').hidden = true; $('#shell').hidden = false;
    await boot();
  } catch (e) { showGate(e.message); }
}

/* ------------------------------ boot ------------------------------ */
async function boot() {
  const startHash = location.hash;
  S.routeReady = false; lastRoute = '';
  S.view = 'today';  // every sign-in starts the day on what to do now; a click while the data loads still wins
  if (!$('#runview')) { // before any request: a click while the data loads must find its containers
    $('#work').innerHTML = `<div id="runview" hidden></div><div id="otherview"></div>`;
    $('#runview').innerHTML = runView();
  }
  const b = await api('/bootstrap');
  S.me = b.user; S.customers = b.customers; S.numbers = b.numbers; S.calls = b.calls;
  S.audit = b.audit; S.llm = b.llm; S.runs = b.runs; S.activeRun = b.active_run;
  S.workflows = b.workflows || [];
  S.followups = await api('/followups').catch(() => []);
  loadQuotes();
  S.co = await api('/closeout').catch(() => []);
  S.reg = await api('/registration').catch(() => []);
  S.inst = await api('/filing').catch(() => []);
  [S.today, S.board] = await Promise.all([api('/today').catch(() => null), api('/board').catch(() => null)]);
  $('#whoName').textContent = S.me.name;
  $('#acctInit').textContent = (S.me.name || '?').trim()[0].toUpperCase();
  $('#acctName').textContent = (S.me.name || '').trim().split(' ')[0];
  $('#whoRole').textContent = S.me.role;
  if (S.single) { $('#whoChip').hidden = true; $('#signout').hidden = true; }   // one owner on their own computer: nobody to sign in or out
  $('#llmChip').innerHTML = S.llm.enabled
    ? `<span class="dot on"></span>Model <b>${esc(S.llm.provider)}</b>`
    : `<span class="dot"></span>Model <b>off</b>`;
  $('#llmChip').title = S.llm.enabled
    ? `Extraction also runs through ${S.llm.provider}/${S.llm.model}`
    : 'No API key configured; extraction uses the deterministic parser only';
  counters();
  if (!$('#runview')) {
    $('#work').innerHTML = `<div id="runview" hidden></div><div id="otherview"></div>`;
    $('#runview').innerHTML = runView();
  }
  if (S.activeRun) { attachRun(S.activeRun); S.view = 'run'; }
  render();
  loadToday();
  openRoute(startHash);   // a reload or a shared link opens the screen and customer it points to
  S.routeReady = true;
}

function counters() {
  $('#tagPipe').textContent = S.customers.length;
  $('#tagNum').textContent = S.numbers.length;
  $('#tagCalls').textContent = S.calls.length;
  const flagged = S.customers.reduce((a, c) => a + (c.flagged || 0), 0);
  $('#tagDocs').textContent = flagged;
  $('#tagDocs').className = 'tag' + (flagged ? ' hot' : '');
  $('#tagAudit').textContent = S.audit.length;
  const imp = $('.navitem[data-view="import"]'); if (imp) imp.hidden = !can('supervisor');
  $('#tagCo').textContent = S.co.filter(x => !x.uploaded).length;
  $('#tagReg').textContent = S.reg.filter(x => !x.past && x.done < x.total).length;
  $('#tagInst').textContent = (S.inst || []).filter(x => x.done < x.total).length;
  if (S.today && $('#tagToday')) $('#tagToday').textContent = S.today.calls.length + S.today.todo.length + S.today.portal.length;
  const live = ['running', 'held', 'paused', 'starting'].includes(S.runStatus);
  $('#tagRun').textContent = live ? (S.runStatus === 'held' ? 'held' : 'live') : S.runStatus;
  $('#tagRun').className = 'tag' + (live ? ' live' : S.runStatus === 'failed' || S.runStatus === 'stopped' ? ' hot' : '');
}

/* ------------------------------ render ------------------------------ */
const VIEWS = {};
// what the owner has typed but not saved survives any redraw of the same customer's screen
const drafts = new Map();
const curCid = () => ({ inst: S.instCid, reg: S.regCid, closeout: S.coCid })[S.view];
const draftKey = el => { for (const a of ['i', 'r', 'f']) if (el.dataset && el.dataset[a]) return `${S.view}:${curCid()}:${a}:${el.dataset[a]}`; return null; };
const keepDraft = e => { const k = draftKey(e.target); if (k) drafts.set(k, e.target.value); };
document.addEventListener('input', keepDraft);
document.addEventListener('change', keepDraft);
document.addEventListener('change', async e => {
  const who = e.target.dataset && e.target.dataset.urole;
  if (!who) return;
  try { S.users = await api('/users', { method: 'POST', body: { username: who, role: e.target.value } }); toast(`${who} is now ${e.target.value}`); }
  catch (err) { toast(err.message, true); render(); }
});
const clearDrafts = () => { const pre = `${S.view}:${curCid()}:`; [...drafts.keys()].filter(k => k.startsWith(pre)).forEach(k => drafts.set(k, undefined)); };
function render() {
  if (!S.me || !$('#otherview')) return;
  $('#crumb').textContent = TITLES[S.view][0];
  $('#crumbsub').textContent = TITLES[S.view][1];
  $$('.navitem').forEach(b => b.setAttribute('aria-current', String(b.dataset.view === S.view)));
  const rv = $('#runview'), ov = $('#otherview');
  rv.hidden = S.view !== 'run'; ov.hidden = S.view === 'run';
  if (S.view === 'run') { runHead(); paintSteps(); paintShots(); paintRunState(); }
  else {
    const ae = document.activeElement, caret = ae && ae.matches && ae.matches('[data-lsearch]') ? ae.selectionStart : null;
    ov.innerHTML = VIEWS[S.view]();
    listFilter();
    if (caret !== null) { const i = $('[data-lsearch]'); if (i) { i.focus(); i.setSelectionRange(caret, caret); } }
    regStick();
    $$('#otherview [data-i],#otherview [data-r],#otherview [data-f]').forEach(el => { const v = drafts.get(draftKey(el)); if (v !== undefined) el.value = v; });
    if (S.view === 'calls') playTranscript(false);
    // what each Details box showed when drawn (the saved values): a box that differs from this is unsaved
    $$('[data-r]').forEach(i => { i.dataset.shown = i.value; });
    if ($('#regSave')) regSyncButtons();   // Save waits for the compulsory boxes from the moment the screen is drawn
  }
  counters();
  syncRoute();
}

/* The address follows the screen and the customer (#reg/SS-2051): refresh, Back and a shared link land on the same place. */
const VIEW_LOAD = { reg: c => loadReg(c), inst: c => loadInst(c), closeout: c => loadCo(c), reports: () => loadReports(),
  today: () => loadToday(), pipeline: () => loadToday(), docs: () => S.extract || loadExtract(S.docCid) };
let lastRoute = '', routing = false;
function syncRoute() {
  if (routing || !S.routeReady) return;
  const cid = ['reg', 'inst', 'closeout'].includes(S.view) ? curCid() : '';
  const h = '#' + S.view + (cid ? '/' + cid : '');
  if (location.hash === h) { lastRoute = h; return; }
  // the first customer filling in on a screen just opened replaces the entry; a new screen or customer is a step Back undoes
  const fill = lastRoute === '#' + S.view;
  history[!lastRoute || fill ? 'replaceState' : 'pushState'](null, '', h);
  lastRoute = h;
}
function openRoute(hash) {
  const [v, cid] = decodeURIComponent((hash || '').replace(/^#/, '')).split('/');
  const nav = v && $(`.navitem[data-view="${v}"]`);
  if (!nav || nav.hidden || !TITLES[v] || v === 'run') return;
  routing = true; S.view = v; render(); routing = false;
  const ld = VIEW_LOAD[v]; if (ld) ld(cid || undefined);
}
window.addEventListener('popstate', () => { if (S.me) { lastRoute = location.hash; openRoute(location.hash); } });

/* Search above each customer list: filters as you type, "/" jumps to it. */
const LSEARCH = () => `<div class="lsearch"><input type="search" data-lsearch placeholder="Search name or ID" value="${esc(S.lq || '')}" aria-label="Search customers" autocomplete="off"><kbd aria-hidden="true">/</kbd>
  <p class="lnone" hidden>No customer matches that.</p></div>`;
function listFilter() {
  const q = (S.lq || '').trim().toLowerCase(), rows = $$('#otherview .colist > button');
  let shown = 0;
  rows.forEach(b => { const hit = !q || b.textContent.toLowerCase().includes(q); b.hidden = !hit; shown += hit; });
  const none = $('#otherview .lnone'); if (none) none.hidden = !q || shown > 0;
}
document.addEventListener('input', e => { if (e.target.matches && e.target.matches('[data-lsearch]')) { S.lq = e.target.value; listFilter(); } });
document.addEventListener('keydown', e => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || (e.target.closest && e.target.closest('input,textarea,select,[contenteditable]'))) return;
  const i = $('[data-lsearch]'); if (i) { e.preventDefault(); i.focus(); i.select(); }
});

/* Registration: once the next-step block scrolls away, a slim bar keeps its button in reach. */
let stickObs;
function regStick() {
  if (stickObs) { stickObs.disconnect(); stickObs = null; }
  const bar = $('#rgStick'), nx = $('.rgnext');
  if (!bar || !nx || !('IntersectionObserver' in window)) return;
  stickObs = new IntersectionObserver(([en]) => { bar.hidden = en.isIntersecting || en.boundingClientRect.top > 0; }, { root: $('#work') });
  stickObs.observe(nx);
}

/* A grey outline of the screen while a customer loads, so nothing flashes or jumps. */
const SKEL = () => `<div class="card skel" aria-busy="true" aria-label="Loading"><div class="sk w30 tall"></div><div class="sk w50"></div>
  <div class="sk-row"><div class="sk"></div><div class="sk"></div><div class="sk"></div><div class="sk"></div></div>
  <div class="sk block"></div><div class="sk w70"></div><div class="sk w60"></div><div class="sk w40"></div></div>`;
// switching customer: the list marks the new one at once and the open page dims (and takes no clicks) until the new one arrives
function paneLoading(btn) {
  if (btn.getAttribute('aria-current') === 'true') return;
  $$('#otherview .colist > button[aria-current="true"]').forEach(b => b.setAttribute('aria-current', 'false'));
  btn.setAttribute('aria-current', 'true');
  const p = $('#otherview .cowrap > :last-child'); if (p) { p.classList.add('is-loading'); p.setAttribute('aria-busy', 'true'); }
}
const EMPTY = (title, text, btn) => `<div class="empty"><b>${title}</b><span>${text}</span>${btn || ''}</div>`;

/* ------------------------------ pipeline ------------------------------ */
VIEWS.pipeline = () => {
  const c = S.customers;
  const filed = c.filter(x => x.application_no).length;
  const value = c.reduce((a, x) => a + (x.subsidy || 0), 0);
  const counts = STAGES.map(s => [s[1], c.filter(x => x.stage === s[0]).length]);
  const mx = Math.max(1, ...counts.map(x => x[1]));
  const done = S.runs.filter(r => r.status === 'done').length;
  return `<div class="grid" style="gap:14px">${boardCard()}
  <div class="kpis">
    <div class="kpi"><div class="k">Applications live</div><div class="v num">${c.length}</div>
      <div class="d">${filed} filed &middot; ${c.filter(x => x.discom_ref).length} with the DISCOM</div></div>
    <div class="kpi"><div class="k">Agent runs completed</div><div class="v num">${done}</div>
      <div class="d">${S.runs.length} started in this environment</div></div>
    <div class="kpi"><div class="k">Needs attention</div><div class="v num">${S.followups.length}</div>
      <div class="d">${S.followups.filter(f => f.sev === 'bad').length} urgent</div></div>
    <div class="kpi"><div class="k">Subsidy in flight</div><div class="v">&#8377;${(value / 1000).toFixed(0)}<span>k</span></div>
      <div class="d">across ${c.filter(x => x.subsidy > 0).length} households</div></div>
  </div>

  <div class="two">
    <div class="card"><div class="ch"><h3>Stage distribution</h3></div>
      <div class="cb" style="display:grid;gap:2px">${counts.map(([n, v]) =>
    `<div class="stagebar"><div class="nm">${n}</div><div class="tk"><i style="width:${v / mx * 100}%"></i></div><div class="ct">${v}</div></div>`).join('')}</div></div>
    <div class="card"><div class="ch"><h3>Needs attention</h3><span class="spacer"></span>
      <span class="hint">derived from live data, worst first</span></div>
      <div class="cb fus">${S.followups.length ? S.followups.map(f => `
        <div class="fu ${f.sev}"><span class="pill ${f.sev === 'bad' ? 'bad' : f.sev === 'warn' ? 'warn' : 'info'} mono">${esc(f.cid)}</span>
          <div style="min-width:0"><div>${esc(f.title)}</div><div class="sub">${esc(f.action)}</div></div></div>`).join('')
    : '<div class="hint">Nothing needs a person right now.</div>'}</div></div>
  </div>

  <div class="card raise"><div class="ch"><h3>Application pipeline</h3><span class="spacer"></span>
    <button class="btn sm" id="xlsx">Download Excel</button></div>
    <div class="tscroll"><table>
      <thead><tr><th>Ref</th><th>Customer</th><th>Consumer no.</th><th>Capacity</th><th>Stage</th>
        <th>Docs</th><th>Assigned number</th><th>Updated</th><th></th></tr></thead>
      <tbody>${c.map(x => { const s = stage(x.stage); return `<tr${x.blocked_note ? ' data-sev="warn"' : ''}>
        <td class="mono" style="color:var(--fg-dim);white-space:nowrap">${x.id}</td>
        <td><div class="who2">${esc(x.name)}</div><div class="sub">${esc(x.place)} &middot; ${esc(x.category)}</div></td>
        <td class="mono">${x.consumer_no || '<span class="sub">no connection</span>'}</td><td class="mono">${x.kw}&nbsp;kW</td>
        <td><span class="pill ${s[2]}">${s[1]}</span>${x.blocked_note ? `<div class="sub" style="color:${x.discom_ref ? 'var(--info)' : 'var(--warn)'};margin-top:3px">${x.discom_ref ? '&#9432;' : '&#9888;'} ${esc(x.blocked_note)}</div>` : ''}</td>
        <td class="mono">${x.docs}${x.flagged ? ` <span class="pill warn">${x.flagged} flagged</span>` : ''}</td>
        <td class="mono" style="font-size:11px;white-space:nowrap">${esc(x.number || '—')}</td>
        <td class="sub">${esc(x.last_activity)}</td>
        <td>${x.application_no
      ? `<span class="mono sub">${esc(x.application_no)}</span>`
      : x.workflow
        ? `<button class="btn sm pri" data-run="${x.id}" ${can('operator') ? '' : 'disabled title="Operator role required"'}>Run agent</button>
           <div class="sub" style="margin-top:3px">${esc(wfLabel(x.workflow))}</div>`
        : `<span class="sub">handled by staff</span>`}</td>
      </tr>`; }).join('')}</tbody></table></div></div></div>`;
};

/* ------------------------------ run view ------------------------------ */
function runView() {
  return `<div class="runwrap">
  <div class="card pane-steps"><div class="ch"><h3 id="planTitle">Run plan</h3><span class="spacer"></span>
    <span class="pill idle mono" id="runclock">00:00</span></div>
    <div class="cb" style="padding:10px 11px;border-bottom:1px solid var(--line-soft)">
      <div class="lab">Application</div>
      <select id="runcid" style="width:100%;margin-top:5px"></select>
      <div class="lab" style="margin-top:10px">Workflow</div>
      <select id="runwf" style="width:100%;margin-top:5px"></select>
      <div class="row" style="margin-top:7px;gap:8px">
        <label class="lab" for="runkw" style="margin:0">Load</label>
        <input type="text" id="runkw" inputmode="decimal" style="width:70px;text-align:right">
        <span class="sub">kW &middot; plant size, or the load being requested</span></div>
      <div class="hint" id="runmeta" style="margin-top:7px"></div>
    </div>
    <div class="steps" id="steps"></div>
    <div class="cb" style="border-top:1px solid var(--line-soft)">
      <div class="row"><div class="lab">Evidence</div><span class="spacer"></span>
        <button class="btn sm" id="runpdf" disabled>PDF report</button></div>
      <div class="shots" id="shots" style="margin-top:8px"></div>
    </div></div>

  <div class="card flat">
    <div class="ch">
      <h3 id="runstate">Idle</h3><span class="spacer"></span>
      <div class="seg" role="group" aria-label="Speed">
        <button data-speed="1" aria-pressed="true">1&times;</button>
        <button data-speed="2" aria-pressed="false">2&times;</button>
        <button data-speed="4" aria-pressed="false">4&times;</button></div>
      <label class="chip" style="gap:6px"><input type="checkbox" id="headful" style="margin:0">
        Show real window</label>
      <button class="btn sm" id="bpause" disabled>Pause</button>
      <button class="btn sm danger" id="bstop" disabled>Abandon</button>
      <button class="btn sm pri" id="bstart">Start run</button>
    </div>
    <div class="browser" id="browser">
      <div class="bbar"><div class="lights"><i></i><i></i><i></i></div>
        <div class="url"><span class="dot"></span><span id="urlbar">no session open</span></div>
        <span class="livetag" id="livetag">sandbox</span></div>
      <div class="stage" id="stage">
        <img id="frame" alt="Live view of the browser the agent is driving" hidden>
        <div class="idle" id="stageIdle">
          <div class="idlebox">
            <div class="lab">Browser idle</div>
            <div class="t">Press &ldquo;Start run&rdquo; and a real Chromium session takes it from here</div>
            <div class="hint">It opens the sandbox portal for the chosen workflow, fills every
              field from this customer's parsed documents, attaches their files and submits. The
              frames below are screenshots of that actual browser, streamed live. It stops wherever
              a person is required:</div>
            <ol>
              <li><b>OTP</b> — the portal texts a code to the number dedicated to this registration;
                a person reads it out of the inbox.</li>
              <li><b>CAPTCHA</b> — the agent screenshots the challenge and asks. It never tries to
                break it.</li>
              <li><b>Correction</b> — it compares the name it is about to file against the
                connection record and stops if they differ.</li>
              <li><b>Approval</b> — only a supervisor can file, and the server enforces that.</li>
            </ol>
          </div></div>
      </div></div>
    <div class="cb"><div class="hint" id="runfoot">Automation runs against the local sandbox portal
      at <span class="mono">/portal</span>. Delivery points the same step list at the live portal;
      the holds, evidence capture and audit writes do not change.</div></div>
  </div>

  <div class="card"><div class="ch"><h3>Live log</h3><span class="spacer"></span>
    <button class="btn sm" id="logcopy">Copy</button></div>
    <div class="log" id="log"></div>
    <div class="cb" style="border-top:1px solid var(--line-soft)" id="holdSlot"></div>
  </div></div>`;
}

const wfLabel = id => (S.workflows.find(w => w.id === id) || {}).label || id;

function runHead() {
  const sel = $('#runcid');
  sel.innerHTML = S.customers.map(c =>
    `<option value="${c.id}" ${c.id === S.runCid ? 'selected' : ''}>${c.id} · ${esc(c.name)} · ${c.kw} kW${c.application_no ? ' (filed)' : ''}</option>`).join('');
  const c = S.customers.find(x => x.id === S.runCid) || S.customers[0];
  S.runCid = c.id;
  if (S.runWf === null) S.runWf = c.workflow || '';
  if (S.runKw === null) S.runKw = c.kw;
  $('#runwf').innerHTML = (S.runWf ? '' : '<option value="">No workflow applies</option>') +
    S.workflows.map(w => `<option value="${w.id}" ${w.id === S.runWf ? 'selected' : ''}>${esc(w.label)}</option>`).join('');
  $('#runkw').value = S.runKw;
  $('#runmeta').innerHTML = `<span class="mono">${c.consumer_no || 'no connection yet'}</span> · ${esc(c.place)} ·
    ${esc(c.category)} · number <span class="mono">${esc(c.number || 'unassigned')}</span>
    ${c.blocked_note ? `<div style="margin-top:5px;color:var(--warn)">${esc(c.blocked_note)}</div>` : ''}`;
  $('#bstart').disabled = !can('operator') || !S.runWf || ['running', 'held', 'paused', 'starting'].includes(S.runStatus);
  $('#headful').disabled = !can('operator');
}
function pickRunCustomer(cid) {
  const c = S.customers.find(x => x.id === cid);
  S.runCid = cid; S.runWf = (c && c.workflow) || ''; S.runKw = c ? c.kw : null;
  runHead();
}

const BULLET = { done: '&#10003;', fail: '!', hold: '&#9208;', active: '&#9679;', skipped: '–' };
function paintSteps() {
  const el = $('#steps'); if (!el) return;
  if (!S.steps.length) { el.innerHTML = '<div class="hint" style="padding:12px 9px">The step plan for the chosen workflow appears here when a run starts.</div>'; return; }
  el.innerHTML = S.steps.map((s, i) => `<div class="step" data-s="${s.status}">
    <div class="bul">${BULLET[s.status] || i + 1}</div><div class="st">${esc(s.label)}</div>
    <div class="tm">${s.ms ? (s.ms / 1000).toFixed(1) + 's' : ''}</div>
    ${s.note ? `<div class="note">${esc(s.note)}</div>` : ''}</div>`).join('');
}
function paintShots() {
  const el = $('#shots'); if (!el) return;
  el.innerHTML = S.shots.length ? S.shots.map((s, i) =>
    `<button class="shot ${s.kind === 'fail' ? 'fail' : ''}" data-shot="${i}">
      <img src="${s.url}" alt="${esc(s.label)}" loading="lazy">
      <div class="cap2"><b>${esc(s.label)}</b><span>${esc(s.ts)}</span></div></button>`).join('')
    : '<div class="hint">Screenshots land here, one per checkpoint and one per failure.</div>';
}
function logLine(ev) {
  const log = $('#log'); if (!log) return;
  const d = document.createElement('div');
  d.className = 'le ' + (ev.level || 'info');
  d.innerHTML = `<t>${esc(ev.ts)}</t><span>${esc(ev.message)}</span>`;
  log.appendChild(d); log.scrollTop = log.scrollHeight;
}
function paintRunState() {
  const live = ['running', 'held', 'paused', 'starting'].includes(S.runStatus);
  const label = { starting: 'Starting', running: 'Running', held: 'Held for a person',
    paused: 'Paused', done: 'Completed', failed: 'Failed', stopped: 'Stopped', idle: 'Idle' };
  $('#runstate').textContent = label[S.runStatus] || S.runStatus;
  $('#browser').classList.toggle('live', live);
  $('#stage').classList.toggle('held', S.runStatus === 'held');
  $('#bpause').disabled = !live || !can('operator');
  $('#bpause').textContent = S.runStatus === 'paused' ? 'Resume' : 'Pause';
  $('#bstop').disabled = !live || !can('operator');
  $('#bstart').disabled = !can('operator') || live || !S.runWf;
  $('#bstart').textContent = S.runStatus === 'done' ? 'Run again' : 'Start run';
  $('#runpdf').disabled = !S.activeRun;
  $('#livetag').textContent = live ? 'live' : 'sandbox';
  counters();
}

function attachRun(rid) {
  S.activeRun = rid;
  if (S.es) S.es.close();
  S.steps = []; S.events = []; S.shots = []; S.hold = null;
  $('#log').innerHTML = ''; $('#holdSlot').innerHTML = '';
  S.es = new EventSource(`/api/runs/${rid}/stream`);
  S.es.onmessage = e => handle(JSON.parse(e.data));
  S.es.onerror = () => { /* EventSource retries on its own */ };
  S.t0 = Date.now(); tick();
}

function handle(ev) {
  switch (ev.type) {
    case 'state':
      S.runStatus = ev.status; paintRunState(); break;
    case 'plan': S.steps = ev.steps; $('#planTitle').textContent = ev.label || 'Run plan'; paintSteps(); break;
    case 'step': {
      const s = S.steps.find(x => x.key === ev.key);
      if (s) Object.assign(s, ev); else S.steps.push({ ...ev });
      paintSteps(); break;
    }
    case 'event': S.events.push(ev); logLine(ev); break;
    case 'shot': S.shots.push(ev); paintShots(); break;
    case 'frame':
      S.lastFrame = ev;
      $('#frame').src = 'data:image/jpeg;base64,' + ev.data;
      $('#frame').hidden = false; $('#stageIdle').hidden = true;
      $('#urlbar').textContent = ev.url || '';
      break;
    case 'hold': S.hold = ev; openHold(ev); break;
    case 'hold_resolved': S.hold = null; closeModal(); $('#holdSlot').innerHTML = ''; break;
    case 'done':
      S.runStatus = 'done'; paintRunState();
      toast(`${ev.workflow || 'Run'}: filed ${ev.application_no} in ${ev.seconds}s`);
      refreshAfterRun(); break;
    case 'failed':
      S.runStatus = ev.status || 'failed'; paintRunState();
      toast((S.runStatus === 'stopped' ? 'Run stopped, ' : 'Run failed: ') + ev.reason +
        '. Nothing was submitted.', S.runStatus !== 'stopped');
      refreshAfterRun(); break;
  }
}
async function refreshAfterRun() {
  const b = await api('/bootstrap');
  S.customers = b.customers; S.numbers = b.numbers; S.audit = b.audit; S.runs = b.runs;
  S.followups = await api('/followups').catch(() => S.followups);
  // the customer's next step may have changed (a filed load enhancement leads to rooftop)
  if (S.view === 'run') { pickRunCustomer(S.runCid); paintRunState(); } else render();
  counters();
}
function tick() {
  if (!['running', 'held', 'paused', 'starting'].includes(S.runStatus)) { setTimeout(tick, 600); return; }
  const s = Math.floor((Date.now() - S.t0) / 1000);
  const el = $('#runclock');
  if (el) el.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  setTimeout(tick, 500);
}

/* ------------------------------ human checkpoints ------------------------------ */
function openHold(h) {
  const c = h.context || {};
  const banner = (cls, txt) => `<div class="warnbox ${cls}" style="margin-bottom:13px"><span>&#9208;</span><div>${txt}</div></div>`;
  const gate = min => can(min) ? '' : ` disabled title="${min} role required"`;

  if (h.kind === 'otp') {
    modal('OTP checkpoint', 'The portal is waiting for a one-time password. The run is held.',
      (c.error ? banner('bad', `<b>The portal rejected the last code.</b> ${esc(c.error)}`)
        : c.notice ? banner('', `<b>${esc(c.notice)}</b> It is at the top of the messages below.`)
        : banner('', `Held at step ${esc(c.step)}. Nothing is submitted while this is open.`)) +
      `<div class="inbox"><div class="ih"><span class="dot on"></span><b class="mono">${esc(c.msisdn)}</b>
        <span class="spacer"></span><span>dedicated number for this registration</span></div>
        ${(c.inbox || []).map(m => `<div class="sms"><div class="sf">${esc(m.sender)} &middot; ${esc((m.ts || '').slice(11))}</div>
          <div class="sx">${esc(m.body)}</div></div>`).join('') || '<div class="sms"><div class="sx">No messages yet.</div></div>'}
      </div>
      <div class="otpin">${[0, 1, 2, 3, 4, 5].map(i => `<input id="o${i}" inputmode="numeric" maxlength="1" aria-label="digit ${i + 1}">`).join('')}</div>
      <div class="hint" style="text-align:center">${esc(c.hint)}</div>`,
      `<button class="btn" data-act="escalate">Escalate</button>
       <button class="btn" data-act="resend"${c.resends_left === 0 ? ' disabled title="The portal allows 3 resends"' : gate('operator')}>Resend OTP</button>
       <span class="spacer"></span>
       <button class="btn go" id="otpgo"${gate('operator')}>Verify and resume</button>`);
    $$('.otpin input').forEach((inp, i) => inp.addEventListener('input', () => {
      inp.value = inp.value.replace(/\D/g, '');
      if (inp.value && i < 5) $('#o' + (i + 1)).focus();
    }));
    setTimeout(() => $('#o0') && $('#o0').focus(), 60);
    $('#otpgo').onclick = () => send(h, 'ok', { code: $$('.otpin input').map(x => x.value).join('') });
  }

  if (h.kind === 'captcha') {
    modal('CAPTCHA checkpoint', 'A security challenge appeared. The agent screenshots it and asks.',
      (c.error ? banner('bad', `<b>The portal refused the last code.</b> ${esc(c.error)}`)
        : banner('', `Held at step ${esc(c.step)}.`)) +
      `<div class="capbox"><img src="${c.image}" alt="CAPTCHA challenge from the portal">
        <input type="text" id="capin" placeholder="Type the code" style="width:180px;text-align:center;font-family:var(--font-mono);letter-spacing:.16em;text-transform:uppercase"></div>
      <div class="hint" style="text-align:center">${esc(c.hint)}</div>`,
      `<button class="btn" data-act="escalate">Escalate</button><span class="spacer"></span>
       <button class="btn go" id="capgo"${gate('operator')}>Submit and resume</button>`);
    setTimeout(() => $('#capin') && $('#capin').focus(), 60);
    $('#capin').onkeydown = e => { if (e.key === 'Enter') $('#capgo').click(); };
    $('#capgo').onclick = () => send(h, 'ok', { code: $('#capin').value.trim().toUpperCase() });
  }

  if (h.kind === 'fix') {
    modal(c.portal_error ? 'The portal rejected it' : 'Field correction needed',
      c.portal_error ? 'Captured with a screenshot. The run is held, not abandoned.'
        : 'The agent caught this before spending a submission.',
      banner(c.portal_error ? 'bad' : '',
        c.portal_error ? `<b>${esc(c.code)}</b> — ${esc(c.portal_error)}`
          : `Filing <b>${esc(c.filed)}</b> against a connection registered as <b>${esc(c.on_record)}</b>.`) +
      `<dl class="kv" style="margin-bottom:13px">
        <dt>Name on the bill / connection</dt><dd class="mono">${esc(c.on_record || c.bill_name)}</dd>
        <dt>Name on the identity document</dt><dd class="mono">${esc(c.aadhaar_name)}</dd>
        <dt>Currently filled in the form</dt><dd class="mono">${esc(c.filed)}</dd></dl>
      <div class="choice">${(c.options || []).map(o =>
        `<button data-choice="${o.id}" class="${o.recommended ? 'rec' : ''}"${can('operator') ? '' : ' disabled'}>
          <b>${esc(o.label)}${o.recommended ? ' — recommended' : ''}</b>
          ${o.detail ? `<span>${esc(o.detail)}</span>` : ''}</button>`).join('')}</div>
      <div class="hint">${esc(c.hint)}</div>`,
      `<button class="btn danger" data-act="escalate">Escalate to staff</button>`);
    $$('[data-choice]').forEach(b => b.onclick = () => send(h, b.dataset.choice, {}));
  }

  if (h.kind === 'approve') {
    const rows = c.summary || {};
    const sup = can('supervisor');
    modal('Approval required', `${c.workflow || 'Filing'} — no application is filed without a person approving it.`,
      `<dl class="kv" style="margin-bottom:13px">${Object.entries(rows).map(([k, v]) =>
        `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
      <div class="warnbox ${sup ? '' : 'bad'}"><span>&#9432;</span><div>
        ${sup
          ? 'Approving records your username, the exact field values and a screenshot in the audit trail.'
          : `You are signed in as <b>${esc(S.me.role)}</b>. Press the button anyway: the server will refuse it and write the refused attempt to the audit trail. Sign in as <b>r.deshmukh</b> to approve.`}
      </div></div>`,
      `<button class="btn danger" data-act="reject">Reject</button><span class="spacer"></span>
       <button class="btn pri" id="appgo">${sup ? 'Approve and submit' : 'Try to approve as ' + esc(S.me.role)}</button>`);
    $('#appgo').onclick = () => send(h, 'approve', {});
  }

  $('#holdSlot').innerHTML = `<div class="row"><span class="pill warn">held</span>
    <span class="hint" style="flex:1">${esc(h.label)}</span>
    <button class="btn sm" id="reopen">Reopen</button></div>`;
  $('#reopen').onclick = () => openHold(h);
}

async function send(h, resolution, payload) {
  try {
    await api(`/runs/${S.activeRun}/holds/${h.id}`, { method: 'POST', body: { resolution, payload } });
    closeModal();
  } catch (e) { toast(e.message, true); }
}

/* ------------------------------ documents ------------------------------ */
VIEWS.docs = () => {
  const c = S.customers.find(x => x.id === S.docCid) || S.customers[0];
  const ex = S.extract;
  const fields = (ex && ex.customer_id === c.id) ? ex.fields : null;
  return `<div class="docwrap">
  <div class="card raise"><div class="ch"><h3>Documents on file</h3><span class="spacer"></span>
    <select id="docCid">${S.customers.map(x => `<option value="${x.id}" ${x.id === c.id ? 'selected' : ''}>${x.id} · ${esc(x.name)}</option>`).join('')}</select></div>
    <div class="cb">
      <div id="docList">${((ex && ex.documents) || []).map(d => `<div class="docrow">
        <span class="pill idle">${esc(d.kind)}</span>
        <span class="nm"><a href="/files/docs/${c.id}/${encodeURIComponent(d.filename)}" target="_blank" style="color:var(--teal)">${esc(d.filename)}</a>
        <div class="sub">${Math.round(d.bytes / 1024)} KB · on disk</div></span></div>`).join('')
      || '<div class="hint">Loading…</div>'}</div>
      <div class="drop" id="drop" style="margin-top:11px">
        Drop a PDF bill here to parse your own document, or
        <label style="color:var(--teal);cursor:pointer">choose a file<input type="file" id="file" accept=".pdf" hidden></label>
      </div>
      <div class="row" style="margin-top:12px">
        <button class="btn pri" id="extract"${can('operator') ? '' : ' disabled'}>Run extraction</button>
        <span class="hint" style="flex:1;min-width:170px">Reads the PDF text layer, applies labelled
          regexes, then cross-checks bill against identity document and passbook.
          ${S.llm.enabled ? `Also sent to ${esc(S.llm.provider)} for a second opinion.` : 'No model key configured, so the deterministic parser runs alone.'}</span>
      </div>
    </div></div>

  <div class="grid">
    <div class="card"><div class="ch"><h3>Extracted fields</h3><span class="spacer"></span>
      <span class="pill ${!fields ? 'idle' : fields.some(f => f.status === 'review') ? 'warn' : 'ok'}">
        ${!fields ? 'not run' : fields.some(f => f.status === 'review')
      ? `${fields.filter(f => f.status === 'review').length} need review` : `${fields.length} verified`}</span></div>
      <div class="cb" style="display:grid;gap:1px;padding:7px">${fields ? fields.map(f => `
        <div class="fld ${f.status === 'review' ? 'review' : ''}">
          <div class="fk">${esc(f.field)} <span style="opacity:.7">&middot; ${esc(f.source)}</span></div>
          <div class="fv">${esc(f.value)}</div><div class="fc">${f.confidence}%</div>
          <div class="conf"><i style="width:${f.confidence}%"></i></div>
          ${f.note ? `<div class="fk" style="color:var(--warn);letter-spacing:0;text-transform:none;font-size:11px;line-height:1.5">${esc(f.note)}</div>` : ''}
        </div>`).join('') : '<div class="hint" style="padding:18px 12px;text-align:center">Press Run extraction. Values here are what the agent types into the portal.</div>'}</div></div>
    ${ex && ex.model ? `<div class="card"><div class="ch"><h3>Model pass</h3></div>
      <div class="cb hint">${esc(ex.model)}</div></div>` : ''}
  </div></div>`;
};

async function loadExtract(cid) {
  S.extract = await api('/extract/' + cid);
  if (S.view === 'docs') render();
}

/* ------------------------------ today: one list of what to do now ------------------------------ */
async function loadReports() {
  const sup = can('supervisor');
  const [k, h, r, u] = await Promise.all([api('/kpi').catch(() => null), api('/health').catch(() => null),
    S.live ? null : api('/reports').catch(() => null), sup ? api('/users').catch(() => null) : null]);
  S.kpi = k; S.health = h; S.reports = r; S.users = u;
  S.ai = await api('/settings/ai').catch(() => null);
  await loadQuotes();
  if (S.view === 'reports') render();
}
async function loadToday() {
  [S.today, S.board] = await Promise.all([api('/today').catch(() => null), api('/board').catch(() => null)]);
  counters();
  if (S.view === 'today' || S.view === 'pipeline') render();
}
// The vendor login on the left, the customer login on the right: upload in one, the customer approves in
// the other, and the Solara panel in each says what the other finished. Named windows are reused.
function sideBySide(p) {
  const w = Math.floor(screen.availWidth / 2), at = x => `popup,left=${x},top=0,width=${w},height=${screen.availHeight}`;
  const a = window.open(p.pmsg_vendor, 'solaraVendor', at(0)), b = window.open(p.pmsg, 'solaraCustomer', at(w));
  toast(a && b ? 'Vendor login on the left, customer login on the right. The Solara panel in each tells the other what is done.'
    : 'Chrome blocked one window: click the blocked pop-up icon in the address bar, choose Always allow, then press again.');
}
// what the co-pilot saved on the portal shows here as soon as the owner comes back to Solara
window.addEventListener('focus', async () => {
  if (S.view === 'today') return loadToday();
  if (S.view !== 'reg' || !S.regCid || !S.regData) return;
  const fresh = await api('/registration/' + S.regCid).catch(() => null);
  const sig = g => g && g.steps.map(s => +s.done).join('') + g.next.act;
  // only a step that moved re-draws the page, so nothing half-typed is lost on every focus
  if (fresh && sig(fresh) !== sig(S.regData)) {
    S.regData = fresh; S.reg = await api('/registration').catch(() => S.reg); render(); toast('Updated from the portal.');
  }
});
const fmtPhone = n => n && n.length === 10 ? `${n.slice(0, 5)} ${n.slice(5)}` : (n || '');
// the one button each line gets, by what the line asks for
const TODAY_BTN = { docs: 'Send the WhatsApp link', sign: 'Send to sign', check: 'Check it', details: 'Add details',
  register: 'Register now', approve: 'Approve now', accept: 'Open', upload: 'Open', vsig: 'Add signature', fix: 'Fill in', build: 'Make documents', wait: 'Open',
  otp: 'Open', loan: 'Open Jan Samarth', ask_accept: 'Send the steps', roof: 'Add the photo', field: 'Send the field link', serials: 'Check serials',
  closeout: 'Open', sfr: 'Open the portal', dcr: 'Open the DCR portal', installation: 'Open the portal', msedcl: 'Open MSEDCL', portal: 'Check it' };
// lines whose button does something in Solara itself (a viewer only looks)
const TODAY_DOES = ['docs', 'sign', 'vsig', 'build', 'field'];

VIEWS.today = () => {
  const t = S.today;
  if (!t) return '<div class="rgv"><section class="rgpane"><p class="rgnote">Loading today’s list…</p></section></div>';
  const op = can('operator') ? '' : ' disabled';
  let lead = true;  // only the top line gets the filled button: do it first
  const row = (x, muted) => { const go = !muted && lead; if (go) lead = false; return `<li class="tdrow${muted ? ' muted' : ''}${x.sev === 'bad' ? ' urgent' : ''}">
    <div class="tdmain"><b>${esc(x.text)}</b>
      <span class="sub">${esc(x.name)} · ${esc(x.cid)}${x.phone ? ` · <a href="tel:+91${esc(x.phone)}">${fmtPhone(x.phone)}</a>` : ''}${x.detail ? ` · ${esc(x.detail)}` : ''}</span></div>
    <div class="tdact">${x.otp ? `<a class="btn sm" href="${esc(x.otp.whatsapp)}" target="_blank" rel="noopener">WhatsApp: codes are coming</a>` : ''}
      <button class="btn ${go ? 'go' : muted ? 'sm' : ''}" data-today="${esc(x.cid)}" data-screen="${x.screen}" data-act="${esc(x.act)}"${!muted && TODAY_DOES.includes(x.act) ? op : ''}>${esc(muted ? 'Open' : TODAY_BTN[x.act] || 'Open')}</button></div></li>`; };
  const group = (title, hint, items, muted, key) => !items.length ? '' : `<section class="tdgroup" data-group="${key}" aria-label="${esc(title)}">
    <div class="rgsh"><h3>${title}</h3><span class="rgmeta">${hint}</span></div>
    <ul class="tdlist">${items.map(x => row(x, muted)).join('')}</ul></section>`;
  const n = t.calls.length + t.todo.length + t.portal.length;
  const date = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
  return `<div class="rgv"><section class="rgpane tdpane" aria-labelledby="tdTitle">
    <header class="rghead"><h2 id="tdTitle">${n ? `${n} thing${n > 1 ? 's' : ''} to do` : 'Nothing to do right now'}</h2>
      <p class="rgfacts">${date}${t.waiting.length ? ` · ${t.waiting.length} waiting for customers` : ''}</p></header>
    ${n ? '' : `<div class="rgnext idle"><div class="rgnext-main"><div class="rgnext-txt"><span class="rgk">All caught up</span>
      <p>A new customer? Add them and send them the WhatsApp link for their documents.</p></div>
      <button class="btn go lg" id="todayNew"${op}>Add a new customer</button></div></div>`}
    ${group('Calls to make', 'the customer reads out the OTP', t.calls, false, 'calls')}
    ${group('To do in Solara', 'one click each', t.todo, false, 'todo')}
    ${group('On the government website', 'the co-pilot fills it; you press Submit', t.portal, false, 'portal')}
    ${group('Waiting', 'for the customer, the dealer or the field team', t.waiting, true, 'waiting')}
    ${group('Paused', 'off the lists above until resumed', (t.paused || []).map(p => ({ ...p, screen: 'inst', act: 'paused',
      text: `Paused: ${p.reason || 'no reason given'}`, detail: `${p.by}, ${(p.at || '').slice(5, 16).replace('T', ' ')}` })), true, 'paused')}
    <div class="rgactions" style="justify-content:flex-start;gap:8px;flex-wrap:wrap;padding:14px 0 6px">${n ? `<button class="btn" id="todayNew"${op}>+ Add a new customer</button>` : ''}
      <button class="btn sm" id="sideBySide">Open vendor + customer logins side by side</button>
      <button class="btn sm" id="coKey"${op}>Connect the Chrome helper</button></div>
  </section>
  <section class="rgpane tdboard" aria-label="Every customer">${boardCard()}
    <div class="row" style="padding:12px 2px;gap:9px;flex-wrap:wrap"><b>Monthly report</b><input type="month" id="month" value="${thisMonth()}" style="width:170px">
      <button class="btn pri" id="monthXlsx">Excel</button><button class="btn" id="monthPdf">PDF</button>
      <span class="hint">every customer with each step's date, the portal's status, and the audit trail</span></div>
  </section></div>`;
};

async function todayAct(t) {
  const cid = t.dataset.today, act = t.dataset.act;
  if (t.dataset.screen === 'closeout') { S.view = 'closeout'; render(); await loadCo(cid); return; }
  if (t.dataset.screen === 'inst') { S.view = 'inst'; render(); await loadInst(cid); if (!['portal', 'paused'].includes(act)) instAct(act); return; }
  S.view = 'reg'; render(); await loadReg(cid);
  if (act === 'docs') return regAskDocs();
  if (act === 'sign') return regSendAgreement();
  if (['check', 'details'].includes(act)) return regAct(act);
}

/* ------------------------------ registration (milestone 1) ------------------------------ */
// the latest request wins: a slower, older answer must not redraw over what the owner is typing
const seq = {};
const latest = k => { const n = (seq[k] || 0) + 1; seq[k] = n; return () => seq[k] === n; };

async function loadReg(cid) {
  const still = latest('reg');
  if (cid && cid !== S.regCid) S.regOpen = {};
  if (cid) S.regCid = cid;
  const list = await api('/registration');
  const id = S.regCid && list.some(x => x.id === S.regCid) ? S.regCid : list[0] && list[0].id;
  const data = id ? await api('/registration/' + id) : null;
  if (!still()) return;
  S.reg = list; S.regCid = id; S.regData = data;
  if (S.view === 'reg') render();
}

const REG_REQ = ['name', 'mobile', 'consumer_no', 'kw'];
// "Bank loan needed? Yes" makes everything the loan pages ask compulsory: Save waits until it is all there
const REG_LOAN_REQ = ['first_name', 'last_name', 'loan_amount', 'annual_income', 'net_income', 'occupation', 'own_contribution', 'collateral', 'address_same',
  'house_ownership', 'co_applicant', 'taluka', 'village', 'bank_account', 'ifsc', 'account_type'];
const regReq = d => d.loan_required === 'Yes' ? [...REG_REQ, ...REG_LOAN_REQ] : REG_REQ;
const REG_LATER = ['account_holder', 'account_no', 'ifsc', 'passbook_unread'];
const regMin = s => s == null ? '' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;


/* Input rules for the registration forms. The server enforces the same ones; these show the
   problem while typing, before Save. */
const VD = ['0123456789', '1234067895', '2340178956', '3401289567', '4012395678', '5987604321', '6598710432', '7659821043', '8765932104', '9876543210'];
const VP = ['0123456789', '1576283094', '5803796142', '8916043527', '9453126870', '4286573901', '2793806415', '7046913258'];
const verhoeff = n => { let c = 0; [...n].reverse().forEach((ch, i) => { c = +VD[c][+VP[i % 8][+ch]]; }); return c === 0; };
const COST_LIST = [125000, 143000, 170000, 185000, 200000, 220000, 225000, 240000, 250000, 300000];
const costOpts = () => { const q = (S.quoteList && S.quoteList.quotes) || (S.regData && S.regData.quotes) || []; return q.length ? q.map(x => +x.amount) : COST_LIST; };
const loadQuotes = () => api('/quotes').then(q => { S.quoteList = q; }).catch(() => {});
const rupees = n => 'Rs ' + (+n).toLocaleString('en-IN');
const REG_RULES = {
  aadhaar: { hint: 'The 12-digit number, read from the card. Checked, then stored encrypted', max: 16, mode: 'numeric', check: v => {
    v = v.trim(); if (!v) return ''; if (/^[Xx*]{4}[ -]?[Xx*]{4}[ -]?\d{4}$/.test(v) || /^\d{4}$/.test(v)) return '';
    if (/[^\d\s-]/.test(v)) return 'Digits only'; const n = v.replace(/\D/g, '');
    return n.length !== 12 ? `12 digits needed (${n.length} so far)` : /^[01]/.test(n) ? 'Never starts with 0 or 1' : verhoeff(n) ? '' : 'Check digit does not match; check each digit on the card'; } },
  name: { hint: 'As on the Aadhaar', max: 60, check: v => !v ? 'Required' : v.trim().length < 3 ? 'At least 3 characters' : /[^\p{L}\p{M} .'-]/u.test(v) ? 'Use letters and spaces (a full stop, apostrophe or hyphen is fine)' : '' },
  mobile: { hint: '10 digits. The portal sends the OTP here', max: 16, mode: 'numeric', check: v => { const n = v.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, ''); const m = v.replace(/\s/g, ''); if (/^n\/a$/i.test(m) || (m.length === 10 && /^\d*[xX*]+\d*$/.test(m))) return ''; return !v ? '' : !n ? 'Digits only' : /^[6-9]\d{9}$/.test(n) ? '' : '10 digits starting with 6, 7, 8 or 9'; } },
  email: { hint: 'The portal sends an OTP here', max: 120, check: v => !v || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim()) ? '' : 'Does not look like an email' },
  consumer_no: { hint: '12 digits, printed on the bill', max: 16, mode: 'numeric', check: v => { if (!v) return ''; if (/[^\d\s-]/.test(v)) return 'Digits only'; const n = v.replace(/\D/g, ''); return n.length !== 12 ? `12 digits needed (${n.length} so far)` : /^(\d)\1+$/.test(n) ? 'Repeats one digit; check the bill' : ''; } },
  kw: { hint: '0.5 to 10, e.g. 3 or 3.3', max: 6, mode: 'decimal', check: v => !v ? '' : !/^\d+(\.\d+)?$/.test(v.trim()) ? 'A number, e.g. 3.3' : +v < 0.5 || +v > 10 ? 'Between 0.5 and 10 kW' : '' },
  place: { hint: 'Area and district, as the quotation prints it, e.g. Dighi, Pune', max: 80, check: () => '' },
  pan: { hint: 'Optional. Read from the PAN card when you upload it: 5 letters, 4 digits, 1 letter', max: 10, check: v => !v || /^[A-Za-z]{5}[0-9]{4}[A-Za-z]$/.test(v.trim()) ? '' : '10 characters, like ABCDE1234F' },
  rts_cost: { hint: 'One of the quotations; the agreement and the quotation print it', max: 14, mode: 'numeric', check: v => { if (!v) return ''; const t = v.replace(/^\s*(rs\.?|inr|\u20b9)\s*/i, '').replace(/,/g, '').trim(); const n = Number(t); if (!/^\d+(\.0+)?$/.test(t)) return 'Pick one of the listed amounts'; return costOpts().includes(n) ? '' : 'Only the listed amounts: ' + costOpts().map(x => x.toLocaleString('en-IN')).join(', '); } },
  gender: { hint: 'From the Aadhaar; change it if it is wrong', max: 10, check: () => '' },
  location_type: { hint: 'Urban or Rural, found from the address; check it', max: 10, check: () => '' },
  residence_category: { hint: 'What the portal asks as Category. Usual method for a house', max: 40, check: () => '' },
  roof_load_ok: { hint: 'Site feasibility form. Seen on site, never guessed', max: 4, check: () => '' },
  shadow_free: { hint: 'Site feasibility form', max: 4, check: () => '' },
  site_visited: { hint: 'Site feasibility form', max: 4, check: () => '' },
  loan_amount: { hint: 'Jan Samarth: the loan the customer asks for, in rupees', max: 12, mode: 'numeric', check: v => !v || /^\d+(\.\d{1,2})?$/.test(v.replace(/^\s*(rs\.?|inr|₹)\s*/i, '').replace(/,/g, '').trim()) ? '' : 'Rupees, e.g. 250000' },
  net_income: { hint: 'Jan Samarth: take-home income after all deductions, in rupees', max: 12, mode: 'numeric', check: v => !v || /^\d+(\.\d{1,2})?$/.test(v.replace(/^\s*(rs\.?|inr|₹)\s*/i, '').replace(/,/g, '').trim()) ? '' : 'Rupees, e.g. 350000' },
  annual_income: { hint: 'Jan Samarth: gross yearly income, before deductions, in rupees', max: 12, mode: 'numeric', check: v => !v || /^\d+(\.\d{1,2})?$/.test(v.replace(/^\s*(rs\.?|inr|₹)\s*/i, '').replace(/,/g, '').trim()) ? '' : 'Rupees, e.g. 400000' },
  jansamarth_id: { hint: 'Shown on Jan Samarth after applying; the bank login asks it', max: 40, check: v => !v || /^ANS-[A-Z]+-\d+-\d+$/i.test(v.trim()) ? '' : 'Looks like ANS-SOLAR-12345678-1234567' },
  occupation: { hint: 'As the loan form lists it: pick one or type it', max: 60, check: () => '' },
  loan_required: { hint: 'Yes: everything the loan pages ask becomes compulsory here', max: 4, check: () => '' },
  first_name: { hint: 'As on the Aadhaar', max: 40, check: v => !v || !/[^\p{L}\p{M} .'-]/u.test(v) ? '' : 'Letters only' },
  middle_name: { hint: 'Usually the father\'s or husband\'s name', max: 40, check: v => !v || !/[^\p{L}\p{M} .'-]/u.test(v) ? '' : 'Letters only' },
  last_name: { hint: 'The surname', max: 40, check: v => !v || !/[^\p{L}\p{M} .'-]/u.test(v) ? '' : 'Letters only' },
  own_contribution: { hint: 'Paid by the customer: the cost less the loan, unless typed', max: 12, mode: 'numeric', check: v => !v || /^\d+(\.\d{1,2})?$/.test(v.replace(/^\s*(rs\.?|inr|₹)\s*/i, '').replace(/,/g, '').trim()) ? '' : 'Rupees, e.g. 25000' },
  collateral: { hint: 'Would the customer give collateral if the bank asks', max: 4, check: () => '' },
  address_same: { hint: 'Lives at the Aadhaar address?', max: 4, check: () => '' },
  house_ownership: { hint: 'As the loan form lists it, e.g. Single', max: 60, check: () => '' },
  co_applicant: { hint: 'No: the helper answers No; the co-applicant row is never filled', max: 4, check: () => '' },
  landmark: { hint: 'Near the house, e.g. Near Ganesh Mandir', max: 80, check: () => '' },
  village: { hint: 'The village or area the loan form lists, e.g. Dighi', max: 80, check: () => '' },
  bank_account: { hint: "The customer's own account. Kept encrypted; only the last 4 are shown", max: 22, mode: 'numeric', check: v => !v || /[Xx*]/.test(v) || /^\d{9,18}$/.test(v.replace(/[\s-]/g, '')) ? '' : '9 to 18 digits' },
  ifsc: { hint: 'From the passbook, or type it', max: 11, check: v => !v || /^[A-Za-z]{4}0[A-Za-z0-9]{6}$/.test(v.trim()) ? '' : '11 characters, like MAHB0000412' },
  account_type: { hint: 'Savings unless the passbook says Current', max: 8, check: () => '' },
  roof_free_area: { hint: 'Square metres, measured on site (about 10 per kW)', max: 8, mode: 'decimal', check: v => !v ? '' : /^\d{1,5}(\.\d{1,2})?$/.test(v.trim()) ? '' : 'A number, e.g. 30 or 32.5' },
  permissible_kw: { hint: 'Defaults to the proposed capacity; the portal asks it', max: 6, mode: 'decimal', check: v => !v ? '' : /^\d+(\.\d+)?$/.test(v.trim()) && +v >= 0.5 && +v <= 10 ? '' : '0.5 to 10' },
  sfr_visitor: { hint: 'The vendor employee who went to the site', max: 60, check: v => !v || !/[^\p{L}\p{M} .'-]/u.test(v) ? '' : 'Letters only' },
  sfr_visitor_phone: { hint: '10 digits', max: 16, mode: 'numeric', check: v => { const n = (v || '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, ''); return !v || /^[6-9]\d{9}$/.test(n) ? '' : '10 digits starting 6 to 9'; } },
  ulb: { hint: 'The municipal body, as the portal lists it. A map hint; the portal list decides', max: 80, check: () => '' },
  taluka: { hint: 'As the portals list it, e.g. Haveli', max: 80, check: () => '' },
  panchayat: { hint: 'Type it; the map cannot find this', max: 80, check: () => '' },
  lat: { hint: 'Found from the address on the map; type it if wrong', max: 12, mode: 'decimal', check: v => !v ? '' : !/^\d{1,2}(\.\d+)?$/.test(v.trim()) || +v < 6 || +v > 38 ? 'A number inside India, e.g. 18.5679' : '' },
  lng: { hint: 'Found from the address on the map; type it if wrong', max: 12, mode: 'decimal', check: v => !v ? '' : !/^\d{2}(\.\d+)?$/.test(v.trim()) || +v < 68 || +v > 98 ? 'A number inside India, e.g. 73.8567' : '' },
  district: { hint: 'Optional', max: 40, check: v => !v || !/[^\p{L}\p{M} .'-]/u.test(v) ? '' : 'Letters only' },
  app_no: { hint: 'Copied by the co-pilot; type only if it missed', max: 40, check: v => { v = v.trim().toUpperCase(); return !v ? '' : !/^NP-[A-Z0-9]+-\d{6,}$/.test(v) ? 'Looks like NP-MHSED26-12345678' : /^NP-MHSED/.test(v) && ![7, 8].includes(v.split('-').pop().length) ? 'Ends in 7 or 8 digits; check for a missed digit' : ''; } }
};
const regFieldCheck = inp => {
  const r = REG_RULES[inp.dataset.r || inp.dataset.rule]; if (!r) return true;
  const msg = r.check(inp.value), box = inp.closest('.field') || inp.parentElement;
  inp.classList.toggle('bad', !!msg); inp.setAttribute('aria-invalid', msg ? 'true' : 'false');
  const e = box.querySelector('.ferr'); if (e) e.textContent = msg;
  if (inp.value.trim()) box.classList.remove('miss');
  // the amount in lakh notation, so a missed zero is seen before the agreement is printed
  if (inp.dataset.r === 'rts_cost' && box.querySelector('.fhint')) { const t = inp.value.replace(/^\s*(rs\.?|inr|₹)\s*/i, '').replace(/,/g, '').trim();
    box.querySelector('.fhint').textContent = inp.value && !msg ? 'Rs ' + Number(t).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : r.hint; }
  return !msg;
};
const regFormOk = scope => $$(scope).map(regFieldCheck).every(Boolean);
const regSyncButtons = () => {
  const d = $('#regSave'); if (d && can('operator')) d.disabled = !regFormOk('#regDetails [data-r]') || $$('#regDetails .field.need [data-r]').some(i => !i.value.trim()) || !(S.regData || {}).customer_sign;   // the customer's signature too
  const c = $('#regCreate'); if (c) c.disabled = !($('#nName').value.trim().length >= 3 && regFormOk('#nName,#nMobile'));
};

/* The Registration screen: one next step at the top, then only the section that step needs.
   Sections the owner opens or closes stay that way until another customer is picked. */
const REG_SHORT = { documents: 'Documents', details: 'Details', registered: 'Registered', accepted: 'Accepted', signed: 'E-signed', uploaded: 'Uploaded', approved: 'Customer approved' };
const REG_KIND = { missing: 'Missing', invalid: 'Invalid', uncertain: 'Not sure', mismatch: 'Differs' };
const REG_MISS = [['consumer_no', 'Consumer number'], ['name', 'Customer name'], ['mobile', 'Mobile'], ['kw', 'Capacity (kW)']];
// in the order the portals ask; '#' starts a group. Nothing here is compulsory: what is empty is left for the owner on the page
// The question first, then one folding section per portal: the common details (from the Aadhaar, the bill and the PAN),
// then what each portal asks on top. A section with something compulsory missing opens by itself.
const REG_FIELDS = [['loan_required', 'Bank loan needed? (Jan Samarth / Maha Digital Loans)'],
  ['#', 'Customer: from the Aadhaar, bill and PAN (every portal)'], ['name', 'Customer name (as on the bill)'], ['first_name', 'First name'], ['middle_name', 'Middle name'], ['last_name', 'Last name'], ['mobile', 'Mobile'], ['email', 'Email'], ['consumer_no', 'Consumer number'], ['aadhaar', 'Aadhaar'], ['pan', 'PAN'], ['gender', 'Gender'],
  ['place', 'Place'], ['district', 'District'], ['taluka', 'Taluka / sub-district'], ['village', 'Village / area'], ['landmark', 'Landmark'],
  ['#', 'PM Surya Ghar registration (KPI 1)'], ['kw', 'Capacity (kW)'], ['rts_cost', 'Installation cost (Rs)'], ['location_type', 'Type of location'], ['residence_category', 'Residence category'], ['ulb', 'Urban local body (if Urban)'], ['panchayat', 'Village panchayat (if Rural)'], ['lat', 'Latitude'], ['lng', 'Longitude'],
  ['#', 'Site feasibility report (KPI 1, vendor login)'], ['roof_load_ok', 'Roof load capacity OK?'], ['shadow_free', 'Shadow-free roof available?'], ['roof_free_area', 'Shadow-free roof area (m²)'], ['permissible_kw', 'Permissible capacity (kW)'],
  ['site_visited', 'Vendor visited the site?'], ['sfr_visitor', 'Visited by (employee name)'], ['sfr_visitor_phone', 'Visitor contact number'],
  ['#', 'Loan: Jan Samarth and Maha Digital Loans (KPI 2)'], ['jansamarth_id', 'Jan Samarth ID'], ['loan_amount', 'Loan amount (Rs)'], ['annual_income', 'Gross annual income (Rs)'], ['net_income', 'Net annual income (Rs)'],
  ['occupation', 'Occupation'], ['own_contribution', 'Own contribution (Rs)'], ['collateral', 'Collateral if the bank asks?'], ['address_same', 'Current address same as Aadhaar?'], ['house_ownership', 'House ownership'], ['co_applicant', 'Add a co-applicant?'],
  ['#', "Customer's bank account (loan and subsidy)"], ['bank_account', 'Bank account number'], ['ifsc', 'IFSC code'], ['account_type', 'Account type']];
// the Details rows in their sections: each a native folding box that says how many compulsory boxes are empty
const regGroupsHtml = (det, req, row) => {
  const groups = [['', []]];
  det.forEach(r => r[0] === '#' ? groups.push([r[1], []]) : groups[groups.length - 1][1].push(r));
  return groups.filter(([, rows]) => rows.length).map(([title, rows]) => {
    const inner = `<div class="cofields">${rows.map(row).join('')}</div>`;
    if (!title) return inner;
    const miss = rows.filter(([k, , v]) => req.includes(k) && !v).length, needs = rows.some(([k]) => req.includes(k));
    // open unless folded by the owner; the loan sections stay folded until "Bank loan needed?" is Yes
    const open = (S.regOpen || {})[title] ?? (miss > 0 || !/loan|bank account/i.test(title) || req.length > REG_REQ.length);
    return `<details class="rggroup" data-g="${esc(title)}" style="margin:10px 0;border:1px solid var(--line);border-radius:10px;padding:2px 12px 8px"${open ? ' open' : ''}>
      <summary style="cursor:pointer;padding:9px 0;font-weight:600">${esc(title)}<span class="rgmeta" style="font-weight:400;margin-left:10px${miss ? ';color:#C47F00' : ''}">${miss ? miss + ' compulsory missing' : needs ? 'complete' : ''}</span></summary>${inner}</details>`;
  }).join('');
};
const REG_SEL = { loan_required: ['Yes', 'No'], collateral: ['Yes', 'No'], address_same: ['Yes', 'No'], co_applicant: ['Yes', 'No'], account_type: ['Savings', 'Current'], roof_load_ok: ['Yes', 'No'], shadow_free: ['Yes', 'No'], site_visited: ['Yes', 'No'], ulb: ['Alandi', 'Baramati', 'Bhor', 'Chakan', 'Daund', 'Dehu', 'Dehurood', 'Indapur', 'Jejuri', 'Junnar', 'Khadki', 'Lonavala', 'Malegaon Budruk', 'Manchar', 'Pimpri Chinchwad', 'Pune', 'Rajgurunagar', 'Sasvad', 'Shirur', 'Talegaon Dabhade', 'Vadgaon Mawal', 'Wadgaon'], taluka: ['Ambegaon', 'Baramati', 'Bhor', 'Daund', 'Haveli', 'Indapur', 'Junnar', 'Khed', 'Maval', 'Mulshi', 'Purandar', 'Shirur', 'Velhe'], gender: ['Male', 'Female', 'Other'], location_type: ['Urban', 'Rural'], residence_category: ['Residential (usual method)', 'Residential Welfare Association'] };
// Chrome's autofill fills every phone box on a page at once: picking a number for the visitor also overwrote the
// customer's mobile, and auto-save kept it. Separate sections tell Chrome they are two people's numbers.
const REG_AUTOFILL = { mobile: 'section-customer tel-national', email: 'section-customer email', sfr_visitor_phone: 'section-visitor tel-national', sfr_visitor: 'section-visitor name' };
const REG_KW = [1, 2, 3, 4, 5];
// a document's stage: needed, uploading, reading, then read / check / not read, from what was actually taken
const regDocPill = (g, k, docs) => {
  const busy = ((S.docBusy || {})[g.customer.id] || {})[k], st = (g.doc_status || {})[k];
  const [cls, txt] = busy ? ['live', busy + '…'] : st ? { read: ['ok', 'read ✓'], check: ['warn', 'check'], unread: ['bad', 'not read'] }[st.state]
    : docs[k] ? ['ok', 'on file'] : ['bill', 'aadhaar'].includes(k) ? ['warn', 'needed'] : ['idle', 'later'];
  return `<span class="pill ${cls}" aria-live="polite">${txt}</span>`;
};
// Each document opens in a new tab, which downloads it and closes. In the same tab Chrome allows one download
// per page load once "Automatic downloads" is blocked for the site: the second document then did nothing until
// a refresh. Shown only once the saved details have what that document needs.
// The two documents as two tiles of the same size: the buttons sit in the same place whether or not the document
// can be made yet; what is missing is said on its own line in the tile, never inside a button.
const regDraftWhy = (g, kind) => {
  const c = g.customer, cost = g.data.rts_cost;
  return !can('operator') ? 'Needs the operator role'
    : !(c.name && c.address) ? 'Needs the name and address: upload the bill'
    : kind === 'quotation' && g.quotation_own ? ''
    : !(cost && (kind === 'agreement' || g.quotes.some(q => +q.amount === +cost))) ? 'Pick the installation cost above'
    : kind === 'quotation' && !g.quotes.some(q => +q.amount === +cost && q.file) ? 'No quotation for this price: add one in Reports, or upload this customer\u2019s own' : '';
};
const regDraftBtn = (g, kind, label, fmt, why, main) => why
  ? `<button class="btn${main ? '' : ' sm'}" disabled>${esc(label)}</button>`
  : `<a class="btn${main ? '' : ' sm'}" data-draft="${kind}" href="/api/registration/${esc(g.customer.id)}/draft/${kind}${fmt === 'pdf' ? '?fmt=pdf' : ''}" target="_blank" rel="noopener">${esc(label)}</a>`;
const regDrafts = g => {
  const cost = g.data.rts_cost, aw = regDraftWhy(g, 'agreement'), qw = regDraftWhy(g, 'quotation');
  const signs = [g.customer_sign ? '' : 'customer', g.vendor_sign ? '' : 'company'].filter(Boolean);
  const tile = (title, line, why, btns, note = '') => `<div class="rgdoc${why ? ' off' : ''}"><div class="rgdoc-h"><b>${title}</b><span class="sub">${esc(line)}</span></div>
    <p class="rgdoc-why${why ? '' : ' ok'}">${esc(why || (note ? 'Ready · ' + note : 'Ready'))}</p><div class="rgdoc-b">${btns}</div></div>`;
  return tile('Agreement', 'PDF, both parties', aw,
      regDraftBtn(g, 'agreement', 'Download PDF', 'pdf', aw, true), signs.length ? `no ${signs.join(' or ')} signature yet` : 'both signatures on')
    + tile('Quotation', cost ? `Rs ${(+cost).toLocaleString('en-IN')}` : 'No cost chosen', qw,
      regDraftBtn(g, 'quotation', 'Download PDF', 'pdf', qw, true) + (g.quotation_own ? '' : regDraftBtn(g, 'quotation', 'Word', 'docx', qw, false))
      + (can('operator') ? (g.quotation_own ? '<button class="btn sm" id="quoteOwnRemove">Use the template again</button>'
        : '<label class="btn sm">Upload this customer\u2019s own<input type="file" id="quoteOwn" accept=".pdf,.docx" hidden></label>') : ''),
      g.quotation_own ? 'this customer\u2019s own file' : '');
};
// Each box in Details saves itself when it is left, on Enter, or when a list choice is made: nothing typed is lost
// when the screen redraws (after a document upload, for one). The screen is not redrawn after the save itself.
async function regAutosave(el) {
  if (!el || !S.regCid || el.value === el.dataset.shown || !regFieldCheck(el)) return;
  const st = $('#regSaveState'), cid = S.regCid;
  const say = (cls, html) => { if (st && st.isConnected) { st.className = 'rgsavestate' + (cls ? ' ' + cls : ''); st.innerHTML = html; } };
  say('busy', 'Saving…');
  try {
    const g = await api('/registration/' + cid, { method: 'PUT', body: { [el.dataset.r]: el.value } });
    if (S.regCid !== cid) return;
    S.regData = g; el.dataset.shown = el.value;
    if (el.dataset.r === 'loan_required') { render(); return; }
    const d = $('#regDrafts'); if (d) d.innerHTML = regDrafts(g);
    say('ok', `Saved ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
  } catch (err) {
    S.saveRetry = el;
    const what = (($(`label[for="${el.id}"]`) || {}).textContent || 'this box').replace('*', '').trim();
    say('bad', `Couldn’t save ${esc(what)} <button type="button" class="btn sm" id="regRetry">Retry</button>`);
    toast(err.message, true);
  }
};
const regDocRead = (g, k) => {
  const st = (g.doc_status || {})[k];
  if (!st || ((S.docBusy || {})[g.customer.id] || {})[k]) return '';
  return `<span class="sub">${st.got.length ? 'Got: ' + esc(st.got.join(', ')) : 'Nothing read yet'}${st.missing.length ? ` · <b>Not found: ${esc(st.missing.join(', '))}</b>` : ''}${st.unsure.length ? ` · Check: ${esc(st.unsure.join(', '))}` : ''}</span>`
    + (st.model_error ? `<span class="sub warn">Gemini did not answer (${esc(st.model_error)}). <button class="btn sm" data-reread="${k}">Read again</button></span>` : '');
};
const regKwChips = (g, val, op) => {
  const sug = g.suggest && g.suggest.kw, sizes = [...new Set([...REG_KW, ...(sug ? [sug] : [])])].sort((a, b) => a - b);
  return `<div class="kwchips" role="group" aria-label="Pick the capacity">${sizes.map(n => `<button type="button" class="chip${+val === n ? ' on' : ''}${n === sug ? ' sug' : ''}" data-usekw="${n}" aria-pressed="${+val === n}"${op}>${n} kW</button>`).join('')}</div>`;
};
const LOCAL_WARN = s => s.local ? '<div class="hint" style="color:var(--warn);margin-top:8px">This link only opens on this computer or office network, not on the customer\u2019s phone. Solara needs its internet address (SOLARA_PUBLIC_URL) before customers can use links.</div>' : '';
const regFold = (id, title, meta, body, def) => {
  const open = (S.regOpen || {})[id] ?? def;
  return `<details class="rgsec" id="${id}" data-fold="${id}"${open ? ' open' : ''}>
    <summary><h3>${title}</h3><span class="rgmeta">${meta}</span></summary><div class="rgbody">${body}</div></details>`;
};
const regWhy = (g, act) => {
  const c = g.customer, first = esc((c.aadhaar_name || c.name || '').split(' ')[0]);
  const unsure = g.fields.filter(f => f.status === 'review' && !REG_LATER.includes(f.key)).map(f => esc(f.field));
  return {
    docs: 'Add the electricity bill (the PDF from the MSEDCL website, or a photo) and the Aadhaar. Solara reads them as soon as they are uploaded.',
    check: `Solara is not sure about: ${unsure.join(', ') || 'the PIN code'}. Compare with the document, then confirm.`,
    details: g.steps[2].done ? 'The agreement prints the installation cost from the vendor’s quote.' : g.missing.length ? `Still needed: ${g.missing.map(m => esc(m.replace(/\s*\(.*\)$/, ''))).join(', ')}.`
      : esc((g.validation.issues.find(i => i.field === 'name') || {}).message || ''),
    register: 'With the customer on the phone, open the portal. The co-pilot fills the form; you type the OTP and press Submit. It copies the application number back here.',
    accept: `In the vendor login, open Vendor Consent and approve ${first}. Then open My Application: the co-pilot reads the list and updates Solara.`,
    vsig: 'Once only: add the company signature that goes on every agreement.',
    sign: 'The customer gets a WhatsApp link, enters the last 4 digits of the consumer number, reads the agreement and signs on the phone.',
    wait: 'The link is with the customer and works for 7 days. Send it again if they cannot find it.',
    upload: 'In the vendor login: My Application, then Update Agreement. The co-pilot attaches the signed PDF and the cost; you press Submit.',
    approve: `The portal needs ${first} to approve the uploaded agreement in their own login: My Applications, Submit Agreement Details, Approve, tick the declaration, Verify & Approve. Call them for the login code.`,
    '': g.elapsed_to_accepted != null ? `Documents to accepted took ${regMin(g.elapsed_to_accepted)}, including the wait for the customer’s OTP.` : 'Registered, accepted, and the agreement is on the portal.'
  }[act] || '';
};

VIEWS.reg = () => {
  const list = S.reg || [], g = S.regData;
  const n = k => list.filter(k).length, inProg = n(x => !x.past && x.done < x.total), waiting = n(x => !x.past && x.next.act === 'wait'), done = n(x => x.past || x.done === x.total);
  const left = `<aside class="card rglist"><div class="ch"><h3>Customers</h3><span class="spacer"></span>
    <button class="btn sm" id="regNew"${can('operator') ? '' : ' disabled'}>+ New customer</button></div>
    ${list.length > 1 ? LSEARCH() : ''}
    ${list.length ? `<p class="rgcount">${inProg} in progress${waiting ? ` · ${waiting} waiting for e-sign` : ''}${done ? ` · ${done} done` : ''}</p>` : ''}
    <div class="colist">${list.length ? list.map(x => `<button data-reg="${x.id}" aria-current="${x.id === S.regCid}">
      <span class="row" style="justify-content:space-between;gap:8px"><b>${esc(x.name)}</b><span class="sub mono">${x.id}</span></span>
      <span class="row" style="justify-content:space-between;gap:8px"><span class="rgstate ${x.past || x.done === x.total ? 'ok' : x.next.act === 'wait' ? 'info' : x.next.act === 'register' ? 'live' : 'warn'}">${x.past ? 'Past registration' : x.done === x.total ? 'Done' : esc(x.next.label)}</span>
      <span class="sub">${x.done} of ${x.total}</span></span></button>`).join('') : EMPTY('No customers yet', 'Press New customer and type their name. The documents fill in the rest.')}</div></aside>`;
  if (!g) return `<div class="rgv"><div class="cowrap">${left}${list.length ? SKEL() : '<div></div>'}</div></div>`;

  const c = g.customer, d = g.data, v = g.values, op = can('operator') ? '' : ' disabled', act = g.next.act;
  const stepDone = k => g.steps.find(s => s.key === k).done, regd = stepDone('registered');
  const docs = Object.fromEntries(g.documents.map(x => [x.kind, x]));
  const flagged = g.fields.filter(f => f.status === 'review' && !REG_LATER.includes(f.key));
  const fp = g.fields.find(f => f.key === 'pin'), fa = g.fields.find(f => f.key === 'aadhaar_pin');
  const pinConflict = !!(fp && fa && fp.value !== fa.value && fp.value !== 'not read' && fa.value !== 'not read'
    && (fp.status === 'review' || fa.status === 'review'));
  const fieldRow = f => {
    const later = REG_LATER.includes(f.key), rev = f.status === 'review' && !later;
    return `<div class="fld ${rev ? 'review' : ''}" data-field="${esc(f.key)}">
      <div class="fk">${esc(f.field)} <span class="sub">· ${esc(f.source)}</span>${later ? ' <span class="pill idle">needed later</span>' : ''}</div>
      ${rev ? `<div class="row" style="gap:8px;grid-column:1/-1"><input type="text" data-fval="${esc(f.key)}" value="${esc(f.value === 'not read' ? '' : f.value)}" placeholder="${f.key === 'aadhaar_masked' ? 'last 4 digits only, e.g. 4471' : 'type it as on the document'}" maxlength="80" style="flex:1" aria-label="${esc(f.field)}"${op}>
        <button class="btn go" data-confirm="${esc(f.key)}"${op}>Confirm</button></div>` : `<div class="fv">${esc(f.value)}</div>`}
      ${f.note ? `<div class="fnote${rev ? ' warn' : ''}">${esc(f.note)}</div>` : ''}</div>`;
  };

  /* the next step: one action, one line on why, and whatever that step needs right beside it */
  const cur = g.steps.findIndex(s => !s.done);
  const steps = `<ol class="rgsteps" aria-label="Progress: ${g.steps.filter(s => s.done).length} of ${g.steps.length} steps done">${g.steps.map((s, i) =>
    `<li class="${s.done ? 'done' : ''}${i === cur ? ' cur' : ''}" title="${esc(s.label)}"${i === cur ? ' aria-current="step"' : ''}><span class="dot" aria-hidden="true">${s.done ? '&#10003;' : i + 1}</span>${REG_SHORT[s.key]}</li>`).join('')}</ol>`;
  const appField = `<div class="field rgapp"><label for="regApp">Application number</label>
    <div class="row" style="gap:8px"><input type="text" id="regApp" data-rule="app_no" placeholder="NP-MHSED26-…" value="${esc(c.application_no || '')}" maxlength="40" autocomplete="off" aria-describedby="h_regApp"${op}>
    <button class="btn" id="regAppSave" data-has="${esc(c.application_no || '')}"${op}>${c.application_no ? 'Replace number' : 'Save number'}</button></div>
    <div class="fhint" id="h_regApp">${c.application_no ? 'Replace it only after checking the number on the portal' : esc(REG_RULES.app_no.hint)}</div><div class="ferr" role="alert"></div></div>`;
  const primary = !act ? `<p class="rgstatus" id="regNext">&#10003; ${esc(g.next.label)}</p>`
    : act === 'wait' ? `<p class="rgstatus" id="regNext">${esc(g.next.label)}</p><button class="btn" id="regSign"${op}>Send the link again</button>`
    : `<button class="btn ${act === 'check' ? '' : 'go '}lg" id="regNext" data-act="${act}"${act === 'vsig' || can('operator') ? '' : ' disabled'}>${esc(act === 'details' && !regd ? 'Add the missing details' : g.next.label)}</button>`;
  const stick = !act || act === 'wait' ? '' : `<div class="rgstick" id="rgStick" hidden><span><span class="rgk">Next step</span>${esc(c.name)}</span>
    <button class="btn go sm" data-stickact="1"${act === 'vsig' || can('operator') ? '' : ' disabled'}>${esc(act === 'details' && !regd ? 'Add the missing details' : g.next.label)}</button></div>`;
  // an issue already shown beside its value under "Check what was read" is not repeated here
  const open = g.validation.issues.filter(i => !flagged.some(f => f.note && f.note === i.message));
  const issues = !regd && open.length ? `<div class="rgissues" id="regIssues"><p>Also needed before registering:</p><ul>${open.map(i =>
    `<li><b>${REG_KIND[i.kind] || esc(i.kind)}</b><span>${esc(i.kind === 'missing' ? i.field[0].toUpperCase() + i.field.slice(1) : i.message)}</span></li>`).join('')}</ul></div>` : '';
  const missNow = REG_MISS.filter(([k]) => !({ name: c.name, mobile: d.mobile, consumer_no: c.consumer_no, kw: c.kw })[k]);
  const missBar = !regd && missNow.length ? `<div class="missbar" id="regMissing"><b>Still missing</b>${missNow.map(([k, l]) => `<button type="button" data-focusfield="${k}">${l}</button>`).join('')}</div>` : '';
  const next = `<div class="rgnext${act ? '' : ' idle'}">
    <div class="rgnext-main"><div class="rgnext-txt">${act ? '<span class="rgk">Next step</span>' : ''}<p>${regWhy(g, act)}</p></div>${primary}</div>
    ${missBar}
    ${act === 'docs' || (act === 'details' && !d.email && !regd) ? `<div class="rgline">Documents on the customer's phone? <button class="btn sm" id="regAskDocs"${op}>Ask the customer on WhatsApp</button> They send the bill, Aadhaar and email themselves.</div>` : ''}
    ${['register', 'approve'].includes(act) && g.otp ? `<div class="rgline">Call ${esc((c.aadhaar_name || c.name || '').split(' ')[0])} on <a href="${esc(g.otp.tel)}"><b>${fmtPhone(g.otp.phone)}</b></a> when you open the portal: they read out the code. <a class="btn sm" href="${esc(g.otp.whatsapp)}" target="_blank" rel="noopener">Tell them on WhatsApp first</a></div>` : ''}
    ${act === 'approve' ? `<div class="rgline">Approved on the portal without the co-pilot? <button class="btn sm" id="regApproved"${op}>Mark it approved</button></div>` : ''}
    ${act === 'register' ? appField : ''}
    ${act === 'upload' ? `<div class="rgline">Pressed Submit on the portal without the co-pilot? <button class="btn sm" id="regUploaded"${op}>Mark the agreement uploaded</button></div>` : ''}
    ${issues}</div>`;

  /* sections, the current one first */
  const onFile = ['bill', 'aadhaar', 'passbook', 'roof'].filter(k => docs[k]).length;
  const docsSec = regFold('regDocs', 'Documents', `${onFile} of ${Object.keys(g.doc_kinds).length} on file`,
    Object.entries(g.doc_kinds).map(([k, label]) => `<div class="docrow">
      ${regDocPill(g, k, docs)}
      <span class="nm">${esc(label)}${docs[k] ? `<span class="sub">${esc(docs[k].filename.replace(k + '_', ''))} · ${Math.round(docs[k].bytes / 1024)} KB</span>` : ''}${regDocRead(g, k)}</span>
      <label class="btn sm">${docs[k] ? 'Replace' : 'Upload'}${k === 'aadhaar' ? ' (front + back)' : ''}<input type="file" data-doc="${k}" accept="image/*,.pdf" hidden${k === 'aadhaar' ? ' multiple' : ''}${op}></label></div>`).join('')
    + `<p class="rgnote">Each document is read as soon as it is uploaded, and the details fill from it. The full Aadhaar number is kept encrypted.${g.llm.enabled ? '' : ' A photo of a bill or bank page is flagged for you to type.'}</p>`,
    act === 'docs' || (!stepDone('documents') && onFile < Object.keys(g.doc_kinds).length));
  const pinCard = !pinConflict ? '' : `<div class="fld review" id="regPin"><div class="fk">PIN code: the bill and the Aadhaar disagree</div>
    <div class="fnote" style="grid-column:1/-1">The portal and the agreement use the PIN you pick: the one where the customer lives and the meter is.</div>
    <div class="row" style="gap:8px;grid-column:1/-1">
      <button class="btn go" data-pinpick="${esc(fp.value)}"${op}>Use ${esc(fp.value)} <span class="sub">(bill)</span></button>
      <button class="btn" data-pinpick="${esc(fa.value)}"${op}>Use ${esc(fa.value)} <span class="sub">(Aadhaar)</span></button></div></div>`;
  const shownFlags = flagged.filter(f => !(pinConflict && ['pin', 'aadhaar_pin'].includes(f.key)));
  const readSec = !(pinConflict || shownFlags.length) ? '' : `<section class="rgsec" id="regRead"><div class="rgsh"><h3>Check what was read</h3>
    <span class="rgmeta">${shownFlags.length + (pinConflict ? 1 : 0)} to confirm</span></div><div class="rgbody rgflags">${pinCard}${shownFlags.map(fieldRow).join('')}</div></section>`;
  const rest = g.fields.filter(f => !flagged.includes(f));
  const allSec = !g.fields.length ? '' : regFold('regAll', 'Everything Solara read', `${rest.length} values from the documents`,
    `<div class="rgflags">${rest.map(fieldRow).join('')}</div>`, false);
  const det = REG_FIELDS.map(([k, label]) => [k, label, { name: c.name, mobile: v.mobile || d.mobile, email: d.email || v.email, consumer_no: c.consumer_no, place: c.place, kw: c.kw,
    rts_cost: d.rts_cost, district: d.district, pan: d.pan, gender: d.gender || v.gender, location_type: d.location_type, residence_category: d.residence_category || v.category, lat: d.lat, lng: d.lng, ulb: d.ulb, taluka: d.taluka, panchayat: d.panchayat, roof_load_ok: d.roof_load_ok, shadow_free: d.shadow_free, roof_free_area: d.roof_free_area, loan_amount: d.loan_amount, annual_income: d.annual_income, net_income: d.net_income, permissible_kw: d.permissible_kw || v.permissible_kw, site_visited: d.site_visited, sfr_visitor: d.sfr_visitor, sfr_visitor_phone: d.sfr_visitor_phone, loan_required: d.loan_required, first_name: d.first_name || v.first_name, middle_name: d.middle_name || v.middle_name, last_name: d.last_name || v.last_name, jansamarth_id: d.jansamarth_id, occupation: d.occupation, own_contribution: d.own_contribution || v.own_contribution, collateral: d.collateral, address_same: d.address_same, house_ownership: d.house_ownership, co_applicant: d.co_applicant || v.co_applicant, landmark: d.landmark, village: d.village, ifsc: d.ifsc || v.ifsc, account_type: d.account_type || v.account_type, bank_account: d.bank_account_last4 ? 'XXXX' + d.bank_account_last4 : '', aadhaar: d.aadhaar_full ? d.aadhaar_full.replace(/(\d{4})(?=\d)/g, '$1 ') : d.aadhaar_last4 ? `XXXX XXXX ${d.aadhaar_last4}` : '' }[k]]);
  const req = regReq(d), missing = det.filter(([k, , val]) => req.includes(k) && !val).length + (g.customer_sign ? 0 : 1);
  const detSec = regFold('regDetails', 'Details for the portal', missing ? `${missing} missing` : 'complete',
    `<div class="field" style="margin-bottom:14px"><label>Company signature <span class="sub">(Second Party: uploaded once, on every customer's agreement)</span></label>
      <div class="row" style="gap:12px;align-items:center">${g.vendor_sign ? `<img src="${g.vendor_sign}" alt="The company signature on file" style="max-height:60px;max-width:260px;background:#fff;border:1px solid var(--line);border-radius:6px;padding:4px">` : '<span class="fhint">None yet</span>'}
      ${can('supervisor') ? `<label class="btn sm">${g.vendor_sign ? 'Replace for all customers' : 'Upload a photo of the company signature'}<input type="file" id="vendorSignFile" accept="image/*" hidden></label>` : '<span class="fhint">A supervisor uploads it</span>'}</div></div>
    ${regGroupsHtml(det, req, ([k, label, val]) => `<div class="field${req.includes(k) ? ' need' : ''}${req.includes(k) && !val ? ' miss' : ''}"><label for="r_${k}">${esc(label)}${req.includes(k) ? ` <span class="req" title="${REG_REQ.includes(k) ? 'needed to register' : 'needed for the loan'}">*</span>` : ''}</label>
      ${k === 'rts_cost' ? `<select id="r_rts_cost" data-r="rts_cost" aria-describedby="h_rts_cost"${op}><option value="">Pick the installation cost</option>${costOpts().map(x => `<option value="${x}"${+val === x ? ' selected' : ''}>Rs ${x.toLocaleString('en-IN')}</option>`).join('')}</select>`
      : REG_SEL[k] ? `<select id="r_${k}" data-r="${k}" aria-describedby="h_${k}"${op}><option value="">Not set</option>${(val && !REG_SEL[k].includes(val) ? [val, ...REG_SEL[k]] : REG_SEL[k]).map(x => `<option${x === val ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select>`
      : k === 'district' && g.districts.length ? `<select id="r_district" data-r="district" aria-describedby="h_district"${op}><option value="">Pick the district</option>
        ${(val && !g.districts.includes(val) ? [val, ...g.districts] : g.districts).map(x => `<option${x === val ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select>`
      : `<input type="text" id="r_${k}" data-r="${k}" value="${esc(val ?? '')}" maxlength="${REG_RULES[k].max}" inputmode="${REG_RULES[k].mode || 'text'}" autocomplete="${REG_AUTOFILL[k] || 'off'}" aria-describedby="h_${k}"${k === 'occupation' ? ' list="dl_occupation"' : ''}${op}>${k === 'occupation' ? `<datalist id="dl_occupation">${['Salaried', 'Self Employed', 'Business', 'Professional', 'Agriculture', 'Pensioner', 'Housewife', 'Student', 'Others'].map(x => `<option value="${x}">`).join('')}</datalist>` : ''}`}
      ${k === 'kw' ? regKwChips(g, val, op) : ''}<div class="fhint" id="h_${k}">${k === 'district' && g.districts.length ? (val && !g.districts.includes(val) ? 'Not a district the portal lists: pick it from the list' : 'As the portal lists it; filled from the bill, else the Aadhaar') : esc(REG_RULES[k].hint)}</div>${k === 'kw' && g.suggest && !val ? `<div class="fhint">${esc(g.suggest.kw)} kW suggested: ${esc(g.suggest.why)}</div>` : ''}${k === 'rts_cost' && !val ? '<div class="fhint warn">From the vendor’s quote. Solara never guesses a price.</div>' : ''}<div class="ferr" role="alert"></div></div>`)}
    <div class="field need${g.customer_sign ? '' : ' miss'}" style="grid-column:1/-1"><label>Customer's signature <span class="req" title="compulsory">*</span> <span class="sub">(goes on the agreement's Sign line)</span></label>
      <div class="row" style="gap:12px;align-items:center">${g.customer_sign ? `<img src="${g.customer_sign}" alt="The customer's signature on file" style="max-height:60px;max-width:260px;background:#fff;border:1px solid var(--line);border-radius:6px;padding:4px">` : '<span class="fhint warn">Compulsory: upload a photo of it. Save waits for it.</span>'}
      <label class="btn sm">${g.customer_sign ? 'Replace' : 'Upload a photo of the signature'}<input type="file" id="signFile" accept="image/*" hidden${op}></label></div></div>
    <div class="rgformbar"><div class="rgformbar-l"><button class="btn" id="regSave"${op}>Save details</button>
      <button class="btn" id="regLocate"${op} title="Looks the address up on OpenStreetMap; the address is sent to that service">Find latitude and longitude</button></div>
      <span id="regSaveState" class="rgsavestate" aria-live="polite">Changes save themselves</span></div>
    <div id="regDrafts" class="rgdocs">${regDrafts(g)}</div>`, !stepDone('details') || ['check', 'details'].includes(act));
  const portalSec = regFold('regPortal', 'On PM Surya Ghar', c.application_no ? esc(c.application_no) : 'not registered yet',
    `<dl class="rgfiled">${[['Name filed', v.name], ['Consumer number', v.consumer_no], ['Mobile', v.mobile], ['Capacity', v.capacity ? v.capacity + ' kW' : null],
      ['State', v.state], ['District', v.district], ['DISCOM', v.discom], ['Vendor', v.vendor]].map(([k, x]) => `<div><dt>${k}</dt><dd>${esc(x || 'not yet')}</dd></div>`).join('')}</dl>
    <div class="row" style="gap:8px"><a class="btn" href="${esc(g.portals.pmsg)}" target="_blank" rel="noopener">Open customer registration</a>
      <a class="btn" href="${esc(g.portals.pmsg_vendor)}" target="_blank" rel="noopener">Open vendor login</a></div>
    ${act === 'register' ? '' : appField}
    ${stepDone('signed') ? `<p class="rgline" id="regAgrCheck">Signed agreement: ${g.agreement.check.ok ? 'verified (approval, kept copy and signatures match)' : 'NOT verified: ' + esc(g.agreement.check.problems.join('; '))}</p>` : ''}
    ${g.requests.length ? `<p class="rgline">Agreement link: ${g.requests.map(r => `${esc(r.status === 'signed' ? 'signed by ' + r.signer_name : r.status)} (${esc(r.created_at.slice(5, 16).replace('T', ' '))})`).join(' · ')}</p>` : ''}
    ${g.agreement.draft ? '<p class="rgline warn">The agreement wording is a DRAFT format. The client must approve it before the first real customer signs.</p>' : ''}`,
    stepDone('details'));
  const first = { docs: docsSec, check: readSec, details: detSec }[act] ?? (stepDone('details') ? portalSec : '');
  const order = [first, ...[docsSec, readSec, detSec, allSec, portalSec].filter(x => x !== first)];

  return `<div class="rgv"><div class="cowrap">${left}
  <section class="rgpane" aria-labelledby="rgName">
    <header class="rghead"><h2 id="rgName">${esc(c.name)}</h2>
      <p class="rgfacts">${c.id} · consumer ${esc(c.consumer_no || 'not read yet')} · ${c.kw ? esc(c.kw) + ' kW' : 'capacity not set'}${c.application_no ? ' · ' + esc(c.application_no) : ''}</p></header>
    ${steps}${next}${order.join('')}${stick}
    ${can('supervisor') ? `<div class="rgactions" style="justify-content:flex-end;padding:20px 0 6px"><button class="btn danger sm" id="regDelete">Delete this customer</button></div>` : ''}
  </section></div></div>`;
};

async function regPost(path, body) {
  try { S.regData = await api(`/registration/${S.regCid}${path}`, { method: 'POST', body: body || {} }); S.reg = await api('/registration'); render(); return true; }
  catch (err) { toast(err.message, true); return false; }
}

async function regSendAgreement() {
  try {
    const s = await api(`/registration/${S.regCid}/agreement`, { method: 'POST', body: {} });
    modal('Agreement to the customer', 'They confirm the last 4 digits of their consumer number, read the agreement and sign with a finger. The link works for 7 days.',
      `<div class="field"><label>Link</label><input type="text" readonly value="${esc(s.url)}" id="signUrl"></div>${LOCAL_WARN(s)}
       <div class="hint">With the customer? Open it on your phone and hand it over.</div>`,
      `<button class="btn" data-close>Close</button><button class="btn" id="signCopy">Copy link</button>
       <a class="btn" href="${esc(s.url)}" target="_blank" rel="noopener">Customer is here: open</a>
       ${s.whatsapp ? `<a class="btn go" href="${esc(s.whatsapp)}" target="_blank" rel="noopener">Send on WhatsApp</a>` : ''}`);
    await loadReg();
  } catch (err) { toast(err.message, true); }
}

async function regAskDocs() {
  try {
    const s = await api(`/registration/${S.regCid}/ask-docs`, { method: 'POST', body: {} });
    modal('Documents from the customer', 'They photograph the bill and the Aadhaar and type their email on their own phone. Everything comes back here to check. The link works for 7 days.',
      `<div class="field"><label for="askUrl">Link</label><input type="text" readonly value="${esc(s.url)}" id="askUrl"></div>${LOCAL_WARN(s)}`,
      `<button class="btn" data-close>Close</button><button class="btn" id="askCopy">Copy link</button>
       ${s.whatsapp ? `<a class="btn go" href="${esc(s.whatsapp)}" target="_blank" rel="noopener">Send on WhatsApp</a>` : '<span class="hint">Add their mobile to send it on WhatsApp.</span>'}`);
  } catch (err) { toast(err.message, true); }
}

async function regAct(act) {
  const g = S.regData;
  const go = sel => { const el = $(sel); if (el) { const f = el.closest('details'); if (f) f.open = true; el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } return el; };
  if (act === 'docs') return go('#regDocs');
  if (act === 'check') { const el = go('#regRead .fld.review input'); if (el) el.focus(); return; }
  if (act === 'details') { go('#regDetails'); const m = $$('#regDetails input').find(i => !i.value); if (m) m.focus(); return; }
  if (act === 'register') {   // the helper is told who this is for, so the portal page starts with this customer chosen
    window.postMessage({ solara: 'pick', cid: g.customer.id }, location.origin);
    window.open('https://consumer.pmsuryaghar.gov.in/consumer/#/login', '_blank');
    toast(`Opening the consumer login for ${g.customer.name}. The helper fills the mobile number; you type the CAPTCHA and the OTP.`); return; }
  if (act === 'accept') {
    modal('Accept in vendor login', 'On the portal: vendor login → Vendor Consent → Approve this customer. Then mark it here.',
      `<div class="hint">${esc(g.customer.name)} · application ${esc(g.customer.application_no)}</div>`,
      `<button class="btn" data-close>Cancel</button><a class="btn" href="${esc(g.portals.pmsg_vendor)}" target="_blank" rel="noopener">Open Vendor Consent</a>
       <button class="btn go" id="regAcceptedModal">I approved it</button>`);
    return;
  }
  if (act === 'vsig') return coAct('vsig');
  if (act === 'sign' || act === 'wait') return regSendAgreement();
  if (act === 'upload') { sideBySide(g.portals); setTimeout(() => toast('Left: My Application → Update Agreement → Attach in the Solara panel → Submit. Right: the customer approves it next.'), 2500); }
  if (act === 'approve') { window.open(g.portals.pmsg, '_blank'); toast('Log in as the customer (they read you the code) → My Applications → Submit Agreement Details → Approve → tick → Verify & Approve.'); }
}

/* ------------------------------ close-out ------------------------------ */
const CO_STATE = {
  ready: ['ok', 'Ready'], missing: ['warn', 'Missing data'], blocked: ['bad', 'Blocked'],
  needs_approval: ['info', 'Customer to sign'], changed: ['warn', 'Changed, re-approve'],
  needs_vendor_sig: ['warn', 'Company signature'], waiting: ['info', 'Waits for the customer signature']
};
const CO_SELECT = { get rts_cost() { return costOpts().map(String); }, phase: ['Single phase', 'Three phase'], lightning_arrester: ['Yes', 'No'], protection_checks: ['Yes', 'No'] };
const MSEDCL_URL = '/msedcl/'; // sandbox; the live build opens https://rts.mahadiscom.in/RoofTopSolarVendor/

async function loadCo(cid) {
  const still = latest('co');
  if (cid) S.coCid = cid;
  const [list, data] = await Promise.all([api('/closeout'), api('/closeout/' + S.coCid)]);
  if (!still()) return;
  S.co = list; S.coData = data;
  if (S.view === 'closeout') render();
}

function coNext(g) { // the one thing to do next for this customer
  const ms = g.docs.filter(d => d.slot);
  if (!g.vendor_signature) return can('supervisor') ? ['vsig', 'Add the company signature (once)'] : ['', 'A supervisor adds the company signature once'];
  if (g.checks.some(c => c.sev === 'bad') || g.docs.some(d => d.state === 'missing')) return ['fix', 'Complete the details below'];
  if (g.docs.some(d => d.state === 'needs_approval' || d.state === 'changed')) return ['sign', 'Send to the customer for signature'];
  if (ms.some(d => !d.bytes)) return ['build', 'Generate the MSEDCL documents'];
  if (!g.data.msedcl_uploaded) return ['upload', 'Open MSEDCL and upload'];
  return ['', 'Done. All six are on MSEDCL'];
}

// The client's own Word forms (WCR bundle, QC report), filled from the saved details the way their Excel mail
// merge fills them. Same tiles as Registration's agreement and quotation: what is missing is said in the tile.
const coFormTile = (cid, f) => {
  const why = !can('operator') ? 'Needs the operator role'
    : !f.template ? `Put the client’s ${f.key.toUpperCase()} Word file in ${f.folder}`
    : f.missing.length ? 'Missing: ' + f.missing.join(', ') : '';
  const btn = (label, fmt, main) => why ? `<button class="btn${main ? '' : ' sm'}" disabled>${label}</button>`
    : `<a class="btn${main ? '' : ' sm'}" data-coform href="/api/closeout/${esc(cid)}/form/${f.key}${fmt === 'pdf' ? '?fmt=pdf' : ''}" target="_blank" rel="noopener">${label}</a>`;
  return `<div class="rgdoc${why ? ' off' : ''}"><div class="rgdoc-h"><b>${esc(f.title)}</b><span class="sub">${esc(f.line)}</span></div>
    <p class="rgdoc-why${why ? '' : ' ok'}">${esc(why || 'Ready')}</p><div class="rgdoc-b">${btn('Download PDF', 'pdf', true)}${btn('Word', 'docx', false)}</div></div>`;
};

VIEWS.closeout = () => {
  const g = S.coData, list = S.co;
  if (!g) return list && !list.length ? `<div class="card">${EMPTY('Nothing to close out yet', 'A customer comes here once the installation is done.', '<button class="btn sm" data-view="inst">Go to Installation</button>')}</div>` : SKEL();
  const c = g.customer, d = g.data, ms = g.docs.filter(x => x.slot);
  const has = k => g.docs.find(x => x.key === k).state !== 'missing';
  const next = coNext(g);
  const steps = [
    ['Details', !g.checks.some(x => x.sev === 'bad') && g.docs.every(x => x.state !== 'missing' || ['site_photo', 'datasheet'].includes(x.key))],
    ['Photo + datasheet', has('site_photo') && has('datasheet')],
    ['Customer signed', g.consumer_signature && !g.docs.some(x => ['needs_approval', 'changed'].includes(x.state))],
    ['Documents made', ms.every(x => x.bytes)], ['On MSEDCL', !!d.msedcl_uploaded]];
  const groups = [...new Set(g.fields.map(f => f.group))];
  const input = f => {
    const v = esc(d[f.key] || ''), dis = can('operator') ? '' : ' disabled';
    if (f.key === 'module_serials') return `<textarea data-f="${f.key}" rows="5"${dis}>${v}</textarea>`;
    if (CO_SELECT[f.key]) return `<select data-f="${f.key}"${dis}><option value=""></option>${CO_SELECT[f.key].map(o => `<option${d[f.key] === o ? ' selected' : ''}>${o}</option>`).join('')}</select>`;
    return `<input type="${f.key.endsWith('_date') ? 'date' : 'text'}" data-f="${f.key}" value="${v}"${dis}>`;
  };
  const pill = st => { const p = CO_STATE[st]; return `<span class="pill ${p[0]}">${p[1]}</span>`; };
  return `<div class="grid" style="gap:14px">
  <div class="kpis">
    <div class="kpi"><div class="k">To close out</div><div class="v num">${list.filter(x => !x.uploaded).length}</div><div class="d">installed, not yet on MSEDCL</div></div>
    <div class="kpi"><div class="k">With the customer</div><div class="v num">${list.filter(x => x.link_open).length}</div><div class="d">link sent, waiting for their e-sign</div></div>
    <div class="kpi"><div class="k">Ready to upload</div><div class="v num">${list.filter(x => x.built === x.total && !x.uploaded).length}</div><div class="d">all six made, under 300 KB</div></div>
    <div class="kpi"><div class="k">On MSEDCL</div><div class="v num">${list.filter(x => x.uploaded).length}</div><div class="d">uploaded through the co-pilot</div></div>
  </div>
  <div class="cowrap">
    <div class="card"><div class="ch"><h3>Installed</h3><span class="spacer"></span>
      <button class="btn sm" id="coKey"${can('operator') ? '' : ' disabled'}>Connect co-pilot</button></div>
      ${list.length > 1 ? LSEARCH() : ''}
      <div class="colist">${list.map(x => `<button data-co="${x.id}" aria-current="${x.id === S.coCid}">
        <div class="row" style="justify-content:space-between"><b>${esc(x.name)}</b><span class="mono sub">${x.id}</span></div>
        <div>${x.uploaded ? '<span class="pill ok">On MSEDCL</span>' : x.built === x.total ? '<span class="pill live">Ready to upload</span>'
        : x.missing ? `<span class="pill warn">${x.missing} to complete</span>` : x.link_open ? '<span class="pill info">With customer</span>'
        : x.waiting_customer ? '<span class="pill info">Send for e-sign</span>' : `<span class="pill idle">${x.ready} of ${x.total} ready</span>`}
        <span class="sub">${x.kw} kW</span></div></button>`).join('')}</div></div>

    <div class="grid" style="gap:12px">
      <div class="card raise"><div class="ch"><div><h3>${esc(c.aadhaar_name || c.name)}</h3>
        <div class="sub mono">${c.id} · consumer ${esc(c.consumer_no || '—')} · ${g.capacity || '—'} kWp · MSEDCL ${esc(d.msedcl_app_id || '—')}</div></div>
        <span class="spacer"></span>
        ${can('supervisor') ? `<button class="btn sm danger" data-delcust="${esc(c.id)}" data-delname="${esc(c.name)}">Delete this customer</button>` : ''}
        <button class="btn ${next[0] ? 'go' : ''}" id="coNext" data-act="${next[0]}"${next[0] && (next[0] === 'vsig' || can('operator')) ? '' : ' disabled'}>${esc(next[1])}</button></div>
        <div class="cb"><div class="costeps">${steps.map(([n, ok], i) => `<div class="${ok ? 'done' : ''}">${ok ? '&#10003;' : i + 1}. ${n}</div>`).join('')}</div>
        ${g.checks.length ? `<div style="display:grid;gap:5px;margin-top:10px">${g.checks.map(x =>
          `<div class="fu ${x.sev === 'bad' ? 'bad' : 'warn'}"><span class="pill ${x.sev === 'bad' ? 'bad' : 'warn'}">${x.sev === 'bad' ? 'fix' : 'check'}</span><div>${esc(x.text)}</div></div>`).join('')}</div>` : ''}
        </div></div>

      <div class="card"><div class="ch"><h3>Documents</h3><span class="spacer"></span>
        <span class="hint">MSEDCL takes PDF only, 300 KB each</span></div><div class="tscroll"><table>
        <thead><tr><th>#</th><th>Document</th><th>Signed by</th><th>State</th><th>Size</th><th></th></tr></thead>
        <tbody>${g.docs.map(x => `<tr><td class="mono">${x.slot || 'PMSG'}</td><td>${esc(x.title)}${x.note ? `<div class="sub">${esc(x.note)}</div>` : ''}</td>
          <td class="sub">${x.signers.join(' + ') || '—'}</td><td>${pill(x.state)}</td>
          <td class="mono">${x.bytes ? `${Math.round(x.bytes / 1024)} KB` : '—'}</td>
          <td>${x.bytes ? `<a class="btn sm" href="/files/closeout/${c.id}/${x.key}.pdf" target="_blank">View</a>` : ''}</td></tr>`).join('')}</tbody></table></div></div>

      ${g.forms ? `<div class="card"><div class="ch"><h3>Client’s forms</h3><span class="spacer"></span>
        <span class="hint">Filled from the saved details, like the Excel mail merge</span></div>
        <div class="cb"><div class="rgdocs" style="margin-top:0">${g.forms.map(f => coFormTile(c.id, f)).join('')}</div></div></div>` : ''}

      <div class="two">
        <div class="card"><div class="ch"><h3>Customer signature</h3><span class="spacer"></span>
          <button class="btn sm go" id="coSign"${can('operator') ? '' : ' disabled'}>Send for signature</button></div>
          <div class="cb" style="display:grid;gap:7px">
          <div class="hint">${g.consumer_signature ? 'Signed once. New or changed documents only need the customer to tap Approve.'
            : 'The customer draws their signature once, on their own phone or yours at the site.'}</div>
          ${g.requests.map(r => `<div class="row" style="justify-content:space-between"><span class="sub">${esc(r.created_at.replace('T', ' ').slice(5, 16))} · ${r.docs.length} doc(s)</span>
            <span class="pill ${r.status === 'signed' ? 'ok' : r.status === 'locked' ? 'bad' : 'info'}">${r.status === 'signed' ? 'signed by ' + esc(r.signer_name) : esc(r.status)}</span></div>`).join('')}
          </div></div>
        <div class="card"><div class="ch"><h3>Site photo and datasheet</h3></div><div class="cb" style="display:grid;gap:9px">
          ${d.lat ? `<img src="/api/closeout/${c.id}/photo.jpg?v=${encodeURIComponent(d.lat)}" alt="Installed system" style="width:100%;max-height:150px;object-fit:cover;border-radius:var(--r)">
            <div class="sub mono">GPS ${esc(d.lat)}, ${esc(d.lng)}</div>` : '<div class="hint">No photo yet. It must carry the phone camera\'s GPS location.</div>'}
          <label class="btn sm">${d.lat ? 'Replace photo' : 'Add photo'}<input type="file" id="coPhoto" accept="image/jpeg" hidden></label>
          <div class="sub">Datasheet: ${has('datasheet') ? 'in the library, reused for every customer with this module and inverter'
            : esc(g.docs.find(x => x.key === 'datasheet').note || 'needs the module and inverter make')}</div>
          <label class="btn sm">Upload datasheet PDF<input type="file" id="coSheet" accept=".pdf" hidden></label>
          <div class="sub">Net Metering Agreement (MSEDCL slot 4): ${g.net_agreement ? 'the PDF from PM Surya Ghar is in; Solara adds the signature of the customer at the end'
            : 'download it from PM Surya Ghar (vendor login, My Application, View Application, Documents) and upload it here'}</div>
          <label class="btn sm">${g.net_agreement ? 'Replace' : 'Upload'} the portal's agreement PDF<input type="file" id="coNma" accept=".pdf" hidden></label>
        </div></div>
      </div>

      <div class="card" id="coForm"><div class="ch"><h3>What was installed</h3><span class="spacer"></span>
        <span class="hint">${g.serial_count} serial number${g.serial_count === 1 ? '' : 's'} entered</span>
        <button class="btn sm pri" id="coSave"${can('operator') ? '' : ' disabled'}>Save</button></div>
        <div class="cb">${groups.map(gr => `<div class="lab" style="margin:6px 0 8px">${esc(gr)}</div><div class="cofields">
          ${g.fields.filter(f => f.group === gr).map(f => `<div class="field${f.key === 'module_serials' ? ' wide' : ''}"><label>${esc(f.label)}</label>${input(f)}</div>`).join('')}</div>`).join('')}</div></div>
    </div>
  </div></div>`;
};

/* The customer's signature from a photo: a crop box with four corner dots joined by lines. Drag a corner to
   resize it, drag inside it to move it, zoom with the slider. crop() returns the boxed part as a PNG. */
function signCrop(img) {
  // at zoom 1 the whole photo fits the dialog, so all four dots can be reached; zooming in scrolls
  const cv = $('#scCanvas'), ctx = cv.getContext('2d'), fit = Math.min(1, (cv.parentElement.clientWidth - 2) / img.width);
  let z = 1, drag = null;
  const b = { x0: img.width * .08, y0: img.height * .25, x1: img.width * .92, y1: img.height * .75 };
  const pts = () => [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]];
  const draw = () => {
    const s = fit * z; cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
    const [x0, y0, x1, y1] = [b.x0 * s, b.y0 * s, b.x1 * s, b.y1 * s];
    ctx.fillStyle = 'rgba(0,0,0,.45)';   // shade what is cut away
    ctx.fillRect(0, 0, cv.width, y0); ctx.fillRect(0, y1, cv.width, cv.height - y1); ctx.fillRect(0, y0, x0, y1 - y0); ctx.fillRect(x1, y0, cv.width - x1, y1 - y0);
    ctx.strokeStyle = '#2f80ed'; ctx.lineWidth = 2; ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.fillStyle = '#fff';
    pts().forEach(([x, y]) => { ctx.beginPath(); ctx.arc(x * s, y * s, 8, 0, 7); ctx.fill(); ctx.stroke(); });
  };
  const at = e => { const r = cv.getBoundingClientRect(), s = fit * z; return [(e.clientX - r.left) / s, (e.clientY - r.top) / s]; };
  const clamp = () => {
    [b.x0, b.x1] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1)]; [b.y0, b.y1] = [Math.min(b.y0, b.y1), Math.max(b.y0, b.y1)];
    b.x0 = Math.max(0, b.x0); b.y0 = Math.max(0, b.y0); b.x1 = Math.min(img.width, b.x1); b.y1 = Math.min(img.height, b.y1);
  };
  cv.onpointerdown = e => {
    const [x, y] = at(e), near = 14 / (fit * z), i = pts().findIndex(([px, py]) => Math.hypot(px - x, py - y) < near);
    if (i >= 0) drag = { corner: i };
    else if (x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1) drag = { from: [x, y] };
    if (drag) cv.setPointerCapture(e.pointerId);
  };
  cv.onpointermove = e => {
    if (!drag) return;
    const [x, y] = at(e);
    if (drag.corner !== undefined) {
      if (drag.corner === 0 || drag.corner === 3) b.x0 = x; else b.x1 = x;
      if (drag.corner < 2) b.y0 = y; else b.y1 = y;
    } else {
      const dx = Math.max(-b.x0, Math.min(img.width - b.x1, x - drag.from[0])), dy = Math.max(-b.y0, Math.min(img.height - b.y1, y - drag.from[1]));
      b.x0 += dx; b.x1 += dx; b.y0 += dy; b.y1 += dy; drag.from = [x, y];
    }
    draw();
  };
  cv.onpointerup = cv.onpointercancel = () => { drag = null; clamp(); draw(); };
  draw();
  return {
    zoom: v => { z = v; draw(); },
    box: () => ({ ...b }),
    crop: () => {
      clamp();
      const w = b.x1 - b.x0, h = b.y1 - b.y0, k = Math.min(1, 900 / w, 400 / h), out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(w * k)); out.height = Math.max(1, Math.round(h * k));
      out.getContext('2d').drawImage(img, b.x0, b.y0, w, h, 0, 0, out.width, out.height);
      return out.toDataURL('image/png');
    }
  };
}
async function regSaveSign(image) {
  try {
    S.regData = await api(`/registration/${S.regCid}/signature`, { method: 'POST', body: { image } });
    (S.regOpen ||= {}).regDetails = true; closeModal(); render(); toast("Signature saved. It goes on the agreement's Sign line.");
  } catch (err) { toast(err.message, true); }
}

function signPad(canvas) {
  const ctx = canvas.getContext('2d'), k = devicePixelRatio || 1, r = canvas.getBoundingClientRect();
  canvas.width = r.width * k; canvas.height = r.height * k; ctx.scale(k, k);
  ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.strokeStyle = '#0A1A3A';
  let last = null; const at = e => { const b = canvas.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  canvas.onpointerdown = e => { canvas.setPointerCapture(e.pointerId); last = at(e); };
  canvas.onpointermove = e => { if (!last) return; const p = at(e); ctx.beginPath(); ctx.moveTo(...last); ctx.lineTo(...p); ctx.stroke(); last = p; };
  canvas.onpointerup = canvas.onpointercancel = () => { last = null; };
  return { clear: () => ctx.clearRect(0, 0, canvas.width, canvas.height), url: () => canvas.toDataURL('image/png') };
}

async function coUpload(kind, file) {
  const fd = new FormData(); fd.append('file', file);
  try {
    const r = await fetch(`/api/closeout/${S.coCid}/${kind}`, { method: 'POST', body: fd });
    const j = await r.json(); if (!r.ok) throw new Error(j.detail || r.statusText);
    toast(kind === 'photo' ? `Photo saved. GPS ${j.lat}, ${j.lng}` : `${kind === 'datasheet' ? 'Datasheet' : 'Net Metering Agreement'} saved at ${Math.round(j.bytes / 1024)} KB`);
    await loadCo();
  } catch (err) { toast(err.message, true); }
}

async function coAct(act) {
  if (act === 'fix') { $('#coForm').scrollIntoView({ behavior: 'smooth' }); return; }
  if (act === 'upload') { window.open((S.coData && S.coData.portals && S.coData.portals.msedcl) || MSEDCL_URL, '_blank'); toast('On the upload page, press "Attach" in the Solara panel, check, then Upload.'); return; }
  if (act === 'vsig') {
    modal('Company signature', 'Drawn once by the authorised signatory. It goes on the vendor line of every document.',
      `<div class="field"><label for="vsName">Name of signatory</label><input type="text" id="vsName" value="${esc(S.me.name)}"></div>
       <canvas class="pad" id="vsPad"></canvas>`,
      '<button class="btn" data-close>Cancel</button><button class="btn" id="vsClear">Clear</button><button class="btn go" id="vsSave">Save signature</button>');
    S.pad = signPad($('#vsPad')); return;
  }
  if (act === 'build') {
    toast('Generating the documents…');
    try {
      const out = await api(`/closeout/${S.coCid}/build`, { method: 'POST' });
      const made = out.filter(x => x.bytes);
      toast(`${made.length} documents made, largest ${Math.round(Math.max(...made.map(x => x.bytes)) / 1024)} KB`);
      await loadCo();
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (act === 'sign') {
    try {
      const s = await api(`/closeout/${S.coCid}/sign`, { method: 'POST', body: {} });
      modal('Send to the customer', `${s.docs.length} document(s). The link works for 7 days and only after the customer enters the last 4 digits of their consumer number.`,
        `<div class="field"><label>Link</label><input type="text" readonly value="${esc(s.url)}" id="signUrl"></div>${LOCAL_WARN(s)}
         <div class="hint">At the site? Open it on your phone and hand it to the customer.</div>`,
        `<button class="btn" data-close>Close</button><button class="btn" id="signCopy">Copy link</button>
         <a class="btn" href="${esc(s.url)}" target="_blank" rel="noopener">Customer is here: open</a>
         ${s.whatsapp ? `<a class="btn go" href="${esc(s.whatsapp)}" target="_blank" rel="noopener">Send on WhatsApp</a>` : ''}`);
      await loadCo();
    } catch (err) { toast(err.message, true); }
  }
}

/* ------------------------------ the board (milestone 3), shown under Today ------------------------------ */
const thisMonth = () => new Date().toISOString().slice(0, 7);

function stageDots(row, stages) {
  return `<span class="dots" title="${esc(row.stage_name)}">${stages.map((s, i) =>
    `<i class="${i < row.index ? 'done' : i === row.index ? 'current' : ''}" title="${esc(s.name)}"></i>`).join('')}</span>`;
}

function boardCard() {
  const b = S.board;
  if (!b) return '';
  return `<div class="card raise" id="board"><div class="ch"><h3>Every customer, by portal stage</h3><span class="spacer"></span>
    <span class="hint">the portal's own ten stages; the co-pilot reads the status when you open My Application</span></div>
    <div class="tscroll"><table><thead><tr><th>Ref</th><th>Customer</th><th>Stage</th><th></th><th>Portal says</th><th>Loan · DCR · MSEDCL</th><th>Next in Solara</th><th></th></tr></thead>
    <tbody>${b.rows.map(r => `<tr${r.problems.length ? ' data-sev="warn"' : ''}><td class="mono sub">${esc(r.id)}</td>
      <td><div class="who2">${esc(r.name)}</div><div class="sub mono">${esc(r.application_no || 'not registered')}</div></td>
      <td>${stageDots(r, b.stages)}</td><td><span class="pill ${r.paused ? 'idle' : 'live'}">${r.paused ? 'Paused' : esc(r.stage_name)}</span></td>
      <td class="sub">${r.portal_status ? `${esc(r.portal_status)}<div style="font-size:10.5px">seen ${esc(r.portal_seen.slice(5, 16).replace('T', ' '))}</div>` : '—'}
        ${r.problems.map(p => `<div style="color:var(--bad);font-size:11px">${esc(p)}</div>`).join('')}</td>
      <td class="sub" data-others>${[['Loan', r.others.loan], ['DCR', r.others.dcr], ['MSEDCL', r.others.msedcl]].filter(x => x[1])
        .map(([k, v]) => `<div><b>${k}</b> ${esc(v)}</div>`).join('') || '—'}</td>
      <td class="sub">${esc(r.next.label)}</td>
      <td><button class="btn sm" data-goto="${r.application_no ? 'inst' : 'reg'}" data-cid="${esc(r.id)}">Open</button></td></tr>`).join('')}</tbody></table></div></div>`;
}

/* ------------------------------ installation (milestone 2) ------------------------------ */
async function loadInst(cid) {
  const still = latest('inst');
  if (cid) S.instCid = cid;
  const list = await api('/filing');
  const id = S.instCid && list.some(x => x.id === S.instCid) ? S.instCid : list[0] && list[0].id;
  const data = id ? await api('/filing/' + id) : null;
  if (!still()) return;
  S.inst = list; S.instCid = id; S.instData = data;
  if (S.view === 'inst') render();
}

const SR_STATE = { read: ['warn', 'to confirm'], confirmed: ['ok', 'confirmed'], clash: ['bad', 'repeat'], unread: ['bad', 'not readable'], repeat: ['idle', 'repeat photo'] };
const STEP_OPEN = { sfr: 'pmsg_apps', installation: 'pmsg_apps', dcr: 'dcr', loan: 'jansamarth', msedcl: 'msedcl' };

VIEWS.inst = () => {
  const list = S.inst || [], g = S.instData;
  const top = `<div class="kpis">
    <div class="kpi"><div class="k">After the agreement</div><div class="v num">${list.filter(x => x.done < x.total).length}</div><div class="d">customers with filing left</div></div>
    <div class="kpi"><div class="k">On site now</div><div class="v num">${list.filter(x => ['field', 'wait_field', 'serials'].includes(x.next.act)).length}</div><div class="d">photos and serials coming in</div></div>
    <div class="kpi"><div class="k">Waiting for the dealer</div><div class="v num">${list.filter(x => x.next.act === 'dealer').length}</div><div class="d">DCR panels not transferred</div></div>
    <div class="kpi"><div class="k">Milestone 2 done</div><div class="v num">${list.filter(x => x.done === x.total).length}</div><div class="d">six documents on MSEDCL</div></div></div>`;
  const left = `<div class="card"><div class="ch"><h3>Customers</h3></div>
    ${list.length > 1 ? LSEARCH() : ''}
    <div class="colist">${list.length ? list.map(x => `<button data-inst="${x.id}" aria-current="${x.id === S.instCid}">
      <div class="row" style="justify-content:space-between"><b>${esc(x.name)}</b><span class="mono sub">${x.id}</span></div>
      <div><span class="pill ${x.paused ? 'idle' : x.done === x.total ? 'ok' : ['dealer', 'wait_field', 'ask_accept'].includes(x.next.act) ? 'info' : 'warn'}">${x.paused ? 'Paused' : x.done === x.total ? 'Done' : esc(x.next.label)}</span>
      <span class="sub">${x.done}/${x.total}</span></div></button>`).join('') : EMPTY('No installations yet', 'A customer comes here once their agreement is on PM Surya Ghar.', '<button class="btn sm" data-view="reg">Go to Registration</button>')}</div></div>`;
  if (!g) return `<div class="grid" style="gap:14px">${top}<div class="cowrap">${left}${list.length ? SKEL() : '<div></div>'}</div></div>`;
  const c = g.customer, d = g.data, op = can('operator') ? '' : ' disabled', fs = g.field;
  const input = f => {
    const v = d[f.key] || '';
    if (g.choices[f.key]) return `<select data-i="${f.key}"${op}><option value=""></option>${g.choices[f.key].map(o => `<option${v === o ? ' selected' : ''}>${o}</option>`).join('')}</select>`;
    return `<input type="${f.key.endsWith('_date') ? 'date' : 'text'}" data-i="${f.key}" value="${esc(v)}"${op}>`;
  };
  const group = (title, keys, extra) => `<div class="card" data-form="${esc(title)}"><div class="ch"><h3>${title}</h3><span class="spacer"></span>
    <button class="btn sm pri" data-isave${op}>Save</button></div><div class="cb">${extra || ''}<div class="cofields">${g.fields.filter(f => keys.includes(f.key))
      .map(f => `<div class="field"><label>${esc(f.label)}</label>${input(f)}</div>`).join('')}</div></div></div>`;
  const receipt = step => g.receipts.find(r => r.step === step);
  const t = g.times;
  const when = k => t[k] ? esc(t[k].slice(5, 16).replace('T', ' ')) : '';
  const mins = s => s == null ? '' : `${Math.floor(s / 60)} min ${s % 60} s`;
  const steps = g.steps.map((s, i) => `<div class="${s.done ? 'done' : ''}">${s.done ? '&#10003;' : i + 1}. ${esc(s.label)}</div>`).join('');
  const portal = STEP_OPEN[g.next.act];
  return `<div class="grid" style="gap:14px">${top}<div class="cowrap">${left}
  <div class="grid" style="gap:12px">
    <div class="card raise"><div class="ch"><div><h3>${esc(c.name)}</h3>
      <div class="sub mono">${c.id} · ${esc(c.application_no || '—')} · consumer ${esc(c.consumer_no || '—')} · ${c.kw || '—'} kW${g.loan ? ' · loan' : ''}</div></div>
      <span class="spacer"></span>
      <button class="btn ${g.next.act && !g.paused ? 'go' : ''}" id="instNext" data-act="${g.next.act}"${g.next.act && !g.paused && (g.next.act === 'vsig' || can('operator')) ? '' : ' disabled'}>${esc(g.paused ? 'Paused' : g.next.label)}</button></div>
      <div class="cb" style="display:grid;gap:10px">
        <div class="costeps" style="grid-template-columns:repeat(${g.steps.length},minmax(0,1fr))">${steps}</div>
        ${g.backlog ? '<div class="hint">Filed on the portals before Solara: only the MSEDCL close-out is left.</div>' : ''}
        ${g.paused ? `<div class="fu warn"><span class="pill warn">paused</span><div>${esc(g.paused.reason)} <span class="sub">· ${esc(g.paused.by)}, ${esc((g.paused.at || '').slice(5, 16).replace('T', ' '))}</span></div></div>` : ''}
        <div class="controls">
          ${portal ? `<a class="btn sm" href="${esc(g.portals[portal])}" target="_blank" rel="noopener">Open ${portal === 'pmsg_apps' ? 'My Application' : portal === 'dcr' ? 'DCR portal' : portal === 'jansamarth' ? 'Jan Samarth' : 'MSEDCL'}</a>` : ''}
          ${g.paused ? `<button class="btn sm" id="instResume"${op}>Resume</button>` : `<button class="btn sm" id="instPause"${op}>Pause</button>`}
          <button class="btn sm" id="instReview">Review what will be filed</button>
          <button class="btn sm" id="instRetry"${op}>Retry a step</button>
          ${can('supervisor') ? `<button class="btn sm danger" data-delcust="${esc(c.id)}" data-delname="${esc(c.name)}">Delete this customer</button>` : ''}
          <a class="btn sm" href="#" data-goto="closeout" data-cid="${esc(c.id)}">Close-out documents</a></div>
        ${g.post_install_seconds != null ? `<div class="hint">Post-installation (first field photo to all six on MSEDCL): <b class="mono">${mins(g.post_install_seconds)}</b></div>` : t.field_at ? `<div class="hint">Post-installation clock started ${when('field_at')}</div>` : ''}
        ${g.checks.length ? g.checks.map(x => `<div class="fu ${x.sev === 'bad' ? 'bad' : 'warn'}"><span class="pill ${x.sev === 'bad' ? 'bad' : 'warn'}">${x.sev === 'bad' ? 'fix' : 'check'}</span><div>${esc(x.text)}</div></div>`).join('') : ''}
      </div></div>

    <div class="card"><div class="ch"><h3>On the national portal</h3><span class="spacer"></span>
      <span class="hint">${g.timeline.portal ? `portal said “${esc(g.timeline.portal.status)}” on ${esc(g.timeline.portal.seen_at.slice(5, 16).replace('T', ' '))}` : 'open My Application once and the co-pilot reads the status'}</span></div>
      <div class="cb"><div class="tline">${g.timeline.stages.map(s => `<div class="${s.state}">${esc(s.name)}<small>${esc(s.who)}${/^\d{4}-/.test(s.at || '') ? ' · ' + esc(s.at.slice(8, 10) + '/' + s.at.slice(5, 7)) : s.at ? ' · ' + esc(s.at) : ''}</small></div>`).join('')}</div>
      ${g.timeline.problems.map(p => `<div class="fu bad" style="margin-top:8px"><span class="pill bad">check</span><div>${esc(p)}</div></div>`).join('')}</div></div>

    ${group('Site visit and feasibility report', ['location_type', 'roof_load_ok', 'shadow_free', 'roof_area', 'site_visited', 'visitor_name', 'visitor_phone', 'loan', 'loan_bank'],
      `<div class="hint" style="margin-bottom:8px">Filed on PM Surya Ghar with the quotation (made from the cost in the agreement) and the pre-installation roof photo${g.documents.some(x => x.kind === 'roof') ? ' (on file)' : ' (<b>not uploaded yet</b>: Registration → Roof photo)'}.</div>`)}

    <div class="card" id="instField"><div class="ch"><h3>From the site</h3><span class="spacer"></span>
      <span class="hint">${fs.modules_confirmed}${fs.module_count ? ' of ' + fs.module_count : ''} panels confirmed${fs.inverter ? ' · inverter ' + esc(fs.inverter) : ''}</span>
      <button class="btn sm" id="instLink"${op}>${fs.link_open ? 'Send the link again' : 'Send field team the link'}</button>
      ${fs.to_confirm ? `<button class="btn sm go" id="instConfirmAll"${op}>Confirm all barcode reads</button>` : ''}</div>
      <div class="cb" style="display:grid;gap:10px">
        <div class="row" style="gap:12px">${fs.site_photo ? `<img src="/api/closeout/${c.id}/photo.jpg?v=${encodeURIComponent(d.lat)}" alt="Installed system" style="width:150px;height:96px;object-fit:cover;border-radius:var(--r)">
          <div class="sub">GPS ${esc(d.lat)}, ${esc(d.lng)}<br>${esc(fs.photo_source || '')}</div>` : '<div class="hint">No site photo yet. The field team takes it on the link, with location on.</div>'}</div>
        <div class="serials">${fs.reads.length ? fs.reads.map(r => `<div class="sr" data-sr="${r.id}">
          <img src="/api/field/${c.id}/photo/${r.id}.jpg" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
          <div style="min-width:0"><div class="mono">${esc(r.serial || '—')} <span class="sub">${esc(r.kind)}</span></div>
            <div class="sub"><span class="pill ${(SR_STATE[r.status] || SR_STATE.read)[0]}">${(SR_STATE[r.status] || SR_STATE.read)[1]}</span> ${esc(r.source || '')}${r.note ? ' · ' + esc(r.note) : ''}</div></div>
          <div class="row" style="gap:5px">${r.status !== 'confirmed' ? `<input type="text" data-srfix="${r.id}" value="${esc(r.serial || '')}" placeholder="type as on the label" class="mono" style="width:calc(24ch + 28px);max-width:100%"${op}>
            <button class="btn sm go" data-srdo="confirm" data-srid="${r.id}"${op}>Confirm</button>` : ''}
            <button class="btn sm" data-srdo="reject" data-srid="${r.id}"${op}>Remove</button></div></div>`).join('')
          : '<div class="hint">Serial numbers appear here as the field team photographs each panel label. Every one is confirmed against its photo before it reaches a document.</div>'}</div>
      </div></div>

    ${group('Installation details', ['dcr_cert_no', 'dcr_app_no', 'dcr_email', 'dcr_pin', 'invoice_no', 'invoice_date', 'dcr_remarks', 'module_make', 'almm_model', 'module_wp', 'module_count', 'phase', 'inverter_make', 'inverter_kw', 'inverter_qty', 'protection_checks', 'lightning_arrester', 'earth_ohm', 'earthing_count'])}

    <div class="card" id="instPanels" data-cid="${esc(c.id)}"><div class="ch"><h3>Panel QR codes</h3><span class="spacer"></span>
      <span class="pill info">${esc(c.name)} · ${esc(c.id)}</span></div>
      <div class="cb" style="display:grid;gap:10px">
        <div class="field"><label for="instPanelFiles">Photos of ${esc((c.name || '').split(' ')[0] || 'this customer')}’s panels with their QR codes (any number; each photo may show many panels)</label>
          <input type="file" id="instPanelFiles" accept="image/*" multiple${op}>
          <div class="hint" id="instPanelMsg" role="status">${S.panelBusy ? esc(S.panelBusy) : 'Every QR code is read and added to this customer’s panel serial numbers. Where a QR cannot be read, the AI reads the printed panel number as a backup and you check it. The Excel for the portal is saved with them.'}</div></div>
        <div class="row" style="gap:10px;align-items:center"><span class="sub">${fs.modules_confirmed || 0}${fs.module_count ? ' of ' + fs.module_count : ''} panel number(s) confirmed for ${esc(c.name)}${fs.to_confirm ? ` · <b>${fs.to_confirm} to check</b> (under From the site)` : ''}</span>
          ${(fs.modules_confirmed || d.module_serials) ? `<a class="btn sm go" href="/api/filing/${c.id}/dcr.xlsx">Excel of panel numbers (saved)</a>` : ''}</div>
        ${fs.reads.filter(r => r.kind === 'module' && r.status === 'confirmed').length ? `<details><summary class="sub" style="cursor:pointer">Show the panel numbers</summary>
          <div class="mono" style="max-height:240px;overflow:auto;margin-top:6px;columns:2">${fs.reads.filter(r => r.kind === 'module' && r.status === 'confirmed').map(r => esc(r.serial)).join('<br>')}</div></details>` : ''}
      </div></div>

    <div class="card" id="instInverter" data-cid="${esc(c.id)}"><div class="ch"><h3>Inverter photo</h3><span class="spacer"></span>
      <span class="pill info">${esc(c.name)} · ${esc(c.id)}</span></div>
      <div class="cb" style="display:grid;gap:10px">
        <div class="field"><label for="instInvFiles">Photos of the inverter's label (one per inverter; the QR code is its serial number)</label>
          <input type="file" id="instInvFiles" accept="image/*" multiple${op}>
          <div class="hint" role="status">${S.invBusy ? esc(S.invBusy) : 'The AI reads the company, the rating in kVA and the phase; the QR text is the serial number. They fill the boxes under Installation details (what you typed there is kept).'}</div></div>
        <div class="sub">${esc(d.inverter_make || '—')} · ${esc(d.inverter_kw || '—')} kVA · ${esc(d.phase || 'phase not set')} · ${esc(d.inverter_qty || '0')} inverter(s)${d.inverter_serial ? ' · serial ' + esc(d.inverter_serial) : ''}</div>
      </div></div>

    <div class="card"><div class="ch"><h3>Receipts</h3><span class="spacer"></span><span class="hint">the portal page, saved when each filing is marked done</span></div>
      <div class="cb" style="display:grid;gap:6px">${['sfr', 'loan', 'dcr', 'installation', 'agreement_uploaded'].filter(s => s !== 'loan' || g.loan).map(s => {
        const r = receipt(s);
        return `<div class="row" style="justify-content:space-between"><span>${esc({ sfr: 'Site feasibility report', loan: 'Loan application', dcr: 'DCR certificate', installation: 'Installation', agreement_uploaded: 'Agreement upload' }[s])}
          <span class="sub">${r ? esc(r.at.slice(5, 16).replace('T', ' ')) + ' · ' + Math.round(r.bytes / 1024) + ' KB' : ''}</span></span>
          <span class="row" style="gap:6px">${r ? `<a class="btn sm" href="/files/receipt/${c.id}/${s}" target="_blank">View</a>` : '<span class="pill idle">none yet</span>'}
          <label class="btn sm">Add by hand<input type="file" data-receipt="${s}" accept=".pdf,image/*" hidden${op}></label></span></div>`; }).join('')}
        ${g.documents.some(x => x.kind === 'loan_approval') ? `<div class="row" style="justify-content:space-between"><span>Loan in-principle approval letter</span><a class="btn sm" href="/files/receipt/${c.id}/loan_approval" target="_blank">View</a></div>` : ''}
      </div></div>
  </div></div></div>`;
};

async function instPanels(files) {
  const list = [...files], CHUNK = 10, cid = S.instCid; let found = 0, added = 0, ai = 0, none = [];
  for (let i = 0; i < list.length; i += CHUNK) {
    const part = list.slice(i, i + CHUNK);
    S.panelBusy = `Reading photos ${i + 1} to ${Math.min(i + CHUNK, list.length)} of ${list.length}…`; render();
    const fd = new FormData(); part.forEach(f => fd.append('files', f, f.name));
    try {
      const r = await fetch(`/api/filing/${cid}/panels`, { method: 'POST', body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || r.statusText);
      d.panel_report.forEach(x => { found += x.found; added += x.added; ai += x.ai || 0; if (!x.found) none.push(x.file); });
      S.instData = d;
    } catch (err) { toast(`Could not read ${part.map(f => f.name).join(', ')}: ${err.message}`, true); none.push(...part.map(f => f.name)); }
  }
  S.panelBusy = ''; try { S.inst = await api('/filing'); } catch (e) { /* the list refreshes next time */ }
  render();
  toast(`${list.length} photo(s): ${found} panel number(s) read, ${added} new${ai ? `, ${ai} read by the model from the printed number (check them under From the site)` : ''}${none.length ? `; no code found in ${none.slice(0, 3).join(', ')}${none.length > 3 ? '…' : ''}` : ''}`, !!none.length && !added);
}
document.addEventListener('change', e => { if (e.target.id === 'instPanelFiles' && e.target.files.length) instPanels(e.target.files); });
async function instInverter(files) {
  const list = [...files], cid = S.instCid, fd = new FormData(); list.forEach(f => fd.append('files', f, f.name));
  S.invBusy = `Reading ${list.length} photo(s)…`; render();
  try {
    const r = await fetch(`/api/filing/${cid}/inverter`, { method: 'POST', body: fd });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.detail || r.statusText);
    S.instData = d; S.inst = await api('/filing');
    const bad = (d.inverter_report || []).filter(x => !x.serial);
    toast(`${list.length} photo(s) read: ${(d.inverter_report || []).filter(x => x.serial).length} serial(s)${bad.length ? `; no serial in ${bad.map(x => x.file).slice(0, 3).join(', ')}` : ''}`, bad.length === list.length);
  } catch (err) { toast(`Could not read the inverter photo: ${err.message}`, true); }
  S.invBusy = ''; render();
}
document.addEventListener('change', e => { if (e.target.id === 'instInvFiles' && e.target.files.length) instInverter(e.target.files); });
async function instPost(path, body) {
  try { S.instData = await api(`/filing/${S.instCid}${path}`, { method: 'POST', body: body || {} }); S.inst = await api('/filing'); render(); return true; }
  catch (err) { toast(err.message, true); return false; }
}

async function instReview(force) {
  const g = S.instData, step = force || { sfr: 'sfr', loan: 'loan', dcr: 'dcr', installation: 'installation', details: g.steps.find(x => !x.done)?.key }[g.next.act];
  const pick = ['registration', 'sfr', 'loan', 'dcr', 'installation'].includes(step) ? step : 'installation';
  const r = await api(`/filing/${S.instCid}/review?step=${pick}`);
  modal(`Review: ${r.title}`, 'Exactly what the co-pilot puts on this portal form. Blank lines are left for you, or add them here first.',
    `<div class="field"><label>Form</label><select id="revStep">${['sfr', 'loan', 'dcr', 'installation', 'registration'].map(s => `<option value="${s}"${s === pick ? ' selected' : ''}>${esc({ sfr: 'Site feasibility report', loan: 'Jan Samarth basic details', dcr: 'DCR certificate', installation: 'Installation (5 steps)', registration: 'Registration' }[s])}</option>`).join('')}</select></div>
     <div class="sumgrid">${r.rows.map(x => `<div><div class="k">${esc(x.label)}</div><div class="v" style="font-size:12.5px;font-family:var(--font-ui);font-weight:500;line-height:1.35;white-space:pre-line;${x.value ? '' : 'color:var(--warn)'}">${esc(x.value || 'blank')}</div></div>`).join('')}</div>
     ${r.files.length ? `<div class="hint" style="margin-top:10px">Files: ${r.files.map(f => `${esc(f.title)} ${f.ready ? '&#10003;' : '<b style="color:var(--warn)">missing</b>'}`).join(' · ')}</div>` : ''}
     <div class="hint" style="margin-top:8px">${r.approval ? (r.approval.current ? `Approved by ${esc(r.approval.by)} on ${esc(r.approval.at.slice(5, 16).replace('T', ' '))}.` : `Approved by ${esc(r.approval.by)}, but the values changed since.`) : 'Not approved yet.'}</div>`,
    `<button class="btn" data-close>Close</button><button class="btn go" id="revApprove" data-step="${pick}"${r.missing.length || !can('supervisor') ? ' disabled' : ''}>${r.missing.length ? 'Fill the blanks to approve' : 'Approve these values'}</button>`);
}

async function instAct(act) {
  const g = S.instData;
  const go = sel => { const el = $(sel); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); return el; };
  if (act === 'details' || act === 'roof') {
    const el = (/number of panels/.test(g.next.label) && $('[data-i="module_count"]')) || $$('[data-i]').find(i => !i.value);
    if (act === 'roof') { S.view = 'reg'; await loadReg(g.customer.id); toast('Upload the pre-installation roof photo under Documents.'); return; }
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.focus(); } return;
  }
  if (act === 'vsig') return coAct('vsig');
  if (act === 'field' || act === 'wait_field') return $('#instLink').click();
  if (act === 'serials') { go('#instField'); return; }
  if (act === 'sfr' || act === 'installation') { window.open(g.portals.pmsg_apps, '_blank'); toast(act === 'sfr' ? 'My Application → Action → Site Feasibility Report. In the Solara panel press Fill, check, Submit, then "mark filed".' : 'My Application → Submit Installation. Press Fill on each of the 5 steps; you press Save & Next and Final Submit.'); return; }
  if (act === 'dcr') { window.open(g.portals.dcr, '_blank'); toast('DCR → Sell (B2C). Press Fill in the Solara panel. The certificate number is saved when it is issued.'); return; }
  if (act === 'dealer') {
    modal('Waiting for the dealer', 'The DCR portal refused panels that the dealer has not transferred to your stock yet.',
      '<div class="hint">Call the dealer to transfer them. When they confirm, apply again; Solara clears this as soon as the certificate is issued.</div>',
      `<button class="btn" data-close>Close</button><a class="btn" href="${esc(g.portals.dcr)}" target="_blank" rel="noopener">Open DCR portal</a><button class="btn go" id="instDealerClear">Dealer has transferred them</button>`);
    return;
  }
  if (act === 'loan') { window.open(g.portals.jansamarth, '_blank'); toast('With the customer: the panel fills the basic details and address. The customer types their own Aadhaar number and OTP and picks the bank.'); return; }
  if (act === 'ask_accept') {
    const mob = (g.data.mobile || '').replace(/\D/g, '').slice(-10);
    modal('Customer accepts the installation', 'This is the customer\'s own step on their phone. Send them the three lines below.',
      `<div class="field"><label>Message</label><textarea id="acceptText" rows="5" readonly>${esc(g.accept_text)}</textarea></div>`,
      `<button class="btn" data-close>Close</button>${mob.length === 10 ? `<a class="btn" href="https://wa.me/91${mob}?text=${encodeURIComponent(g.accept_text)}" target="_blank" rel="noopener">Send on WhatsApp</a>` : ''}
       <button class="btn go" id="instAccepted">Customer has accepted</button>`);
    return;
  }
  if (act === 'closeout' || act === 'msedcl') { S.view = 'closeout'; await loadCo(g.customer.id); if (act === 'msedcl') coAct('upload'); }
}

/* ------------------------------ numbers ------------------------------ */
VIEWS.numbers = () => {
  const n = S.numbers;
  return `<div class="grid" style="gap:14px">
  <div class="kpis">
    <div class="kpi"><div class="k">Pool size</div><div class="v num">${n.length}</div>
      <div class="d">${n.filter(x => x.customer_id).length} assigned · ${n.filter(x => !x.customer_id).length} free</div></div>
    <div class="kpi"><div class="k">OTPs received</div><div class="v num">${n.reduce((a, x) => a + x.otp_count, 0)}</div>
      <div class="d">counted by the server</div></div>
    <div class="kpi"><div class="k">Expiring in 14 days</div><div class="v num">${n.filter(x => x.days_left <= 14).length}</div>
      <div class="d">reminder fires at day 7</div></div>
    <div class="kpi"><div class="k">Monthly cost</div><div class="v">&#8377;${n.length * 165}</div>
      <div class="d">&#8776;&#8377;165 per number (voice+SMS pack) · 90-day retention</div></div>
  </div>
  <div class="card raise"><div class="ch"><h3>Dedicated number pool</h3><span class="spacer"></span>
    <span class="hint">One number per registration, held exclusively for 90 days.</span></div>
    <div class="tscroll"><table>
      <thead><tr><th>Number</th><th>Retention</th><th>Assigned to</th><th>OTPs</th><th>Inbox</th>
        <th>State</th><th></th></tr></thead>
      <tbody>${n.map(x => {
    const cust = S.customers.find(c => c.id === x.customer_id);
    const pct = Math.min(1, x.days_left / 90), circ = 2 * Math.PI * 14;
    const col = x.days_left <= 14 ? 'var(--bad)' : x.days_left <= 30 ? 'var(--warn)' : 'var(--teal)';
    return `<tr${x.days_left <= 14 ? ' data-sev="warn"' : ''}>
      <td class="mono">${esc(x.msisdn)}</td>
      <td><div class="row" style="gap:8px"><div class="ring">
        <svg width="34" height="34" aria-hidden="true"><circle cx="17" cy="17" r="14" fill="none" stroke="var(--line)" stroke-width="3"/>
        <circle cx="17" cy="17" r="14" fill="none" stroke="${col}" stroke-width="3" stroke-linecap="round"
          stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${(circ * (1 - pct)).toFixed(1)}"/></svg>
        <span>${x.days_left}</span></div><span class="sub">days</span></div></td>
      <td>${cust ? `<div class="who2">${esc(cust.name)}</div><div class="sub mono">${cust.id}</div>` : '<span class="sub">unassigned</span>'}</td>
      <td class="mono">${x.otp_count}</td>
      <td><button class="btn sm" data-inbox="${x.id}">Open${x.unread ? ` (${x.unread})` : ''}</button></td>
      <td><span class="pill ${x.status === 'free' ? 'idle' : x.status === 'expiring' ? 'bad' : 'ok'}">${esc(x.status)}</span></td>
      <td><div class="row" style="gap:6px">
        <button class="btn sm" data-otptest="${x.id}"${can('operator') ? '' : ' disabled'}>Test OTP</button>
        ${x.customer_id ? `<button class="btn sm danger" data-release="${x.id}"${can('operator') ? '' : ' disabled'}>Release</button>`
        : `<button class="btn sm" data-assign="${x.id}"${can('operator') ? '' : ' disabled'}>Assign</button>`}
      </div></td></tr>`; }).join('')}</tbody></table></div></div></div>`;
};

/* ------------------------------ calls ------------------------------ */
VIEWS.calls = () => {
  const c = S.calls[S.callSel] || S.calls[0];
  if (!c) return '<div class="card"><div class="cb hint">No calls recorded.</div></div>';
  return `<div class="callwrap">
  <div class="card"><div class="ch"><h3>Call log</h3></div>
    <div>${S.calls.map((x, i) => `<button class="cl" data-call="${i}" aria-current="${i === S.callSel}">
      <div class="row" style="justify-content:space-between"><span class="who2">${esc(x.customer_id)}</span>
        <span class="mono sub">${esc(x.duration)}</span></div>
      <div class="sub">${esc(x.goal)}</div>
      <div class="row" style="gap:6px;margin-top:3px">
        <span class="pill ${x.outcome.includes('Escalated') ? 'bad' : 'ok'}">${esc(x.outcome)}</span>
        <span class="pill idle">${esc(x.lang)}</span><span class="sub mono">${esc(x.when_label)}</span></div>
    </button>`).join('')}</div>
    <div class="cb" style="border-top:1px solid var(--line-soft)">
      <div class="lab">Voice coverage</div>
      <div class="row" style="margin-top:6px">${['Marathi', 'Hindi', 'English'].map(l => `<span class="pill info">${l}</span>`).join('')}</div>
      <div class="hint" style="margin-top:9px">These are recorded sample calls stored in the database.
        Live telephony needs a provider account and is quoted separately.</div>
    </div></div>
  <div class="card raise"><div class="ch"><h3>${esc(c.id)}</h3><span class="spacer"></span>
    <button class="btn sm" id="replay">Replay</button>
    <button class="btn sm" id="togglemr" aria-pressed="${S.showEn}">${S.showEn ? 'Hide English' : 'Show English'}</button></div>
    <div class="cb">
      <div class="sumgrid" style="margin-bottom:12px">
        <div><div class="k">Objective</div><div class="v" style="font-size:12.5px;font-family:var(--font-ui);font-weight:500;line-height:1.35">${esc(c.goal)}</div></div>
        <div><div class="k">Language</div><div class="v">${esc(c.lang)}</div></div>
        <div><div class="k">Duration</div><div class="v mono">${esc(c.duration)}</div></div>
        <div><div class="k">Outcome</div><div class="v" style="font-size:12.5px;font-family:var(--font-ui);font-weight:500;line-height:1.35">${esc(c.outcome)}</div></div>
      </div>
      <div class="tr" id="tr"></div></div></div></div>`;
};
function playTranscript(animate) {
  const tr = $('#tr'); if (!tr) return;
  const c = S.calls[S.callSel]; if (!c) return;
  tr.innerHTML = '';
  c.transcript.forEach((l, i) => {
    const add = () => {
      const d = document.createElement('div');
      d.className = 'tl ' + l[0];
      d.innerHTML = `<div class="wh">${l[0] === 'agent' ? 'Agent' : esc(c.customer_id)}</div>
        <div>${esc(l[1])}</div>${S.showEn ? `<div class="en">${esc(l[2])}</div>` : ''}`;
      tr.appendChild(d); tr.scrollTop = tr.scrollHeight;
    };
    animate ? setTimeout(add, i * 620) : add();
  });
}

/* ------------------------------ audit ------------------------------ */
/* Customers registered on PM Surya Ghar before Solara: the portal's My Applications list (CSV), previewed, then brought in. */
VIEWS.import = () => {
  const p = S.imp, n = k => p ? p[k].length : 0;
  const chooser = `<label class="btn${p ? ' sm' : ' go'}">${p ? 'Choose another file' : 'Choose the CSV file'}<input type="file" id="impFile" accept=".csv,text/csv" hidden></label>`;
  const intro = `<div class="card"><div class="ch"><h3>Bring in customers already on PM Surya Ghar</h3></div><div class="cb" style="display:grid;gap:12px">
    <ol class="impsteps"><li>On PM Surya Ghar, sign in as the vendor, open <b>My Applications</b> and download the list as CSV.</li>
      <li>Choose that file here. Solara shows who it will add and what it will fill. Nothing is saved until you press Import.</li>
      <li>Open any customer afterwards to correct or add details, exactly as for customers registered through Solara.</li></ol>
    <p class="hint">Customers Solara already has keep everything typed for them; only empty details are filled. The portal hides mobile numbers, so add those on the customer’s page.</p>
    <div class="row" style="gap:10px">${chooser}${p ? `<span class="sub">${esc(S.impName || '')}</span>` : ''}</div></div></div>`;
  if (!p) return `<div class="grid" style="gap:14px">${intro}</div>`;
  const rows = (list, what) => list.map(x => `<tr><td class="mono">${esc(x.application_no)}</td><td>${esc(x.name)}</td><td>${esc(x.status)}</td>
    <td>${x.fills ? `${x.fills} detail${x.fills > 1 ? 's' : ''}` : '<span class="sub">nothing new</span>'}</td>
    <td>${p.committed && x.id ? `<button class="btn sm" data-goto="inst" data-cid="${esc(x.id)}">Open ${esc(x.id)}</button>` : `<span class="sub">${what}</span>`}</td></tr>`).join('');
  const table = (title, list, what) => list.length ? `<div class="card"><div class="ch"><h3>${title}</h3><span class="spacer"></span><span class="pill idle">${list.length}</span></div>
    <div class="tscroll"><table><thead><tr><th>Application no.</th><th>Customer</th><th>Portal says</th><th>Fills</th><th></th></tr></thead><tbody>${rows(list, what)}</tbody></table></div></div>` : '';
  const head = p.committed
    ? `<div class="fu ok"><span class="pill ok">done</span><div>Imported: <b>${n('added')}</b> new customer${n('added') === 1 ? '' : 's'} added, <b>${n('updated')}</b> already in Solara brought up to date${n('skipped') ? `, ${n('skipped')} skipped` : ''}. They are on Registration, Installation and Close-out by their stage.</div></div>`
    : `<div class="fu info" style="grid-template-columns:auto minmax(0,1fr) auto;align-items:center"><span class="pill info">preview</span><div>${p.rows} row${p.rows === 1 ? '' : 's'} in the file: <b>${n('added')}</b> new, <b>${n('updated')}</b> already in Solara${n('skipped') ? `, <b>${n('skipped')}</b> cannot be read` : ''}.</div>
      <button class="btn go" id="impGo"${n('added') + n('updated') ? '' : ' disabled'}>Import ${n('added') + n('updated')} customer${n('added') + n('updated') === 1 ? '' : 's'}</button></div>`;
  const skipped = n('skipped') ? `<div class="card"><div class="ch"><h3>Not imported</h3><span class="spacer"></span><span class="pill warn">${n('skipped')}</span></div><div class="cb" style="display:grid;gap:6px">
    ${p.skipped.map(s => `<div class="fu warn"><span class="pill warn">line ${s.line}</span><div><span class="mono">${esc(s.ref)}</span> · ${esc(s.why)}</div></div>`).join('')}</div></div>` : '';
  return `<div class="grid" style="gap:14px">${intro}${head}${skipped}${table('New customers', p.added, 'will be added')}${table('Already in Solara', p.updated, 'blanks filled')}</div>`;
};
async function impSend(commit) {
  const f = S.impFile; if (!f) return;
  const fd = new FormData(); fd.append('file', f);
  busyBar.on(commit ? 'Importing the customers.' : 'Reading the list.');
  try {
    const r = await fetch('/api/import/pmsg?commit=' + (commit ? 'true' : 'false'), { method: 'POST', body: fd }), j = await r.json();
    if (!r.ok) throw new Error(j.detail || r.statusText);
    S.imp = j; render();
    if (commit) { toast(`Imported ${j.added.length + j.updated.length} customers.`); [S.reg, S.co, S.inst] = await Promise.all([api('/registration').catch(() => S.reg), api('/closeout').catch(() => S.co), api('/filing').catch(() => S.inst)]); counters(); }
  } catch (err) { S.imp = null; render(); toast(err.message, true); }
  busyBar.off();
}

VIEWS.audit = () => `<div class="grid" style="gap:14px">
  <div class="card"><div class="ch"><h3>Append-only audit trail</h3><span class="spacer"></span>
    <span class="pill idle mono">${S.audit.length} entries</span>
    <button class="btn sm" id="xlsx">Download Excel</button></div>
    <div class="audit">${S.audit.map(a => `
      <div class="ar"><span style="color:var(--fg-faint)">${esc(a.ts.replace('T', ' ').slice(5))}</span>
        <b>${esc(a.actor)}</b><span>${esc(a.action)}${a.target ? ' · ' + esc(a.target) : ''}
        ${a.detail ? `<span style="color:var(--fg-faint)"> — ${esc(a.detail)}</span>` : ''}</span></div>`).join('')}</div></div>
  <div class="two">
    <div class="card"><div class="ch"><h3>Who can do what</h3></div><div class="cb" style="display:grid;gap:8px">
      ${[['viewer', 'Viewer', 'Read dashboards and the audit trail. Cannot start a run.'],
    ['operator', 'Operator', 'Start, pause and retry runs. Enter OTP and CAPTCHA. Correct fields.'],
    ['supervisor', 'Supervisor', 'Everything an operator can do, and the only role allowed to approve a filing.']]
    .map(([k, r, d]) => `<div style="padding:9px 11px;border:1px solid var(--line-soft);border-radius:var(--r);background:${S.me.role === k ? 'var(--panel-2)' : 'transparent'}">
      <div class="row" style="justify-content:space-between"><b>${r}</b>${S.me.role === k ? '<span class="pill live">you</span>' : ''}</div>
      <div class="sub">${d}</div></div>`).join('')}
      <div class="hint">Every one of these is checked by the API before anything happens, not by the
        screen. Try approving a filing as the operator and watch the server refuse it.</div>
    </div></div>
    <div class="card"><div class="ch"><h3>Data handling in this build</h3></div><div class="cb" style="display:grid;gap:8px">
      ${[['Documents', 'on disk under data/documents, per customer'],
    ['OTP values', 'written to the SMS table only, never to the run log'],
    ['Screenshots', 'PNG files under data/screenshots, linked to the run'],
    ['Database', 'SQLite with WAL, single file, easy to back up'],
    ['Duplicate guard', 'enforced by the portal on consumer number'],
    ['Audit', 'append-only table, written server-side on every action']]
    .map(([k, v]) => `<div class="row" style="justify-content:space-between;gap:12px">
      <span class="sub">${k}</span><span class="mono" style="font-size:11.5px;text-align:right">${v}</span></div>`).join('')}
    </div></div>
  </div></div>`;

/* ------------------------------ reports ------------------------------ */
const mins = s => s == null ? '—' : s < 60 ? `${s} s` : `${(s / 60).toFixed(1)} min`;
VIEWS.reports = () => {
  const k = S.kpi, h = S.health, sup = can('supervisor') ? '' : ' disabled';
  if (!k) return SKEL();
  const ms = `<div class="card raise" id="milestones"><div class="ch"><h3>The six milestones, measured</h3><span class="spacer"></span>
    <span class="hint">worked out from what Solara records; no stopwatch sheet</span></div>
    <div class="tscroll"><table><thead><tr><th></th><th>Milestone</th><th>Target</th><th>Now</th><th></th></tr></thead>
    <tbody>${k.milestones.map(m => `<tr data-ms="${m.key}"><td class="mono">${m.key}</td><td>${esc(m.name)}</td><td class="sub">${esc(m.target)}</td>
      <td>${esc(m.value)}${m.cases ? `<div class="sub">${m.cases.map(c => `${c.times ? '&#10003;' : '&middot;'} ${esc(c.case)}`).join('&ensp; ')}</div>` : ''}</td>
      <td><span class="pill ${m.met ? 'ok' : 'idle'}">${m.met ? 'met' : 'not yet'}</span></td></tr>`).join('')}</tbody></table></div></div>`;
  const time = `<div class="card" id="ownerTime"><div class="ch"><h3>Owner's time per customer</h3><span class="spacer"></span>
    <span class="hint">actions closer than 4 minutes are one sitting; waits for OTPs, the customer or the field are left out</span></div>
    <div class="tscroll"><table><thead><tr><th>Ref</th><th>Customer</th><th>Registration</th><th>After installation</th><th>All of it</th><th>Typed by hand</th><th>Re-filed</th></tr></thead>
    <tbody>${k.customers.map(c => `<tr><td class="mono sub">${esc(c.id)}</td><td>${esc(c.name)}</td><td>${mins(c.k1_seconds)}</td>
      <td>${mins(c.k2_seconds)}</td><td>${mins(c.total_seconds)}</td><td>${c.left_fields || '—'}</td><td>${c.refiled || '—'}</td></tr>`).join('')}</tbody></table></div></div>`;
  const care = `<div class="card" id="health"><div class="ch"><h3>Health and upkeep</h3><span class="spacer"></span>
    ${h ? `<span class="pill ${h.ok ? 'ok' : 'bad'}">${h.ok ? 'healthy' : 'needs attention'}</span>` : ''}</div>
    <div class="cb" style="display:grid;gap:6px">${h ? h.checks.map(c => `<div class="row" style="gap:10px">
      <span class="pill ${c.state === 'ok' ? 'ok' : c.state === 'warn' ? 'warn' : 'bad'}" style="min-width:70px;justify-content:center">${esc(c.key)}</span>
      <span class="sub">${esc(c.text)}</span></div>`).join('') : ''}
      <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:6px">
        <button class="btn" id="backup"${sup}>Back up now</button>
        <button class="btn" id="drill"${sup}>Restore drill</button>
        <button class="btn" id="everything"${sup}>Export everything (.zip)</button></div>
      <div class="hint">Solara backs itself up once a day. The restore drill opens the newest backup on the side and proves it would restore.
        Export everything gives all customers, documents and the audit trail as plain files.</div></div></div>`;
  const people = !S.users || S.single ? '' : `<div class="card" id="people"><div class="ch"><h3>People who can sign in</h3></div>
    <div class="cb" style="display:grid;gap:6px">${S.users.map(u => `<div class="row" style="gap:10px">
      <b style="min-width:120px">${esc(u.username)}</b><span class="sub" style="flex:1">${esc(u.name)}</span>
      <select data-urole="${esc(u.username)}">${['viewer', 'operator', 'supervisor'].map(r => `<option${r === u.role ? ' selected' : ''}>${r}</option>`).join('')}</select>
      <button class="btn sm" data-upass="${esc(u.username)}">New password</button>
      ${u.username === S.me.username ? '' : `<button class="btn sm danger" data-uremove="${esc(u.username)}">Remove</button>`}</div>`).join('')}
      <button class="btn" id="userAdd" style="justify-self:start">+ Add a person</button>
      <div class="hint">Viewer: looks only. Operator: does the daily work. Supervisor: also people, backups and exports.</div></div></div>`;
  const boss = can('supervisor'), ql = S.quoteList || { quotes: [], can_pdf: true };
  const quotesCard = `<div class="card" id="quotesCard"><div class="ch"><h3>Quotations</h3><span class="spacer"></span>
      <span class="sub">${ql.quotes.filter(q => q.file).length} on file</span></div><div class="cb" style="display:grid;gap:6px">
    ${ql.quotes.map(q => `<div class="row" style="gap:10px" data-quote="${esc(q.amount)}"><b style="min-width:110px">${rupees(q.amount)}</b>
      <span class="sub" style="flex:1">${!q.file ? 'no template yet: Solara\u2019s own layout is used' : q.own ? 'added in Solara' : 'came with Solara'}</span>
      ${boss && q.own ? `<button class="btn sm danger" data-qremove="${esc(q.amount)}">Remove</button>` : ''}</div>`).join('')}
    ${boss ? `<div class="row" style="gap:8px;flex-wrap:wrap;margin-top:6px"><input type="text" id="qAmt" placeholder="Price in Rs, e.g. 275000" inputmode="numeric" style="width:190px" aria-label="Price in rupees">
      <label class="btn">Choose the Word file<input type="file" id="qFile" accept=".docx" hidden></label><span class="sub" id="qFileName">no file chosen</span>
      <button class="btn pri" id="qAdd">Add a quotation for a new price</button></div>` : ''}
    <div class="hint">The quotations above are ready to use. Add one here only for a <b>new price</b>: one Word file, on your letterhead. Solara puts each customer\u2019s name, place and the date into it and sends it to the portal as a PDF.
      It needs a line \u201cDate : dd.mm.yyyy\u201d and a line \u201cTo,\u201d with the name and the place under it. The new price is offered at once, here and in the Chrome panel.</div>
    <div class="row" style="gap:10px;margin-top:8px;border-top:1px solid var(--line);padding-top:10px" id="agrRow"><b style="min-width:110px">Agreement</b>
      <span class="sub" style="flex:1">${ql.agreement === 'own' ? 'your draft, uploaded in Solara' : ql.agreement === 'folder' ? 'the draft in the agreement folder' : 'no draft yet: the agreement cannot be made'}</span>
      ${boss ? '<label class="btn sm">Upload the draft (PDF)<input type="file" id="agrFile" accept=".pdf" hidden></label>' : ''}</div>
    ${ql.can_pdf ? '' : '<div class="hint" style="color:var(--warn)">This computer has no Microsoft Word or LibreOffice, so a Word quotation cannot be turned into a PDF here. Install one of them, or upload each customer\u2019s quotation as a PDF on their page.</div>'}</div></div>`;
  const ai = S.ai;
  const aiCard = !ai ? '' : `<div class="card" id="aiCard"><div class="ch"><h3>Reading documents with AI</h3><span class="spacer"></span>
      <span class="pill ${ai.on ? 'ok' : 'warn'}">${ai.on ? 'on' : 'off'}</span></div><div class="cb" style="display:grid;gap:8px">
    <div id="aiState">${ai.on ? `Gemini reads bill photos, PAN cards and Aadhaar cards whose QR code cannot be read. Key ending <b class="mono">${esc(ai.tail)}</b>.`
      : 'No key yet. A bill sent as a photo, a PAN card photo, or an Aadhaar with no readable QR code is typed by hand until a key is added.'}</div>
    ${boss ? `<div class="row" style="gap:8px;flex-wrap:wrap"><input type="password" id="aiKey" placeholder="Paste the Gemini API key" autocomplete="off" style="flex:1;min-width:220px" aria-label="Gemini API key">
      <button class="btn pri" id="aiSave">${ai.has_key ? 'Replace the key' : 'Save the key'}</button>${ai.has_key ? '<button class="btn danger" id="aiRemove">Remove</button>' : ''}</div>` : ''}
    <div class="hint">The key comes from Google AI Studio. Solara checks it with Google when you save it, keeps it on this computer with the data, and never shows it again.
      An Aadhaar read in full from its QR code is never sent to Google.</div></div></div>`;
  const exportsCard = `<div class="card"><div class="ch"><h3>Exports</h3></div><div class="cb" style="display:grid;gap:9px">
      <div class="row" style="gap:9px;flex-wrap:wrap"><b>Monthly report</b><input type="month" id="month" value="${thisMonth()}" style="width:170px">
        <button class="btn pri" id="monthXlsx">Excel</button><button class="btn" id="monthPdf">PDF</button></div>
      <button class="btn" id="xlsx" data-demo>Pipeline, numbers, runs and audit (.xlsx)</button>
      <button class="btn danger" id="resetdemo" data-demo${sup}>Reset the demo environment</button></div></div>`;
  return `<div class="grid" style="gap:14px">${ms}<div class="two">${care}${exportsCard}</div>${aiCard}${quotesCard}${people}${time}
    ${S.live || !S.reports ? '' : demoReports()}</div>`;
};

const demoReports = () => {
  const r = S.reports;
  if (!r) return '<div class="card"><div class="cb hint">Loading…</div></div>';
  const holds = Object.entries(r.holds || {});
  const mx = Math.max(1, ...holds.map(h => h[1]));
  return `<div class="grid" style="gap:14px">
  <div class="kpis">
    <div class="kpi"><div class="k">Runs completed</div><div class="v num">${r.runs_done}</div>
      <div class="d">of ${r.runs_total} started${r.runs_failed ? ` · ${r.runs_failed} stopped` : ''}</div></div>
    <div class="kpi"><div class="k">Average run</div><div class="v num">${r.avg_seconds ? r.avg_seconds : '—'}<span>s</span></div>
      <div class="d">including every human pause</div></div>
    <div class="kpi"><div class="k">Filed on portals</div><div class="v num">${r.applications + (r.service_requests || 0)}</div>
      <div class="d">${r.applications} rooftop &middot; ${r.service_requests || 0} DISCOM</div></div>
    <div class="kpi"><div class="k">Fields extracted</div><div class="v num">${r.extractions}</div>
      <div class="d">${r.flagged} flagged for review</div></div>
    <div class="kpi"><div class="k">Retries</div><div class="v num">${r.retries}</div>
      <div class="d">corrections applied mid-run</div></div>
  </div>
  <div class="two">
    <div class="card"><div class="ch"><h3>Where humans were needed</h3></div>
      <div class="cb" style="display:grid;gap:2px">${holds.length ? holds.map(([k, v]) =>
    `<div class="stagebar"><div class="nm">${k}</div><div class="tk"><i style="width:${v / mx * 100}%"></i></div><div class="ct">${v}</div></div>`).join('')
    : '<div class="hint">No checkpoints yet. Run the agent once.</div>'}
      <div class="hint" style="margin-top:10px">Approval is one per filing by design. The agent never
        files without it.</div></div></div>
    <div class="card"><div class="ch"><h3>Exports</h3></div><div class="cb" style="display:grid;gap:9px">
      <button class="btn" id="xlsx">Pipeline, numbers, runs and audit (.xlsx)</button>
      <button class="btn" id="backup"${can('supervisor') ? '' : ' disabled'}>Create a backup (.zip, documents stay encrypted)</button>
      <button class="btn danger" id="resetdemo" data-demo${can('supervisor') ? '' : ' disabled'}>Reset the demo environment</button>
      ${S.runs.filter(x => x.status === 'done' || x.status === 'failed').slice(0, 6).map(x =>
      `<button class="btn" data-pdf="${x.id}">Run ${x.id} report — ${esc(x.customer_id)} (.pdf)</button>`).join('')}
      <div class="hint">Both are produced server-side: openpyxl for the workbook, Chromium print-to-PDF
        for the report, which embeds the run's screenshots.</div>
    </div></div>
  </div>
  ${S.health ? `<div class="card" id="health"><div class="ch"><h3>System health</h3><span class="spacer"></span>
    <span class="pill ${S.health.ok ? 'ok' : 'bad'}">${S.health.ok ? 'healthy' : 'needs attention'}</span></div>
    <div class="cb" style="display:grid;gap:6px">${S.health.checks.map(c => `<div class="row" style="gap:10px">
      <span class="pill ${c.state === 'ok' ? 'ok' : c.state === 'warn' ? 'warn' : 'bad'}" style="min-width:70px;justify-content:center">${esc(c.key)}</span>
      <span class="sub">${esc(c.text)}</span></div>`).join('')}</div></div>` : ''}
  <div class="card"><div class="ch"><h3>Runs</h3></div><div class="tscroll"><table>
    <thead><tr><th>Run</th><th>Customer</th><th>Workflow</th><th>Status</th><th>Started</th><th>Reference</th>
      <th>Retries</th><th></th></tr></thead>
    <tbody>${S.runs.map(x => `<tr><td class="mono">${x.id}</td><td class="mono">${esc(x.customer_id)}</td>
      <td class="sub">${esc(wfLabel(x.workflow))}</td>
      <td><span class="pill ${x.status === 'done' ? 'ok' : x.status === 'running' ? 'live' : 'bad'}">${esc(x.status)}</span></td>
      <td class="sub mono">${esc((x.started_at || '').replace('T', ' ').slice(5))}</td>
      <td class="mono">${esc(x.application_no || '—')}</td><td class="mono">${x.retries}</td>
      <td><button class="btn sm" data-pdf="${x.id}">PDF</button></td></tr>`).join('')}
    </tbody></table></div></div></div>`;
};

/* ------------------------------ events ------------------------------ */
document.addEventListener('click', e => {
  const sm = e.target.closest('summary'), f = sm && sm.parentElement;
  if (f && f.dataset.fold) (S.regOpen ||= {})[f.dataset.fold] = !f.open;
  // a document is made from the saved details: changes still in the boxes are saved first
  if (e.target.closest('a[data-draft]') && $$('[data-r]').some(i => i.dataset.shown !== undefined && i.value !== i.dataset.shown)) {
    e.preventDefault(); $$('[data-r]').forEach(regAutosave); toast('Saving what you typed; click again in a moment.');
  }
  // the client's forms are made from the saved close-out details: unsaved changes would not be in them
  if (e.target.closest('a[data-coform]') && S.coData && $$('[data-f]').some(i => i.value !== String(S.coData.data[i.dataset.f] ?? ''))) {
    e.preventDefault(); toast('Save the details first: the form is made from what is saved.', true);
  }
});
document.addEventListener('click', async e => {
  const t = e.target.closest('button,a[data-goto]'); if (!t) return;

  if (t.id === 'impGo') return impSend(true);
  if (t.dataset.as) { $('#u').value = t.dataset.as; $('#p').value = 'demo'; return login(t.dataset.as, 'demo'); }
  if (t.dataset.view) { S.view = t.dataset.view; render(); if (S.view === 'docs' && !S.extract) loadExtract(S.docCid); if (S.view === 'reports') loadReports(); if (S.view === 'closeout') loadCo(); if (S.view === 'reg') loadReg(); if (S.view === 'inst') loadInst(); if (S.view === 'today' || S.view === 'pipeline') loadToday(); return; }

  /* today and the board */
  if (t.dataset.goto) {
    e.preventDefault();
    const v = t.dataset.goto, cid = t.dataset.cid, act = t.dataset.gact;
    S.view = v; render();
    if (v === 'reg') { await loadReg(cid); if (act) regAct(act); }
    else if (v === 'inst') { await loadInst(cid); if (act && act !== 'portal') instAct(act); }
    else if (v === 'closeout') { await loadCo(cid); }
    return;
  }
  if (t.id === 'monthXlsx' || t.id === 'monthPdf') { window.open(`/api/exports/month.${t.id === 'monthXlsx' ? 'xlsx' : 'pdf'}?month=${$('#month').value}`, '_blank'); return; }

  /* installation */
  if (t.dataset.inst) { paneLoading(t); loadInst(t.dataset.inst); return; }
  if (t.id === 'instNext') { instAct(t.dataset.act); return; }
  if (t.hasAttribute('data-isave')) {
    // only what was changed here: the co-pilot or the field page may have saved other values meanwhile
    const body = Object.fromEntries($$('[data-i]').filter(i => i.value !== String(S.instData.data[i.dataset.i] ?? '')).map(i => [i.dataset.i, i.value]));
    try { S.instData = await api('/filing/' + S.instCid, { method: 'PUT', body }); clearDrafts(); S.inst = await api('/filing'); render(); toast('Saved'); }
    catch (err) { toast(err.message, true); }
    return;
  }
  if (t.id === 'instPause') {
    modal('Pause this customer', 'They leave Today until resumed. Nothing is filed or sent while paused.',
      '<div class="field"><label for="pauseWhy">Why</label><input type="text" id="pauseWhy" placeholder="e.g. customer away until 12 Nov"></div>',
      '<button class="btn" data-close>Cancel</button><button class="btn go" id="instPauseGo">Pause</button>');
    $('#pauseWhy').focus(); return;
  }
  if (t.id === 'instPauseGo') { if (await instPost('/pause', { reason: $('#pauseWhy').value })) { closeModal(); toast('Paused'); loadToday(); } return; }
  if (t.id === 'instResume') { if (await instPost('/resume')) { toast('Resumed'); loadToday(); } return; }
  if (t.id === 'instReview') { instReview().catch(err => toast(err.message, true)); return; }
  if (t.id === 'revApprove') {
    try { await api(`/filing/${S.instCid}/approve`, { method: 'POST', body: { step: t.dataset.step } }); closeModal(); toast('Approved. The co-pilot shows it on that form.'); }
    catch (err) { toast(err.message, true); }
    return;
  }
  if (t.id === 'instRetry') {
    const done = S.instData.steps.filter(x => x.done && ['sfr', 'loan', 'dcr', 'installation', 'accepted', 'msedcl'].includes(x.key));
    modal('Retry a step', 'For a filing the portal rejected or returned: the step shows as to do again and the co-pilot fills it again.',
      `<div class="field"><label for="retryStep">Step</label><select id="retryStep">${done.map(x => `<option value="${x.key}">${esc(x.label)}</option>`).join('')}</select></div>
       <div class="field"><label for="retryWhy">What the portal said</label><input type="text" id="retryWhy" placeholder="e.g. plant photo rejected, no coordinates"></div>`,
      `<button class="btn" data-close>Cancel</button><button class="btn go" id="instRetryGo"${done.length ? '' : ' disabled'}>Reopen it</button>`);
    return;
  }
  if (t.id === 'instRetryGo') { if (await instPost('/retry', { step: $('#retryStep').value, reason: $('#retryWhy').value })) { closeModal(); toast('Reopened. File it again on the portal.'); } return; }
  if (t.id === 'instLink') {
    try {
      const s2 = await api(`/filing/${S.instCid}/field-link`, { method: 'POST' });
      modal('Link for the field team', 'Valid 3 days. They open it on site: site photo with location on, every panel label, the inverter label.',
        `<div class="field"><label>Link</label><input type="text" readonly value="${esc(s2.url)}" id="signUrl"></div>`,
        `<button class="btn" data-close>Close</button><button class="btn" id="signCopy">Copy link</button>
         <a class="btn" href="${esc(s2.url)}" target="_blank" rel="noopener">Open here</a><a class="btn go" href="${esc(s2.whatsapp)}" target="_blank" rel="noopener">Send on WhatsApp</a>`);
      await loadInst();
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (t.id === 'instConfirmAll') { if (await instPost('/serials/confirm-all')) toast('Confirmed every clean barcode read'); return; }
  if (t.dataset.srdo) {
    const id = t.dataset.srid, fix = $(`[data-srfix="${id}"]`);
    const r = (S.instData.field.reads || []).find(x => String(x.id) === id) || {};
    const action = t.dataset.srdo === 'confirm' && fix && fix.value.trim() && fix.value.trim().toUpperCase() !== (r.serial || '') ? 'correct' : t.dataset.srdo;
    if (await instPost(`/serial/${id}`, { action, serial: fix ? fix.value : '' })) toast(action === 'reject' ? 'Removed' : 'Confirmed');
    return;
  }
  if (t.id === 'instDealerClear') { closeModal(); if (await instPost('/mark', { step: 'dealer' })) toast('Cleared. Apply for the DCR certificate again.'); return; }
  if (t.id === 'instAccepted') { closeModal(); if (await instPost('/mark', { step: 'accepted' })) toast('Marked accepted'); return; }

  /* registration */
  if (t.dataset.reg) { paneLoading(t); loadReg(t.dataset.reg); return; }
  if (t.id === 'regRetry') { const el = S.saveRetry; S.saveRetry = null; (el && el.isConnected ? [el] : $$('[data-r]')).forEach(regAutosave); return; }
  if (t.dataset.stickact) { $('#regNext')?.click(); return; }
  if (t.id === 'regNext') { regAct(t.dataset.act); return; }
  if (t.id === 'regNew') {
    modal('New customer', 'Just the name to start. Everything else comes from the documents.',
      `<div class="field"><label for="nName">Customer name</label><input type="text" id="nName" data-rule="name" maxlength="60" autocomplete="off" aria-describedby="nNameHint">
         <div class="fhint" id="nNameHint">As on the Aadhaar. Letters only, at least 3.</div><div class="ferr" role="alert"></div></div>
       <div class="field"><label for="nMobile">Mobile (optional)</label><input type="text" id="nMobile" data-rule="mobile" inputmode="numeric" maxlength="16" autocomplete="off">
         <div class="fhint">10 digits. Used to spot a customer who is already on file.</div><div class="ferr" role="alert"></div></div>`,
      '<button class="btn" data-close>Cancel</button><button class="btn go" id="regCreate" disabled>Add customer</button>');
    $('#nName').focus(); return;
  }
  if (t.id === 'regCreate') {
    try {
      const g = await api('/customers', { method: 'POST', body: { name: $('#nName').value, mobile: $('#nMobile').value,
        allow_duplicate: t.dataset.force === $('#nName').value + '|' + $('#nMobile').value } });
      closeModal(); await loadReg(g.customer.id); toast('Added. Now upload the bill and the Aadhaar.');
    } catch (err) {
      if (err.status === 409) {   // looks like someone already on file: open them, or add on purpose
        t.dataset.force = $('#nName').value + '|' + $('#nMobile').value; t.textContent = 'Add as a new customer anyway';
        $('#regDupe') || $('#nMobile').closest('.field').insertAdjacentHTML('afterend', `<div id="regDupe" class="hint" style="color:var(--warn)"></div>`);
        $('#regDupe').innerHTML = esc(err.message) + '<br>' + err.data.duplicates.map(m => `<button class="btn sm" data-reg="${esc(m.id)}" data-close>Open ${esc(m.id)}</button>`).join(' ');
      } else toast(err.message, true);
    }
    return;
  }
  if (t.dataset.focusfield !== undefined) {
    (S.regOpen ||= {}).regDetails = true; if (!$('#r_' + t.dataset.focusfield)) render();
    const i = $('#r_' + t.dataset.focusfield); if (i) { i.closest('details')?.setAttribute('open', ''); i.scrollIntoView({ behavior: 'smooth', block: 'center' }); i.focus(); i.classList.add('flash'); setTimeout(() => i.classList.remove('flash'), 1600); }
    return;
  }
  if (t.dataset.pinpick) {
    const v = t.dataset.pinpick;
    if (await regPost('/confirm', { key: 'pin', value: v }) && await regPost('/confirm', { key: 'aadhaar_pin', value: v })) toast(`PIN ${v} will be used on the portal and the agreement`);
    return;
  }
  if (t.dataset.usekw) { const i = $('#r_kw'); if (i) { i.value = t.dataset.usekw; i.dispatchEvent(new Event('input', { bubbles: true })); regAutosave(i); }
    $$('.kwchips .chip').forEach(b => { b.classList.toggle('on', b === t); b.setAttribute('aria-pressed', String(b === t)); }); return; }
  if (t.id === 'regAskDocs') { regAskDocs(); return; }
  if (t.dataset.today) { todayAct(t); return; }
  if (t.id === 'sideBySide') return sideBySide(S.today.portals);
  if (t.id === 'todayNew') { S.view = 'reg'; render(); await loadReg(); $('#regNew')?.click(); return; }
  if (t.dataset.confirm) {
    const k = t.dataset.confirm;
    if (await regPost('/confirm', { key: k, value: $(`[data-fval="${k}"]`).value })) toast('Confirmed');
    return;
  }
  if (t.id === 'regLocate') {
    t.disabled = true; t.textContent = 'Looking on the map…';
    try { const r = await api('/registration/' + S.regCid + '/locate?force=true', { method: 'POST' }); S.regData = r.registration; (S.regOpen ||= {}).regDetails = true; render(); toast(`Found: ${r.lat}, ${r.lng}${r.kind ? ' · ' + r.kind : ''} (${r.accuracy === 'address' ? 'the address' : 'the area only; check it'})`); }
    catch (err) { toast(err.message, true); render(); }
    return;
  }
  if (t.id === 'regSave') {
    const body = Object.fromEntries($$('[data-r]').map(i => [i.dataset.r, i.value]));
    // Details stays open after saving: the agreement and quotation are downloaded from there next
    try { S.regData = await api('/registration/' + S.regCid, { method: 'PUT', body }); clearDrafts(); S.reg = await api('/registration'); (S.regOpen ||= {}).regDetails = true; render(); toast('Saved. The agreement and quotation can be made below.'); }
    catch (err) { toast(err.message, true); }
    return;
  }
  if (t.id === 'scUse') {
    if (S.signFor !== 'vendor') { regSaveSign(S.crop.crop()); return; }
    try {
      await api('/signature/vendor', { method: 'POST', body: { image: S.crop.crop(), photo: true } });
      S.regData = await api('/registration/' + S.regCid); (S.regOpen ||= {}).regDetails = true; closeModal(); render();
      toast("Company signature saved. It goes on every customer's agreement, Second Party Sign line.");
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (t.dataset.reread) {
    const cid = S.regCid, kind = t.dataset.reread, busy = ((S.docBusy ||= {})[cid] ||= {});
    busy[kind] = 'reading'; render();
    try { await api(`/extract/${cid}?kind=${kind}`, { method: 'POST' }); } catch (err) { toast(err.message, true); }
    delete busy[kind]; await loadReg(cid); return;
  }
  if (t.id === 'regDelete' || t.dataset.delcust) {
    const c = t.dataset.delcust ? { id: t.dataset.delcust, name: t.dataset.delname } : S.regData.customer;
    if (!confirm(`Delete ${c.name} (${c.id}) and everything kept for them: documents, what was read, details, links?
This cannot be undone.`)) return;
    try {
      await api('/customers/' + c.id, { method: 'DELETE' });
      S.regCid = null; S.instCid = null; S.coCid = null;
      await Promise.all([loadReg(), loadInst(), loadCo(), loadToday()]);   // gone from every screen and from the counts
      render(); toast(`${c.name} deleted`);
    }
    catch (err) { toast(err.message, true); }
    return;
  }
  if (t.id === 'regAppSave') {
    const v = $('#regApp').value.trim().toUpperCase(), had = t.dataset.has;
    if (!regFieldCheck($('#regApp')) || !v) { toast('Type the application number as NP-MHSED26-12345678', true); return; }
    if (had && v !== had && !confirm(`This customer is already registered as ${had}.\nReplace it with ${v}? Only do this after checking the portal.`)) return;
    if (await regPost('/mark', { step: 'registered', app_no: v, replace: !!had && v !== had })) toast('Application number saved');
    return;
  }
  if (t.id === 'regAccepted' || t.id === 'regAcceptedModal') { closeModal(); if (await regPost('/mark', { step: 'accepted' })) toast('Marked accepted'); return; }
  if (t.id === 'regSign') { regSendAgreement(); return; }
  if (t.id === 'regUploaded') { if (await regPost('/mark', { step: 'agreement_uploaded' })) toast('Agreement marked uploaded. Next: the customer approves it in their login.'); return; }
  if (t.id === 'regApproved') { if (await regPost('/mark', { step: 'customer_approved' })) toast('Approved by the customer. Milestone 1 done for this customer.'); return; }

  /* close-out */
  if (t.dataset.co) { paneLoading(t); loadCo(t.dataset.co); return; }
  if (t.id === 'coNext') { coAct(t.dataset.act); return; }
  if (t.id === 'coSign') { coAct('sign'); return; }
  if (t.id === 'coSave') {
    const body = Object.fromEntries($$('[data-f]').filter(i => i.value !== String(S.coData.data[i.dataset.f] ?? '')).map(i => [i.dataset.f, i.value]));
    try { S.coData = await api('/closeout/' + S.coCid, { method: 'PUT', body }); clearDrafts(); S.co = await api('/closeout'); render(); toast('Saved'); }
    catch (err) { toast(err.message, true); }
    return;
  }
  if (t.id === 'vsClear') { S.pad.clear(); return; }
  if (t.id === 'vsSave') {
    try {
      await api('/signature/vendor', { method: 'POST', body: { name: $('#vsName').value, image: S.pad.url() } });
      closeModal(); toast('Company signature saved'); S.view === 'reg' ? await loadReg() : await loadCo();
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (t.id === 'signCopy' || t.id === 'askCopy') {
    try { await navigator.clipboard.writeText($(t.id === 'askCopy' ? '#askUrl' : '#signUrl').value); toast('Link copied'); } catch { toast('Copy blocked by the browser', true); }
    return;
  }
  if (t.id === 'coKey' || t.closest('[data-connect]')) {
    if (!can('operator')) { toast('Connecting the extension needs the operator role.', true); return; }
    try {
      const k = await api('/copilot/key', { method: 'POST' });
      // the helper in this browser takes the address and the key by itself; no copying. No answer: the steps by hand.
      const took = new Promise(res => { const h = e => { if (e.source === window && e.data && e.data.solara === 'connected') { removeEventListener('message', h); res(true); } };
        addEventListener('message', h); setTimeout(() => { removeEventListener('message', h); res(false); }, 1500); });
      window.postMessage({ solara: 'connect', key: k.key }, location.origin);
      if (await took) {
        modal('Chrome helper connected', 'The helper in this browser now works with this Solara.',
          '<p class="hint" id="helperOk" style="margin:0">Open a portal. The Solara panel asks which customer you are filling for.</p>',
          '<button class="btn go" data-close>Done</button>');
        return;
      }
      const hp = await api('/helper').catch(() => ({ folder: '', here: false }));
      const inApp = /Electron/i.test(navigator.userAgent);
      const copyRow = (id, val) => `<div class="row" style="flex-wrap:nowrap;gap:8px;margin:4px 0 2px"><input type="text" readonly id="${id}" value="${esc(val)}" style="flex:1;min-width:0;font-family:var(--font-mono)"><button class="btn sm pri" type="button" data-copyfield="${id}">Copy</button></div>`;
      const guide = `<ol class="hint" id="helperSteps" style="margin:0 0 14px;padding-left:18px;display:grid;gap:10px">
          <li><b>The helper's folder</b> on this computer:${copyRow('exFolder', hp.folder)}
            ${hp.here ? '<button class="btn sm" type="button" data-helperopen="folder">Open this folder</button>' : ''}</li>
          <li>In <b>Chrome</b>, open this address:${copyRow('exChrome', 'chrome://extensions')}Switch on <b>Developer mode</b> (top right), press <b>Load unpacked</b>,
            paste the folder path into the box at the bottom of the window, press <b>Select Folder</b>. "Solara co-pilot" appears in the list.</li>
          <li>${inApp ? `Open Solara <b>in that Chrome</b> and press Connect there: ${hp.here ? '<button class="btn sm" type="button" data-helperopen="solara">Open Solara in my browser</button>' : ''}${copyRow('exHere', location.origin)}`
            : 'Reload this page (F5) and press <b>Connect the Chrome helper</b> again. It connects by itself.'}</li></ol>
        <details><summary class="hint" style="cursor:pointer">Or connect by hand (a Solara on another computer)</summary><div style="margin-top:8px">`;
      const row = (label, id, val, secret) => `<div class="field"><label for="${id}">${label}</label>
        <div class="row" style="flex-wrap:nowrap;gap:8px"><input type="${secret ? 'password' : 'text'}" readonly id="${id}" value="${esc(val)}" style="flex:1;min-width:0;font-family:var(--font-mono)">
        ${secret ? `<button class="btn sm" type="button" data-reveal="${id}">Show</button>` : ''}<button class="btn sm pri" type="button" data-copyfield="${id}">Copy</button></div></div>`;
      modal('Connect the Chrome helper', 'No helper answered in this browser. Load it in Chrome, open Solara in that Chrome and press this button again; or paste these two by hand.',
        `${guide}${row('Solara address', 'exUrl', location.origin, false)}${row('Co-pilot key', 'exKey', k.key, true)}
         <p class="hint" style="margin:2px 0 12px">This key is shown only now. If you lose it, press Connect extension again to create a new one.</p>
         <ol class="hint" style="margin:0;padding-left:18px;display:grid;gap:5px">
           <li>Open <span class="mono">chrome://extensions</span>, switch on <b>Developer mode</b>, press <b>Load unpacked</b> and pick the <span class="mono">extension</span> folder.</li>
           <li>Open <b>Solara co-pilot</b> &rarr; Details &rarr; Extension options. Paste the address and the key, press <b>Save and test</b>.</li>
           <li>Open a portal. In the Solara panel pick the customer, then press <b>Start</b>.</li></ol></div></details>`,
        '<button class="btn" data-close>Done</button>');
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (t.dataset.copyfield) {
    const f = $('#' + t.dataset.copyfield); try { await navigator.clipboard.writeText(f.value); t.textContent = 'Copied'; setTimeout(() => { t.textContent = 'Copy'; }, 1500); } catch { f.select(); toast('Press Ctrl+C to copy', true); }
    return;
  }
  if (t.dataset.reveal) { const f = $('#' + t.dataset.reveal), hide = f.type === 'text'; f.type = hide ? 'password' : 'text'; t.textContent = hide ? 'Show' : 'Hide'; return; }
  if (t.dataset.themeSet) {
    document.documentElement.setAttribute('data-theme', t.dataset.themeSet);
    try { localStorage.setItem('solara-theme', t.dataset.themeSet); } catch { }
    syncTheme(); return;
  }
  if (t.id === 'signout') { await api('/logout', { method: 'POST' }); S.me = null; history.replaceState(null, '', location.pathname + location.search); showGate(); return; }   // the next sign-in starts on Today
  if (t.hasAttribute('data-close')) return closeModal();
  if (t.dataset.act === 'escalate' || t.dataset.act === 'reject' || t.dataset.act === 'resend') {
    if (S.hold) send(S.hold, t.dataset.act, {});
    return;
  }

  /* run */
  if (t.id === 'bstart') {
    try {
      S.runStatus = 'starting'; paintRunState();
      const r = await api('/runs', { method: 'POST', body: {
        customer_id: S.runCid, workflow: $('#runwf').value, target_kw: $('#runkw').value,
        speed: S.speed, headless: !$('#headful').checked } });
      attachRun(r.run_id); toast('Run ' + r.run_id + ' started');
    } catch (err) { S.runStatus = 'idle'; paintRunState(); toast(err.message, true); }
    return;
  }
  if (t.id === 'bpause') {
    const to = S.runStatus === 'paused' ? 'resume' : 'pause';
    try { await api(`/runs/${S.activeRun}/${to}`, { method: 'POST' }); } catch (err) { toast(err.message, true); }
    return;
  }
  if (t.id === 'bstop') {
    try {
      await api(`/runs/${S.activeRun}/stop`, { method: 'POST' });
      closeModal(); S.hold = null; $('#holdSlot').innerHTML = '';
      toast('Run abandoned. Nothing was submitted.');
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (t.dataset.speed) {
    S.speed = +t.dataset.speed;
    $$('[data-speed]').forEach(b => b.setAttribute('aria-pressed', String(b === t)));
    if (S.activeRun) api(`/runs/${S.activeRun}/speed`, { method: 'POST', body: { speed: S.speed } }).catch(() => { });
    return;
  }
  if (t.id === 'logcopy') {
    const txt = S.events.map(e2 => `${e2.ts}  [${e2.level}]  ${e2.message}`).join('\n');
    try { await navigator.clipboard.writeText(txt); toast('Run log copied'); } catch { toast('Copy blocked by the browser', true); }
    return;
  }
  if (t.dataset.shot !== undefined) {
    const s = S.shots[+t.dataset.shot];
    modal(s.label, 'Captured at ' + s.ts + ', stored with the run record',
      `<img src="${s.url}" alt="${esc(s.label)}" style="width:100%;border:1px solid var(--line);border-radius:var(--r)">`,
      '<button class="btn" data-close>Close</button>');
    return;
  }
  if (t.id === 'runpdf' || t.dataset.pdf) {
    window.open(`/api/exports/run/${t.dataset.pdf || S.activeRun}.pdf`, '_blank'); return;
  }
  if (t.id === 'xlsx') { window.open('/api/exports/pipeline.xlsx', '_blank'); return; }
  if (t.dataset.run) {
    S.view = 'run'; render(); pickRunCustomer(t.dataset.run);
    $('#bstart').click(); return;
  }

  if (t.id === 'drill') {
    t.disabled = true; t.textContent = 'Opening the newest backup…';
    try { const r = await api('/backup/verify', { method: 'POST' });
      toast(r.ok ? `Restore drill passed: ${r.file}, ${r.customers} customers, documents open with this key.` : `Restore drill FAILED: ${r.document}`, !r.ok); loadReports(); }
    catch (err) { toast(err.message, true); }
    return;
  }
  if (t.id === 'everything') { window.open('/api/exports/everything.zip', '_blank'); toast('Making the export. It holds Aadhaar copies: keep it like the paper files.'); return; }
  if (t.id === 'userAdd' || t.dataset.upass) {
    const who = t.dataset.upass;
    modal(who ? `New password for ${who}` : 'Add a person', who ? 'Their old password stops working at once.' : 'They sign in with their own username and password.',
      `${who ? '' : `<div class="field"><label for="uName">Name</label><input type="text" id="uName" autocomplete="off"></div>
       <div class="field"><label for="uUser">Username</label><input type="text" id="uUser" autocomplete="off" placeholder="e.g. s.kale"></div>
       <div class="field"><label for="uRole">Role</label><select id="uRole"><option>operator</option><option>viewer</option><option>supervisor</option></select></div>`}
       <div class="field"><label for="uPass">Password (10 or more characters)</label><input type="password" id="uPass" autocomplete="new-password"></div>`,
      `<button class="btn" data-close>Cancel</button><button class="btn go" id="userSave" data-who="${esc(who || '')}">Save</button>`);
    return;
  }
  if (t.id === 'userSave') {
    const who = t.dataset.who;
    const body = who ? { username: who, password: $('#uPass').value }
      : { username: $('#uUser').value, name: $('#uName').value, role: $('#uRole').value, password: $('#uPass').value };
    try { S.users = await api('/users', { method: 'POST', body }); closeModal(); render(); toast(who ? 'Password changed' : 'Added'); }
    catch (err) { toast(err.message, true); }
    return;
  }
  if (t.id === 'qAdd') {
    const f = $('#qFile').files[0];
    if (!f) { toast('Choose the Word file of the quotation first.', true); return; }
    const fd = new FormData(); fd.append('amount', $('#qAmt').value); fd.append('file', f);
    t.disabled = true;
    try {
      const r = await fetch('/api/quotes', { method: 'POST', body: fd }), j = await r.json();
      if (!r.ok) throw new Error(j.detail || r.statusText);
      S.quoteList = j; render(); toast('Quotation added. Its price can be picked for any customer now.');
    } catch (err) { t.disabled = false; toast(err.message, true); }
    return;
  }
  if (t.dataset.qremove) {
    if (!confirm(`Remove the ${rupees(t.dataset.qremove)} quotation? Customers already at this price keep it, but need another price or their own quotation file.`)) return;
    try {
      const j = await api('/quotes/' + encodeURIComponent(t.dataset.qremove), { method: 'DELETE' });
      S.quoteList = j; render();
      toast(j.using && j.using.length ? `Removed. Still at this price: ${j.using.join(', ')}` : 'Removed', !!(j.using && j.using.length));
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (t.id === 'quoteOwnRemove') {
    try { S.regData = await api('/registration/' + S.regCid + '/quotation', { method: 'DELETE' }); (S.regOpen ||= {}).regDetails = true; render(); toast('The quotation template for the chosen price is used again.'); }
    catch (err) { toast(err.message, true); }
    return;
  }
  if (t.id === 'aiSave' || t.id === 'aiRemove') {
    t.disabled = true;
    try {
      S.ai = t.id === 'aiRemove' ? await api('/settings/ai', { method: 'DELETE' }) : await api('/settings/ai', { method: 'POST', body: { key: $('#aiKey').value } });
      render(); toast(t.id === 'aiRemove' ? 'Key removed. Documents are read by the rules only.' : 'Key saved and checked with Google. Photos are read by AI from now on.');
    } catch (err) { t.disabled = false; toast(err.message, true); }
    return;
  }
  if (t.dataset.helperopen) {
    try { await api('/helper/open', { method: 'POST', body: { what: t.dataset.helperopen } }); toast(t.dataset.helperopen === 'folder' ? 'The folder is open in Explorer.' : 'Solara is opening in your browser.'); }
    catch (err) { toast(err.message, true); }
    return;
  }
  if (t.dataset.uremove) {
    if (!confirm(`Remove ${t.dataset.uremove}? They can no longer sign in. What they did stays in the audit trail.`)) return;
    try { S.users = await api('/users/' + encodeURIComponent(t.dataset.uremove), { method: 'DELETE' }); render(); toast('Removed'); }
    catch (err) { toast(err.message, true); }
    return;
  }
  if (t.id === 'backup') {
    try {
      const r = await api('/backup', { method: 'POST' });
      toast(`Backup written: ${r.file} (${Math.round(r.bytes / 1024)} KB)`); loadReports();
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (t.id === 'resetdemo') {
    try {
      await api('/demo/reset', { method: 'POST' });
      S.steps = []; S.events = []; S.shots = []; S.activeRun = null; S.runStatus = 'idle';
      S.runWf = null; S.runKw = null;
      if (S.es) { S.es.close(); S.es = null; }
      $('#log').innerHTML = ''; $('#frame').hidden = true; $('#stageIdle').hidden = false;
      await refreshAfterRun(); S.reports = await api('/reports'); render();
      toast('Demo reset. Every run, screenshot and filing cleared.');
    } catch (err) { toast(err.message, true); }
    return;
  }

  /* documents */
  if (t.id === 'extract') {
    t.disabled = true; t.textContent = 'Parsing…';
    try { S.extract = await api(`/extract/${S.docCid}`, { method: 'POST' }); await refreshAfterRun(); render();
      const f = S.extract.fields.filter(x => x.status === 'review').length;
      toast(`${S.extract.fields.length} fields from ${S.extract.chars_parsed} characters of PDF text` + (f ? `, ${f} flagged` : ''));
    } catch (err) { toast(err.message, true); render(); }
    return;
  }

  /* numbers */
  if (t.dataset.inbox) {
    const rows = await api(`/numbers/${t.dataset.inbox}/inbox`);
    modal('Message inbox', 'Real rows from the sms table for this number.',
      `<div class="inbox">${rows.length ? rows.map(m => `<div class="sms">
        <div class="sf">${esc(m.sender)} &middot; ${esc(m.ts.replace('T', ' '))}${m.read_at ? ' &middot; read' : ''}</div>
        <div class="sx">${esc(m.body)}</div></div>`).join('') : '<div class="sms"><div class="sx">No messages.</div></div>'}</div>`,
      '<button class="btn" data-close>Close</button>');
    return;
  }
  for (const [key, path, msg] of [['otptest', 'test-otp', 'Test message delivered'],
    ['release', 'release', 'Number released to the pool'], ['assign', 'assign', 'Number assigned']]) {
    if (t.dataset[key]) {
      try { await api(`/numbers/${t.dataset[key]}/${path}`, { method: 'POST', body: {} }); toast(msg); await refreshAfterRun(); render(); }
      catch (err) { toast(err.message, true); }
      return;
    }
  }

  /* calls */
  if (t.dataset.call !== undefined) { S.callSel = +t.dataset.call; render(); playTranscript(true); return; }
  if (t.id === 'replay') { playTranscript(true); return; }
  if (t.id === 'togglemr') { S.showEn = !S.showEn; render(); return; }
});

document.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset && (t.dataset.r || t.dataset.rule)) { regFieldCheck(t); regSyncButtons(); }
  if (t.id === 'scZoom' && S.crop) S.crop.zoom(+t.value);
});
document.addEventListener('change', e => { if (e.target.dataset && e.target.dataset.r) regAutosave(e.target); });
document.addEventListener('toggle', e => { const x = e.target; if (x.classList && x.classList.contains('rggroup')) (S.regOpen = S.regOpen || {})[x.dataset.g] = x.open; }, true);
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset && e.target.dataset.r && e.target.tagName === 'INPUT') { e.preventDefault(); regAutosave(e.target); } });
document.addEventListener('change', async e => {
  if (e.target.id === 'docCid') { S.docCid = e.target.value; S.extract = null; render(); loadExtract(S.docCid); }
  if (e.target.id === 'runcid') pickRunCustomer(e.target.value);
  if (e.target.id === 'runwf') { S.runWf = e.target.value; runHead(); }
  if (e.target.id === 'runkw') S.runKw = e.target.value;
  if (e.target.id === 'file' && e.target.files[0]) uploadBill(e.target.files[0]);
  if ((e.target.id === 'signFile' || e.target.id === 'vendorSignFile') && e.target.files[0]) {
    const img = new Image(), url = URL.createObjectURL(e.target.files[0]);
    S.signFor = e.target.id === 'vendorSignFile' ? 'vendor' : 'customer';
    img.onload = () => {
      modal(S.signFor === 'vendor' ? 'Company signature' : "Customer's signature", 'Drag the corner dots to box the signature; drag inside the box to move it. Zoom in for a closer look.',
        `<div style="overflow:auto;max-height:58vh;border:1px solid var(--line);border-radius:var(--r);background:#f4f4f4"><canvas id="scCanvas" style="display:block;touch-action:none;cursor:crosshair"></canvas></div>
         <div class="row" style="gap:10px;align-items:center;margin-top:10px"><label for="scZoom">Zoom</label><input type="range" id="scZoom" min="1" max="4" step="0.1" value="1" style="flex:1"></div>
`,
        '<button class="btn" data-close>Cancel</button><button class="btn go" id="scUse">Use this crop</button>');
      S.crop = signCrop(img); URL.revokeObjectURL(url);
    };
    img.onerror = () => toast('That file is not a photo the browser can open (use JPG or PNG).', true);
    img.src = url; e.target.value = '';
    return;
  }
  if (e.target.id === 'agrFile' && e.target.files[0]) {
    const fd = new FormData(); fd.append('file', e.target.files[0]);
    try {
      const r = await fetch('/api/templates/agreement', { method: 'POST', body: fd }), j = await r.json();
      if (!r.ok) throw new Error(j.detail || r.statusText);
      S.quoteList = j; render(); toast('Agreement draft saved. Every new agreement is made from it.');
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (e.target.id === 'impFile' && e.target.files[0]) { S.impFile = e.target.files[0]; S.impName = S.impFile.name; e.target.value = ''; return impSend(false); }
  if (e.target.id === 'qFile') { const n = $('#qFileName'); if (n) n.textContent = e.target.files[0] ? e.target.files[0].name : 'no file chosen'; return; }
  if (e.target.id === 'quoteOwn' && e.target.files[0]) {
    const fd = new FormData(); fd.append('file', e.target.files[0]);
    busyBar.on('Saving this customer\u2019s quotation as a PDF.');
    try {
      const r = await fetch(`/api/registration/${S.regCid}/quotation`, { method: 'POST', body: fd }), j = await r.json();
      if (!r.ok) throw new Error(j.detail || r.statusText);
      S.regData = j; (S.regOpen ||= {}).regDetails = true; render(); toast('Saved. This file goes to the portal for this customer.');
    } catch (err) { toast(err.message, true); }
    busyBar.off();
    return;
  }
  if (e.target.dataset.doc && e.target.files[0]) {
    (S.regOpen ||= {}).regDocs = true;  // the owner is adding documents: keep the list open after the last one
    if (e.target.files.length > 2) { toast('Pick at most two photos: the front and the back of the Aadhaar.', true); e.target.value = ''; return; }
    const cid = S.regCid, kind = e.target.dataset.doc, files = [...e.target.files], busy = ((S.docBusy ||= {})[cid] ||= {});
    const label = (S.regData && S.regData.doc_kinds[kind]) || kind;
    busy[kind] = 'reading'; if (S.view === 'reg') render();
    busyBar.on(`Reading the ${label.toLowerCase()} with ${readerName()}. Please wait, this takes a few seconds.`);
    const fd = new FormData(); files.forEach(f => fd.append('file', f));
    try {
      const r = await fetch(`/api/registration/${cid}/document?kind=${kind}`, { method: 'POST', body: fd });
      const j = await r.json(); if (!r.ok) throw new Error(j.detail || r.statusText);
      delete busy[kind];
      if (S.regCid === cid) S.regData = j;
      S.reg = await api('/registration'); render();
      const st = (j.doc_status || {})[kind];
      toast(j.extract_error ? j.extract_error : !st ? `${label} saved.`
        : st.missing.length ? `${label} read. Not found: ${st.missing.join(', ')}.` : `${label} read: ${st.got.join(', ')}.`, !!(j.extract_error || (st && st.missing.length)));
    } catch (err) { delete busy[kind]; render(); toast(err.message, true); }
    finally { busyBar.off(); }
    return;
  }
  if (e.target.id === 'coPhoto' && e.target.files[0]) coUpload('photo', e.target.files[0]);
  if (e.target.dataset.receipt && e.target.files[0]) {
    const fd = new FormData(); fd.append('file', e.target.files[0]);
    try {
      const r = await fetch(`/api/filing/${S.instCid}/receipt?step=${e.target.dataset.receipt}`, { method: 'POST', body: fd });
      const j = await r.json(); if (!r.ok) throw new Error(j.detail || r.statusText);
      S.instData = j; render(); toast('Receipt saved');
    } catch (err) { toast(err.message, true); }
  }
  if (e.target.id === 'revStep') {
    closeModal(); instReview(e.target.value).catch(err => toast(err.message, true));
  }
  if (e.target.id === 'coSheet' && e.target.files[0]) coUpload('datasheet', e.target.files[0]);
  if (e.target.id === 'coNma' && e.target.files[0]) coUpload('net_agreement', e.target.files[0]);
});
$('#loginForm').addEventListener('submit', e => { e.preventDefault(); login($('#u').value, $('#p').value); });
$('#setupForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    S.me = await api('/setup', { method: 'POST', body: { name: $('#sName').value, username: $('#sUser').value, password: $('#sPass').value } });
    $('#gate').hidden = true; $('#shell').hidden = false; await boot();
  } catch (err) { showGate(err.message); }
});
$('#scrim').addEventListener('click', e => { if (e.target === $('#scrim')) closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeModal(); acctMenu(false); } });
/* the account menu: who is signed in, the theme, the Chrome extension, sign out */
function acctMenu(open) {
  const m = $('#acctMenu'), b = $('#acctBtn'); if (!m) return;
  m.hidden = !open; b.setAttribute('aria-expanded', String(!!open));
}
document.addEventListener('click', e => {
  if (e.target.closest('#acctBtn')) return acctMenu($('#acctMenu').hidden);
  const inMenu = e.target.closest('#acctMenu');
  if (!inMenu || e.target.closest('[data-connect],#signout')) acctMenu(false);
});

async function uploadBill(file) {
  const fd = new FormData(); fd.append('file', file);
  busyBar.on(`Reading ${file.name} with ${readerName()}. Please wait, this takes a few seconds.`);
  try {
    const r = await fetch(`/api/documents/${S.docCid}/upload?kind=bill`, { method: 'POST', body: fd });
    if (!r.ok) throw new Error((await r.json()).detail || r.statusText);
    toast(`${file.name} stored, parsing it now`);
    S.extract = await api(`/extract/${S.docCid}`, { method: 'POST' });
    render();
  } catch (err) { toast(err.message, true); } finally { busyBar.off(); }
}
document.addEventListener('dragover', e => {
  const d = e.target.closest('#drop'); if (!d) return;
  e.preventDefault(); d.classList.add('over');
});
document.addEventListener('dragleave', e => {
  const d = e.target.closest('#drop'); if (d) d.classList.remove('over');
});
document.addEventListener('drop', e => {
  const d = e.target.closest('#drop'); if (!d) return;
  e.preventDefault(); d.classList.remove('over');
  if (e.dataTransfer.files[0]) uploadBill(e.dataTransfer.files[0]);
});

function syncTheme() {
  const t = document.documentElement.getAttribute('data-theme');
  $$('[data-theme-set]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeSet === t)));
}

/* ------------------------------ start ------------------------------ */
/* a live install shows only the real work: no demo accounts, no sandbox-only screens */
function liveMode() {
  S.live = true;
  $$('.whoami, [data-demo], .railfoot .hint').forEach(el => { el.hidden = true; }); // hidden, not removed: counters still update them
  $('#u').value = ''; $('#p').value = '';
  S.view = 'today'; // the owner's day starts with what to do now
}

(function init() {
  const mark = $('#markSvg').content.firstElementChild;
  $('#gateMark').appendChild(mark.cloneNode(true));
  $('#railMark').appendChild(mark.cloneNode(true));
  try { const t = localStorage.getItem('solara-theme'); if (t) document.documentElement.setAttribute('data-theme', t); } catch { }
  syncTheme();
  api('/me').then(async r => {
    if (r && r.live) liveMode();
    S.single = !!(r && r.single);
    if (r && r.setup) { $('#setupForm').hidden = false; $('#loginForm').hidden = true; }
    if (!r || !r.user) return showGate();
    S.me = r.user; $('#gate').hidden = true; $('#shell').hidden = false; await boot();
  }).catch(() => showGate());
})();
