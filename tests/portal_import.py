"""Customers already on PM Surya Ghar, brought in from the portal's My Applications list (CSV). No server needed.

  python tests/portal_import.py

- the preview saves nothing; Import adds new customers with the list's details and their portal stage;
- a customer Solara already has keeps what was typed; only blanks are filled; a second import changes nothing;
- installed before Solara: only the MSEDCL close-out is left; the hidden mobile is never taken;
- a file that is not the list, a bad application number and a repeated row are refused with a reason.
Synthetic data only, on its own throwaway data folder.
"""
import csv, io, os, sys, tempfile
sys.path.insert(0, ".")
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
os.environ["SOLARA_DATA"] = tempfile.mkdtemp(prefix="solara-import-")
os.environ["SOLARA_USE_AI"] = "0"
from app import db, closeout, filing, portal_import  # noqa: E402

PASS, FAIL = [], []


def check(name, ok, detail=""):
    (PASS if ok else FAIL).append(name)
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))


HEAD = list(portal_import.COL.values())
C = portal_import.COL


def row(**kw):
    r = {h: "" for h in HEAD}
    r.update({C["category"]: "Residential", C["district"]: "PUNE", C["agreement"]: "Yes", C["loan"]: "No"})
    r.update({C[k]: v for k, v in kw.items()})
    return r


def sheet(rows):
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=HEAD)
    w.writeheader()
    w.writerows(rows)
    return ("﻿" + buf.getvalue()).encode("utf-8")


db.seed()
U = {"username": "r.deshmukh", "role": "supervisor"}
known = db.one("SELECT id, name, application_no FROM customers WHERE application_no IS NOT NULL")
closeout.save(known["id"], {"module_make": "Typed Make"}, "test")
rows = [
    row(app="NP-MHSED26-90000001", name="Kavita Ramesh Joshi", status="Subsidy Disbursal", mobile="******4321",
        consumer="'170099990001", address="12 Test Lane, Kothrud", submitted="03-Jan-2026", consent="05-Jan-2026",
        agreement_on="06-Jan-2026", proposed="3.300", installed_kw="3.300", installed_on="10-Feb-2026",
        module_make="Waaree Energies", module_wp="550.000", module_count="6.00",
        serials="WS11269080841501,WS11269080841502,WS11269080841503,WS11269080841504,WS11269080841505,WS11269080841506",
        inverter_kw="3.000000", inverter_make="Polycab", inverter_qty="1.000000", inspection="Approved",
        disbursed_on="2026-03-20 10:00:00", loan="Yes", loan_on="08-Jan-2026", loan_bank="Bank of Maharashtra"),
    row(app="NP-MHSED26-9000002", name="Suresh Patil", status="Installation", consumer="170099990002",
        proposed="5.000", submitted="10-Nov-2026", consent="12-Nov-2026", agreement_on="13-Nov-2026"),
    row(app=known["application_no"], name=known["name"], status="Installation", module_make="Portal Make", module_wp="540"),
    row(app="NP-MHSED26-123456", name="Bad Number", status="Installation"),
    row(app="NP-MHSED26-9000002", name="Suresh Patil", status="Installation"),
]
blob = sheet(rows)
before = db.one("SELECT COUNT(*) k FROM customers")["k"]

print("\n  -- preview")
p = portal_import.run(blob, U, commit=False)
check("the preview saves nothing", db.one("SELECT COUNT(*) k FROM customers")["k"] == before and not p["committed"])
check("the preview counts 2 new, 1 already in Solara, 2 refused",
      (len(p["added"]), len(p["updated"]), len(p["skipped"])) == (2, 1, 2), str(p["skipped"]))
check("a short application number and a repeated row are refused with a reason",
      any("7 or 8 digits" in s["why"] for s in p["skipped"]) and any("twice" in s["why"] for s in p["skipped"]))

print("\n  -- import")
r = portal_import.run(blob, U, commit=True)
k = {e["application_no"]: e["id"] for e in r["added"]}
kav, sur = k["NP-MHSED26-90000001"], k["NP-MHSED26-9000002"]
c, d = closeout.data(kav)
check("a new customer gets the list's details", c["consumer_no"] == "170099990001" and c["kw"] == 3.3 and d["module_wp"] == "550"
      and d["module_count"] == "6" and len(closeout.serials(d)) == 6 and d["inverter_make"] == "Polycab" and d["inverter_qty"] == "1",
      str({x: d.get(x) for x in ("module_wp", "module_count", "inverter_qty")}))
check("the installation date becomes the invoice date; the loan is marked filed", d["invoice_date"] == "2026-02-10" and d["loan_at"] == "2026-01-08")
check("the hidden mobile (******4321) is not taken", not d.get("mobile"))
check("subsidy paid on the portal: the customer is at 'disbursed'", c["stage"] == "disbursed", c["stage"])
check("installed before Solara: only the MSEDCL close-out is left", filing.backlog(c, d) and filing.status(kav)["next"]["act"] != "sfr")
c2, d2 = closeout.data(sur)
check("installation still to do: the customer starts at the site visit, agreement marked uploaded",
      c2["stage"] == "install" and d2.get("agreement_uploaded_at") == "2026-11-13" and not filing.backlog(c2, d2), c2["stage"])
ck, dk = closeout.data(known["id"])
check("a customer Solara already has keeps what was typed; blanks are filled",
      dk["module_make"] == "Typed Make" and dk["module_wp"] == "540", str((dk.get("module_make"), dk.get("module_wp"))))

print("\n  -- again")
r2 = portal_import.run(blob, U, commit=True)
check("a second import adds no one and fills nothing", not r2["added"] and all(e["fills"] == 0 for e in r2["updated"]))
check("the import is in the audit trail", db.one("SELECT 1 FROM audit WHERE action='Imported the PM Surya Ghar list'") is not None)

print("\n  -- wrong files")
for name, bad, want in (("a file with other columns", b"Name,Phone\nA,1\n", "not the PM Surya Ghar"),
                        ("an empty file", b"", "not the PM Surya Ghar")):
    try:
        portal_import.run(bad, U)
        check(f"{name} is refused", False)
    except ValueError as ex:
        check(f"{name} is refused", want in str(ex), str(ex))

print(f"\n  {len(PASS)} passed, {len(FAIL)} failed")
sys.exit(1 if FAIL else 0)
