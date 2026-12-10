"""Customers already on PM Surya Ghar before Solara: the vendor's "My Applications" list, downloaded from the
portal as CSV, brought into Solara so later steps can be filled without typing the earlier ones again.

A customer Solara already has keeps every value a person typed: only blanks are filled. A new customer is
added with everything the list carries. The portal hides the mobile number (******1234), so it is never
taken from the list."""
import csv
import io
import json
import re
import sqlite3
from datetime import datetime

from . import closeout, db, tracker, valid

# the list's own column names (the portal's export, 2026)
COL = {"app": "Application Number", "reg": "Consumer Registration Number", "submitted": "Application Submitted Date",
       "status": "Current Status of Application", "name": "Consumer Name", "mobile": "Mobile No. of Consumer",
       "email": "Email of Consumer", "address": "Consumer Address", "district": "District Name",
       "consumer": "Consumer Number", "consent": "Vendor Consent Date",
       "agreement": "Vendor Consumer Agreement Uploaded (Yes/No)", "agreement_on": "Vendor Consumer Agreement Uploading Date",
       "category": "Connection Category Name (RWA/Domestic)", "sanctioned": "Sanction Load (kWp)",
       "proposed": "Proposed PV Capacity (kWp)", "installed_kw": "Installed PV Module Capacity (kWp)",
       "loan": "Loan Taken (Yes/No)", "loan_on": "Loan Application Date", "loan_bank": "Loan Applied at Bank",
       "installed_on": "Solar Plant Installation Date", "module_make": "PV Module Make", "module_wp": "Module Capacity (WP)",
       "module_count": "Module Quantity", "serials": "PV Module Serial No", "inverter_kw": "Inverter Capacity (kW)",
       "inverter_make": "Inverter Make", "inverter_qty": "Inverter Quantity",
       "inspection": "Inspection Status (Approved/Return)", "disbursed_on": "Subsidy Disbursed Date"}
NEEDED = ("app", "name", "status")
MAX_ROWS = 2000
MAX_BYTES = 5 * 1024 * 1024


