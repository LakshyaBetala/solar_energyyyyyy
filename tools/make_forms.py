"""Fills the client's own close-out forms for one customer: the Work Completion Report bundle (WCR) and
MSEDCL's joint inspection report (QC), from what Solara knows about them.

The client's Word forms go in data\\formats (or the folder in SOLARA_FORMATS_DIR); a file whose name
contains "WCR" is the WCR form, one containing "QC" is the inspection form.

  python tools/make_forms.py SS-2042                 Word files
  python tools/make_forms.py SS-2042 --pdf           PDFs too (needs Microsoft Word or LibreOffice)
  python tools/make_forms.py SS-2042 --out D:\\forms  somewhere else than data\\forms\\SS-2042
  python tools/make_forms.py SS-2042 --blanks        make them even with details missing (for checking only)

A form with a detail missing is not made unless --blanks is given: a form with a blank must not go to MSEDCL.
"""
import argparse, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
from app import db, drafts, formats  # noqa: E402
from app.config import DATA  # noqa: E402


def main():
    a = argparse.ArgumentParser(description="Fill the client's WCR and QC forms for one customer.")
    a.add_argument("cid")
    a.add_argument("--pdf", action="store_true")
    a.add_argument("--out")
    a.add_argument("--blanks", action="store_true")
    a.add_argument("--only", choices=sorted(formats.FORMS))
    args = a.parse_args()
    out = Path(args.out or DATA / "forms" / args.cid)
    bad = 0
    for key in [args.only] if args.only else formats.FORMS:
        try:
            blob, empty = formats.make(args.cid, key)
        except (FileNotFoundError, ValueError, KeyError) as ex:
            print(f"  {key}: not made: {ex}")
            bad = 1
            continue
        if empty:
            print(f"  {key}: missing {', '.join(empty)}")
            if not args.blanks:
                print(f"  {key}: not made (fill these in Close-out first, or use --blanks to check the layout)")
                bad = 1
                continue
        out.mkdir(parents=True, exist_ok=True)
        p = out / f"{key}_{args.cid}.docx"
        p.write_bytes(blob)
        print(f"  {key}: {p}")
        if args.pdf:
            try:
                p.with_suffix(".pdf").write_bytes(drafts.docx_to_pdf(blob, keep=False))
                print(f"  {key}: {p.with_suffix('.pdf')}")
            except ValueError as ex:
                print(f"  {key}: no PDF: {ex}")
                bad = 1
    db.audit("tools", "supervisor", "Made the client's close-out forms", args.cid, str(out))
    return bad


if __name__ == "__main__":
    sys.exit(main())