def _date(v):
    """'01-Jan-2026' or '2026-01-01 10:20:00' -> '2026-01-01'; anything else -> ''."""
    v = (v or "").strip()
    for fmt in ("%d-%b-%Y", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y"):
        try:
            return datetime.strptime(v, fmt).date().isoformat()
        except ValueError:
            pass
    return ""


def _num(v):
    """'6.00' -> '6', '3.300' -> '3.3', '' or junk -> ''."""
    try:
        f = float((v or "").strip())
    except ValueError:
        return ""
    return str(int(f)) if f == int(f) else f"{f:g}"


def read(blob):
    """The CSV as row dicts, or ValueError saying what is wrong with the file."""
    if len(blob) > MAX_BYTES:
        raise ValueError("the file is over 5 MB; download the list again from My Applications")
    try:
        text = blob.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = blob.decode("cp1252", errors="replace")
    rows = list(csv.DictReader(io.StringIO(text)))
    head = set(rows[0].keys()) if rows else set()
    missing = [COL[k] for k in NEEDED if COL[k] not in head]
    if missing:
        raise ValueError("this is not the PM Surya Ghar \"My Applications\" list: no column " + ", ".join(missing))
    if len(rows) > MAX_ROWS:
        raise ValueError(f"the list has {len(rows)} rows; at most {MAX_ROWS} at a time")
    return rows


def _row(r):
    """One list row as what Solara stores. Returns (customer columns, close-out values, marks, status text)."""
    g = lambda k: " ".join((r.get(COL[k]) or "").split())
    kw = _num(g("installed_kw")) if _date(g("installed_on")) else ""
    kw = kw if kw and kw != "0" else _num(g("proposed"))
    cust = {"name": g("name"), "address": g("address"), "place": g("district").title(),
            "consumer_no": re.sub(r"\D", "", g("consumer")), "kw": float(kw) if kw else None,
            "category": g("category") or "Residential"}
    serials = [s.strip().upper() for s in re.split(r"[,;\s]+", g("serials")) if s.strip()]
    vals = {"email": g("email").lower() if "@" in g("email") else "", "district": g("district").title(),
            "sanctioned_load": _num(g("sanctioned")), "loan": "Yes" if g("loan").lower() == "yes" else "No",
            "loan_bank": g("loan_bank"), "module_make": g("module_make"), "module_wp": _num(g("module_wp")),
            "module_count": _num(g("module_count")) if _num(g("module_count")) != "0" else "",
            "module_serials": "\n".join(serials), "inverter_make": g("inverter_make"),
            "inverter_kw": _num(g("inverter_kw")) if _num(g("inverter_kw")) != "0" else "",
            "inverter_qty": _num(g("inverter_qty")) if _num(g("inverter_qty")) != "0" else "",
            "invoice_date": _date(g("installed_on"))}   # the installation date is the invoice date (client, 10 Dec 2026)
    marks = {"registered_at": _date(g("submitted")), "accepted_at": _date(g("consent")),
             "agreement_uploaded_at": (_date(g("agreement_on")) or _date(g("consent"))) if g("agreement").lower() == "yes" else "",
             "loan_at": _date(g("loan_on")) if vals["loan"] == "Yes" else "",
             "portal_installed_on": _date(g("installed_on")),
             "install_accepted_at": _date(g("installed_on")) if g("inspection").lower() == "approved" else ""}
    # the portal's status word, made exact where the list's other columns say the stage is finished
    status = g("status")
    if _date(g("disbursed_on")):
        status = "Subsidy Disbursal (Completed)"
    return cust, vals, marks, status


def _find(app, consumer):
    c = db.one("SELECT id FROM customers WHERE application_no=?", (app,))
    if not c and consumer:  # added in Solara before it was registered on the portal
        c = db.one("SELECT id FROM customers WHERE consumer_no=? AND (application_no IS NULL OR application_no='')", (consumer,))
    return c["id"] if c else None


def run(blob, user, commit=False):
    """Preview (commit=False) or bring in the list. Returns what was, or would be, added and updated."""
    rows = read(blob)
    out = {"rows": len(rows), "added": [], "updated": [], "skipped": [], "committed": commit}
    seen = set()
    for n, r in enumerate(rows, start=2):   # line 1 is the header
        app = " ".join((r.get(COL["app"]) or "").split()).upper()
        try:
            app = valid.app_no(app)
        except ValueError as ex:
            out["skipped"].append({"line": n, "ref": app or "(blank)", "why": str(ex)})
            continue
        if app in seen:
            out["skipped"].append({"line": n, "ref": app, "why": "listed twice in the file"})
            continue
        seen.add(app)
        cust, vals, marks, status = _row(r)
        try:
            cust["name"] = valid.name(cust["name"], "the consumer name")
        except ValueError as ex:
            out["skipped"].append({"line": n, "ref": app, "why": str(ex)})
            continue
        cid = _find(app, cust["consumer_no"])
        entry = {"id": cid, "name": cust["name"], "application_no": app, "status": status}
        if not cid:
            entry["fills"] = sum(1 for v in list(vals.values()) + list(cust.values()) if v)
            out["added"].append(entry)
            if commit:
                entry["id"] = _add(app, cust, vals, marks, status, user)
            continue
        c, d = closeout.data(cid)
        new_vals = {k: v for k, v in vals.items() if v and not str(d.get(k) or "").strip()}
        new_cust = {k: v for k, v in cust.items() if v and not c.get(k)}
        new_marks = {k: v for k, v in marks.items() if v and not d.get(k)}
        entry["fills"] = len(new_vals) + len(new_cust)
        if not (new_vals or new_cust or new_marks):
            entry["fills"] = 0
        out["updated"].append(entry)
        if commit:
            _apply(cid, app, new_cust, new_vals, new_marks, status, user)
    if commit:
        db.audit(user["username"], user["role"], "Imported the PM Surya Ghar list", "pmsg",
                 f"{len(out['added'])} added, {len(out['updated'])} matched, {len(out['skipped'])} skipped")
    return out


def _add(app, cust, vals, marks, status, user):
    with db._lock:  # the next number and its row in one step, as registration.create does
        nums = [int(r["id"].split("-")[1]) for r in db.q("SELECT id FROM customers WHERE id LIKE 'SS-%'")]
        cid = f"SS-{max(nums, default=2000) + 1}"
        try:
            db.ex("""INSERT INTO customers(id,name,category,stage,workflow,last_activity,subsidy,application_no)
                     VALUES(?,?,?,?,?,?,0,?)""", (cid, cust["name"], cust["category"], "register", "rooftop_registration",
                                                  datetime.now().strftime("%d %b").lstrip("0"), app))
        except sqlite3.IntegrityError:
            raise ValueError("could not add the customers just now; please try again")
    _apply(cid, app, {k: v for k, v in cust.items() if v and k not in ("name", "category")}, vals, marks, status, user)
    return cid


def _apply(cid, app, cust, vals, marks, status, user):
    sets = {"application_no": app, **cust}
    db.ex(f"UPDATE customers SET {', '.join(k + '=?' for k in sets)} WHERE id=?", (*sets.values(), cid))
    vals = {k: v for k, v in vals.items() if v}
    if vals:
        closeout.save(cid, vals, user["username"])
    closeout.mark(cid, user["username"], **{k: v for k, v in marks.items() if v}, pmsg_imported_at=db.now())
    # the stage, and the portal status shown on Installation, as if the co-pilot had read My Application
    tracker.capture("pmsg", [{"ref": app, "status": status, "consumer_no": cust.get("consumer_no", "")}], user)


def self_check():
    assert _date("01-Jan-2026") == "2026-01-01" and _date("2026-03-04 10:20:30") == "2026-03-04" and _date("x") == ""
    assert _num("6.00") == "6" and _num("3.300") == "3.3" and _num("") == ""
    print(json.dumps({"ok": True}))


if __name__ == "__main__":
    self_check()
