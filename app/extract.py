"""Document extraction.

Reads the customer's documents on disk, whatever they arrived as (a PDF with text, a
scanned PDF, or a phone photo), and turns them into fields:

- Electricity bill and bank page: labelled regexes on the PDF text layer. If the text layer
  is missing or the regexes find little, and a model key is configured, the page is read by
  the model, which must say how sure it is; anything it is unsure of is flagged.
- Aadhaar: read from the card's QR code, offline, with no model involved. The QR carries
  the name, date of birth, gender and address, and only the last 4 digits of the number.

Then cross-document rules (name agreement, PIN agreement, duplicate consumer number) score
the fields. Nothing is guessed: a value that could not be read is flagged for a person.
Values that are read cleanly fill the customer record; flagged ones fill it once confirmed.
"""
import hashlib
import base64, gzip, io, re, os, json, difflib, asyncio, sys, zlib
from pathlib import Path
from pypdf import PdfReader
from . import db, vault, valid
from .config import ROOT

ENV_FILE = ROOT / ".env"


def load_env():
    """Settings: the file kept with the data (what the app's own settings screen writes) first, then .env."""
    from .config import DATA
    for f in (DATA / "solara.env", ENV_FILE):
        if f.exists():
            for line in f.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


PAN_RE = re.compile(r"\b[A-Z]{5}[0-9]{4}[A-Z]\b")   # a Permanent Account Number: 5 letters, 4 digits, 1 letter


load_env()


# what the portals and Solara's papers need from the Aadhaar; the card's QR code gives all of it, offline
AADHAAR_NEEDS = ("aadhaar_name", "aadhaar_masked", "aadhaar_address", "aadhaar_pin", "aadhaar_district",
                 "aadhaar_dob", "aadhaar_gender")


def aadhaar_to_model():
    """May the Aadhaar card go to the AI model? Yes when AI is on, but only for a card whose QR code did not
    give everything (no QR on the photo, a blurred one, an old card): a card read in full from its QR never
    leaves this computer. SOLARA_AI_AADHAAR=0 keeps every card here; the owner then types what is missing."""
    return os.environ.get("SOLARA_AI_AADHAAR", "").lower() not in ("0", "false", "no", "off")


def llm_status():
    """AI is used when a key is in .env (a key is the opt-in); SOLARA_USE_AI=0 switches it off. With it on, the bill and the
    Aadhaar are read by the model on upload (Gemini first); the rules and the Aadhaar QR still run
    first and a value they read cleanly is not overwritten."""
    load_env()
    if os.environ.get("SOLARA_USE_AI", "").lower() in ("0", "false", "no", "off"):
        return {"enabled": False, "provider": None, "model": None}
    if os.environ.get("GEMINI_API_KEY"):
        return {"enabled": True, "provider": "gemini",
                "model": os.environ.get("SOLARA_MODEL", "gemini-3.6-flash")}
    if os.environ.get("ANTHROPIC_API_KEY"):
        return {"enabled": True, "provider": "anthropic",
                "model": os.environ.get("SOLARA_MODEL", "claude-sonnet-5-5")}
    if os.environ.get("OPENAI_API_KEY"):
        return {"enabled": True, "provider": "openai",
                "model": os.environ.get("SOLARA_MODEL", "gpt-4.1-mini")}
    return {"enabled": False, "provider": None, "model": None}


# ------------------------------- reading files -------------------------------
def pdf_text(path):
    try:
        reader = PdfReader(io.BytesIO(vault.read(Path(path))))
        return "\n".join((p.extract_text() or "") for p in reader.pages)
    except Exception as e:
        return f"__unreadable__ {e}"


def read_doc(path):
    """(text layer, page images as PIL images, problem). Photos have no text layer; scanned
    PDFs have no usable one."""
    from PIL import Image
    raw = vault.read(Path(path))
    if raw.startswith(b"%PDF"):
        try:
            reader = PdfReader(io.BytesIO(raw))
            if reader.is_encrypted:
                return "", [], ("this PDF is password-protected (e-Aadhaar is). Send a photo "
                                "or a screenshot of it instead")
            text = "\n".join((p.extract_text() or "") for p in reader.pages)
        except Exception as e:
            return "", [], f"the PDF could not be opened ({type(e).__name__})"
        import fitz
        doc = fitz.open(stream=raw, filetype="pdf")
        imgs = [Image.frombytes("RGB", (px.width, px.height), px.samples)
                for px in (doc[i].get_pixmap(dpi=200) for i in range(min(2, doc.page_count)))]
        return text, imgs, None
    try:
        im = Image.open(io.BytesIO(raw))
        im.load()
        return "", [im.convert("RGB")], None
    except Exception:
        return "", [], "this file is neither a PDF nor a photo Solara can open (send JPG, PNG or PDF)"


# ------------------------------- Aadhaar QR -------------------------------
QR_FIELDS = ["indicator", "reference", "name", "dob", "gender", "care_of", "district", "landmark",
             "house", "location", "pin", "post_office", "state", "street", "sub_district", "vtc"]


def parse_secure_qr(digits):
    """UIDAI Secure QR: a decimal number whose bytes are a gzip stream of 0xFF-separated
    fields, optionally led by a version such as "V2". The reference starts with the last 4
    digits of the Aadhaar number; the full number is never in it.
    shortcut: the UIDAI signature at the end is not verified; add it if a document's
    authenticity is ever disputed."""
    sys.set_int_max_str_digits(max(sys.get_int_max_str_digits(), 20000))
    n = int(digits)
    raw = n.to_bytes((n.bit_length() + 7) // 8, "big")
    try:
        data = gzip.decompress(raw)
    except OSError:
        data = zlib.decompress(raw)
    parts = [p.decode("iso-8859-1").strip() for p in data.split(b"\xff")]
    if parts and parts[0].startswith("V"):
        parts = parts[1:]
    f = dict(zip(QR_FIELDS, parts))
    f["last4"] = f.get("reference", "")[:4]
    return f


def parse_xml_qr(text):
    """Older printed Aadhaar QR: an XML element with attributes, including the full number,
    of which only the last 4 digits are kept."""
    a = dict(re.findall(r'(\w+)="([^"]*)"', text))
    return {"name": a.get("name", ""), "dob": a.get("dob") or a.get("yob", ""),
            "gender": a.get("gender", ""), "care_of": a.get("co", ""), "house": a.get("house", ""),
            "street": a.get("street", ""), "landmark": a.get("lm", ""), "location": a.get("loc", ""),
            "vtc": a.get("vtc", ""), "district": a.get("dist", ""), "state": a.get("state", ""),
            "pin": a.get("pc", ""), "last4": re.sub(r"\D", "", a.get("uid", ""))[-4:]}


def aadhaar_qr(images):
    import zxingcpp
    for im in images:
        for candidate in (im, im.convert("L")):
            for r in zxingcpp.read_barcodes(candidate):
                t = r.text.strip()
                try:
                    if t.isdigit() and len(t) > 200:
                        return parse_secure_qr(t)
                    if "PrintLetterBarcodeData" in t:
                        return parse_xml_qr(t)
                except Exception:
                    continue
    return None


def qr_address(q):
    parts, seen = [], set()
    for k in ("house", "street", "landmark", "location", "vtc", "post_office", "sub_district",
              "district", "state"):
        v = (q.get(k) or "").strip(" ,")
        if v and v.lower() not in seen:
            parts.append(v)
            seen.add(v.lower())
    return ", ".join(parts)


# ------------------------------- labelled regexes -------------------------------
LABELS = {
    "consumer_no": (r"Consumer\s*(?:Number|No\.?)\s*:?\s*([0-9]{8,14})", 99),
    "bill_name": (r"Consumer\s*Name\s*:?\s*([A-Z][A-Z .&'\-]{3,60})", None),
    "tariff": (r"Tariff\s*Category\s*([A-Z0-9\- ]{3,24})", 97),
    "sanctioned_load": (r"Sanctioned\s*Load\s*:?\s*([0-9.]+)\s*KW", 98),
    "meter_no": (r"Meter\s*Number\s*([A-Z/0-9]{6,24})", 96),
    "bill_mobile": (r"Registered\s*Mobile\s*([0-9]{10})", 98),
    "address": (r"Address\s+((?!Address)[A-Z0-9][A-Z0-9 ,.\-/]{10,90})", 94),
    "pin": (r"PIN\s*Code\s*([0-9]{6})", 98),
    "avg_units": (r"Average\s*Units\s*Per\s*Month\s*([0-9]+)\s*KWH", 95),
    "amount": (r"NET AMOUNT PAYABLE\s*INR\s*([0-9,.]+)", 93),
}
AADHAAR_LABELS = {
    "aadhaar_name": (r"Name\s*([A-Za-z][A-Za-z .'\-]{3,60})", 98),
    "aadhaar_masked": (r"Identity\s*Number\s*(X{4} X{4} [0-9]{4})", 99),
}
PASSBOOK_LABELS = {
    "account_holder": (r"Account\s*Holder\s*([A-Za-z][A-Za-z .'\-]{3,60})", 96),
    "account_no": (r"Account\s*Number\s*([X0-9]{6,20})", 95),
    "ifsc": (r"IFSC\s*Code\s*([A-Z]{4}0[A-Z0-9]{6})", 99),
}
OWNERSHIP_LABELS = {
    "owner_name": (r"Owner\s*Name\s*([A-Za-z][A-Za-z .'\-]{3,60})", 97),
    "property_address": (r"Property\s*Address\s+([A-Z0-9][A-Z0-9 ,.\-/]{10,90})", 95),
    "property_pin": (r"Property\s*PIN\s*([0-9]{6})", 98),
}

PRETTY = {
    "consumer_no": "Consumer number", "bill_name": "Consumer name (bill)",
    "tariff": "Tariff category", "sanctioned_load": "Sanctioned load (kW)",
    "meter_no": "Meter number", "bill_mobile": "Registered mobile",
    "address": "Billing address", "pin": "PIN code",
    "avg_units": "Average units per month", "amount": "Net amount payable",
    "bill_email": "Email on bill", "bill_district": "District (bill)", "bill_place": "Place (bill)",
    "aadhaar_name": "Name on identity document", "aadhaar_masked": "Identity number (masked)",
    "aadhaar_address": "Address on Aadhaar", "aadhaar_pin": "PIN on Aadhaar",
    "aadhaar_district": "District", "aadhaar_dob": "Date of birth", "aadhaar_gender": "Gender",
    "aadhaar_mobile": "Mobile on Aadhaar", "aadhaar_place": "Place on Aadhaar",
    "account_holder": "Bank account holder", "account_no": "Bank account (masked)",
    "ifsc": "IFSC code",
    "owner_name": "Property owner", "property_address": "Property address",
    "property_pin": "Property PIN code",
    "bill_unread": "Electricity bill", "aadhaar_unread": "Aadhaar", "passbook_unread": "Bank page",
    "pan_number": "PAN", "pan_unread": "PAN card",
}
KEY_OF = {v: k for k, v in PRETTY.items()}
ORDER = (list(LABELS) + ["bill_email", "bill_district", "bill_place"] + list(AADHAAR_LABELS) +
         ["aadhaar_address", "aadhaar_pin", "aadhaar_district", "aadhaar_dob", "aadhaar_gender", "aadhaar_mobile", "aadhaar_place"] +
         list(PASSBOOK_LABELS) + list(OWNERSHIP_LABELS) +
         ["pan_number", "bill_unread", "aadhaar_unread", "passbook_unread", "pan_unread"])


def grab(text, labels):
    out = {}
    for key, (pat, conf) in labels.items():
        m = re.search(pat, text, re.I)
        if m:
            out[key] = (" ".join(m.group(1).split()).strip(" ,."), conf)
    return out


def norm_name(n):
    return " ".join(re.sub(r"[^A-Z ]", "", (n or "").upper()).split())


def norm_cmp(a, b):
    """Same normalisation the portal applies, so pre-flight matches the real rule."""
    return norm_name(a) == norm_name(b)


def similarity(a, b):
    def toks(s):
        return [t for t in re.sub(r"[^A-Za-z ]", "", (s or "").upper()).split() if t]
    ta, tb = toks(a), toks(b)
    if not ta or not tb:
        return 0.0
    # surname and first name carry the weight; a middle name reduced to an initial is a
    # near miss, not a different person
    base = difflib.SequenceMatcher(None, " ".join(ta), " ".join(tb)).ratio()
    ends = (ta[0] == tb[0]) + (ta[-1] == tb[-1])
    return min(1.0, base * 0.6 + ends * 0.2)


def kind_of(key):
    """Which uploaded document a field is read from."""
    if key.startswith("aadhaar"):
        return "aadhaar"
    if key in LABELS or key.startswith("bill_"):
        return "bill"
    if key in PASSBOOK_LABELS or key == "passbook_unread":
        return "passbook"
    return "ownership"


FULL_AADHAAR = re.compile(r"(?<!\d)\d{4}[ -]?\d{4}[ -]?\d{4}(?!\d)")


def refuse_aadhaar_number(key, value):
    """A whole Aadhaar number is never stored. It is accepted only in the Aadhaar number box (checked,
    then cut to the last 4 digits); in any other box it is refused with a pointer to that box."""
    if key.startswith("aadhaar") and key != "aadhaar_masked" and FULL_AADHAAR.search(value or ""):
        raise ValueError("that is an Aadhaar number: type it in the Aadhaar number box under Details "
                         "(Solara checks it and keeps only the last 4 digits). This box is for the name")


def _record(customer_id):
    from . import closeout
    return closeout.data(customer_id)


def mask_account(v):
    d = re.sub(r"\D", "", v or "")
    return ("X" * 6 + d[-4:]) if len(d) >= 4 else v


# ------------------------------- the run -------------------------------
def _f(value, conf, source, status="ok", note=""):
    return {"value": value, "confidence": conf, "source": source, "status": status, "note": note}


def _unread(why):
    return _f("not read", 0, "—", "review", why)


_LOCKS = {}
MODEL_STATE = {}   # (customer, "bill"|"aadhaar") -> "" when the model read it, else why it did not


async def run(customer_id, use_llm=True, fresh=None):
    """One read at a time per customer. Without this, a slow read of the bill that started before the Aadhaar
    arrived would finish last and write over the Aadhaar's results with what it saw: no Aadhaar."""
    async with _LOCKS.setdefault(customer_id, asyncio.Lock()):
        return await _run(customer_id, use_llm, fresh)


async def _run(customer_id, use_llm=True, fresh=None):
    """fresh: the kind of document just uploaded; operator corrections to fields read from it are
    dropped (the document changed), corrections to every other field are kept."""
    c = db.one("SELECT * FROM customers WHERE id=?", (customer_id,))
    if not c:
        raise ValueError(f"unknown customer {customer_id}")
    docs = {d["kind"]: d for d in db.q("SELECT * FROM documents WHERE customer_id=?", (customer_id,))}
    if not docs.keys() & {"bill", "aadhaar", "pan"}:
        raise ValueError("no documents on file for this customer; upload the bill and Aadhaar first")
    st = llm_status()
    model = st if use_llm and st["enabled"] else None
    fields, notes = {}, []

    # ---- electricity bill (a new-connection applicant has none) ----
    bill_text = ""
    if "bill" in docs:
        bill_text, imgs, problem = read_doc(docs["bill"]["path"])
        fields.update({k: _f(v, conf, "bill") for k, (v, conf) in grab(bill_text, LABELS).items()})
        use_text = len(bill_text.strip()) >= 200
        if model and (use_text or imgs):   # every upload: the rules read first, the model fills the gaps
            try:
                got = await llm_read_cached(docs["bill"], "bill", st, text=bill_text if use_text else None,
                                            images=imgs[:1])   # the image too: a Marathi bill's text layer is glyph soup
                merge_model(fields, got, st)
                notes.append(f"bill read with {st['provider']}")
                MODEL_STATE[(customer_id, "bill")] = ""
            except Exception as e:
                notes.append(f"model pass skipped: {type(e).__name__}")
                MODEL_STATE[(customer_id, "bill")] = type(e).__name__
        if not any(k in fields for k in ("consumer_no", "bill_name")):
            fields["bill_unread"] = _unread(
                problem or ("the bill could not be read automatically. " +
                            ("Upload the PDF from the MSEDCL website, or a sharper photo" if model
                             else "Photos need the AI model key; type the consumer number and name")))

    # ---- Aadhaar: QR first, offline ----
    full_aadhaar = None
    if "aadhaar" in docs:
        text, imgs, problem = read_doc(docs["aadhaar"]["path"])
        q = aadhaar_qr(imgs) if imgs else None
        if q and q.get("name"):
            src = "Aadhaar QR"
            fields["aadhaar_name"] = _f(q["name"], 99, src)
            if q.get("last4"):
                fields["aadhaar_masked"] = _f(f"XXXX XXXX {q['last4']}", 99, src)
            for key, val in (("aadhaar_address", qr_address(q)), ("aadhaar_pin", q.get("pin")),
                             ("aadhaar_district", q.get("district")), ("aadhaar_dob", q.get("dob")),
                             ("aadhaar_gender", q.get("gender"))):
                if val:
                    fields[key] = _f(val, 99, src)
        else:
            got = grab(text, AADHAAR_LABELS)
            fields.update({k: _f(v, conf, "identity") for k, (v, conf) in got.items()})
        lacking = [k for k in AADHAAR_NEEDS if k not in fields]
        if model and not lacking:
            notes.append("Aadhaar read in full from its QR code on this computer; not sent to the AI model")
        if model and lacking and aadhaar_to_model() and (imgs or text):   # the model reads only a card the QR did not cover
            try:
                got = await llm_read_cached(docs["aadhaar"], "aadhaar", st, text=text[:2000] or None, images=imgs[:2])
                got, full_aadhaar = split_aadhaar(got)
                merge_model(fields, got, st)
                notes.append(f"Aadhaar read with {st['provider']}")
                MODEL_STATE[(customer_id, "aadhaar")] = ""
            except Exception as e:
                notes.append(f"model pass skipped: {type(e).__name__}")
                MODEL_STATE[(customer_id, "aadhaar")] = type(e).__name__
        if not any(k in fields for k in ("aadhaar_name", "aadhaar_masked")):
            fields["aadhaar_unread"] = _unread(
                problem or "the QR code on the Aadhaar could not be read. Take a straight, "
                           "sharp photo of the side with the QR code, or type the name")

    # ---- bank page ----
    if "passbook" in docs:
        text, imgs, problem = read_doc(docs["passbook"]["path"])
        got = {k: _f(v, conf, "passbook") for k, (v, conf) in grab(text, PASSBOOK_LABELS).items()}
        if len(got) < 2 and model and imgs:
            try:
                merge_model(got, await llm_read("passbook", st, images=imgs[:1]), st)
                notes.append(f"bank page read with {st['provider']}")
            except Exception as e:
                notes.append(f"model pass skipped: {type(e).__name__}")
        if "account_no" in got:
            got["account_no"]["value"] = mask_account(got["account_no"]["value"])
        fields.update(got)
        if not got:
            fields["passbook_unread"] = _unread(
                problem or ("the bank page could not be read" +
                            ("" if model else "; photos need the AI model key")))

    if "ownership" in docs:
        text, _, _ = read_doc(docs["ownership"]["path"])
        fields.update({k: _f(v, conf, "ownership proof") for k, (v, conf) in
                       grab(text, OWNERSHIP_LABELS).items()})
        if "property_address" in fields:
            # the PIN sits in its own field; drop it if the text layer ran it onto the address
            fields["property_address"]["value"] = re.sub(
                r"\s*\b\d{6}$", "", fields["property_address"]["value"])
        on, an = fields.get("owner_name", {}).get("value"), fields.get("aadhaar_name", {}).get("value")
        if on and an and not norm_cmp(on, an):
            fields["owner_name"]["status"] = "review"
            fields["owner_name"]["note"] = f"Identity document reads “{an}”."

    # ---- PAN card (optional): its number, and nothing else from the card ----
    if "pan" in docs:
        text, imgs, problem = read_doc(docs["pan"]["path"])
        m = PAN_RE.search((text or "").upper())
        if m:
            fields["pan_number"] = _f(m.group(0), 97, "PAN card")
        elif model and imgs:   # a photo or a scan: no text to read, so the model reads the one number
            try:
                v = (await llm_read_cached(docs["pan"], "pan", st, images=imgs[:1]) or {}).get("pan_number")
                val = re.sub(r"\s", "", str(v.get("value") if isinstance(v, dict) else v or "")).upper()
                if PAN_RE.fullmatch(val):
                    ok_ = bool(v.get("sure", True)) if isinstance(v, dict) else True
                    fields["pan_number"] = _f(val, 90 if ok_ else 50, st["provider"], "ok" if ok_ else "review",
                                              "" if ok_ else "The model was not sure of this; check it on the card.")
                notes.append(f"PAN card read with {st['provider']}")
            except Exception as e:
                notes.append(f"model pass skipped: {type(e).__name__}")
        if "pan_number" not in fields:
            fields["pan_unread"] = _unread(problem or "the PAN number could not be read from this file. Type it under Details")

    # ---- cross-document rules ----
    bn, an = fields.get("bill_name", {}).get("value"), fields.get("aadhaar_name", {}).get("value")
    if bn and an:
        sim = similarity(bn, an)
        fields["bill_name"]["confidence"] = int(round(sim * 100))
        if sim < 0.97:
            fields["bill_name"]["status"] = "review"
            fields["bill_name"]["note"] = (f"Does not match the identity document, which reads "
                                           f"“{an}”. The portal validates against the "
                                           f"bill, so the bill spelling is what must be filed.")
    if fields.get("pin", {}).get("value") and c["pin"] and fields["pin"]["value"] != c["pin"]:
        fields["pin"]["status"] = "review"
        fields["pin"]["note"] = f"CRM record holds {c['pin']}."
    cno = fields.get("consumer_no", {}).get("value") or c["consumer_no"]
    # conflicts between documents, and between a document and what a person already entered
    if fields.get("pin") and fields.get("aadhaar_pin") and fields["pin"]["value"] != fields["aadhaar_pin"]["value"]:
        fields["aadhaar_pin"]["status"] = "review"
        fields["aadhaar_pin"]["note"] = (f"The bill's PIN is {fields['pin']['value']}. Confirm only if "
                                         "the customer lives elsewhere; the bill PIN is what is filed.")
    if fields.get("consumer_no") and c["consumer_no"] and fields["consumer_no"]["value"] != c["consumer_no"]:
        fields["consumer_no"]["status"] = "review"
        fields["consumer_no"]["note"] = f"The record already holds {c['consumer_no']}."
    _, rec = _record(customer_id)
    rec_mobile = re.sub(r"\D", "", rec.get("mobile") or "")[-10:]
    if fields.get("bill_mobile") and len(rec_mobile) == 10 and fields["bill_mobile"]["value"] != rec_mobile:
        fields["bill_mobile"]["status"] = "review"
        fields["bill_mobile"]["note"] = f"The record holds {rec_mobile}, typed by hand."
    dupes = db.q("SELECT id FROM customers WHERE consumer_no=? AND id<>?", (cno, customer_id)) if cno else []
    if dupes:
        fields.setdefault("consumer_no", _f(cno, 99, "bill"))
        fields["consumer_no"]["status"] = "review"
        fields["consumer_no"]["note"] = "Same consumer number appears on " + \
                                        ", ".join(d["id"] for d in dupes)

    # a person's corrections survive a re-read, unless the document they corrected was replaced
    for r in saved(customer_id):
        key = KEY_OF.get(r["field"])
        newer = (r["ts"] or "") >= ((docs.get(kind_of(key)) or {}).get("uploaded_at") or "")  # not for a replaced document
        if key and r["note"].startswith("Checked by") and kind_of(key) != fresh and key in PRETTY and newer:
            fields[key] = _f(r["value"], 100, r["source"], "ok", r["note"])
    if "aadhaar_name" in fields and fields["aadhaar_name"]["status"] == "ok":
        fields.pop("aadhaar_unread", None)
    if "consumer_no" in fields and fields["consumer_no"]["status"] == "ok":
        fields.pop("bill_unread", None)
    db.ex("DELETE FROM extractions WHERE customer_id=?", (customer_id,))
    rows = []
    for k in ORDER:
        if k in fields:
            f = fields[k]
            db.ex("""INSERT INTO extractions(customer_id,field,value,confidence,source,status,note,ts)
                     VALUES(?,?,?,?,?,?,?,?)""",
                  (customer_id, PRETTY[k], f["value"], f["confidence"], f["source"], f["status"],
                   f["note"], db.now()))
            rows.append({"key": k, "field": PRETTY[k], **f})
    # a new upload of the bill or the Aadhaar refreshes the details from it
    apply_to_record(customer_id, overwrite=fresh in ("bill", "aadhaar"))
    m = fields.get("aadhaar_masked") or {}
    if full_aadhaar and m.get("status") == "ok" and str(m.get("value", "")).endswith(full_aadhaar[-4:]):
        from . import closeout
        closeout.mark(customer_id, "extraction", aadhaar_enc=vault.seal(full_aadhaar))   # encrypted; never logged
    model_note = "; ".join(notes) or None
    db.audit("agent", "agent", "Document extraction", customer_id,
             f"{len(rows)} fields, {sum(1 for r in rows if r['status'] == 'review')} flagged" +
             (f", {model_note}" if model_note else ""))
    return {"customer_id": customer_id, "fields": rows, "model": model_note, "llm": st,
            "chars_parsed": len(bill_text),
            "documents": [{"kind": k, "filename": d["filename"], "bytes": d["bytes"]}
                          for k, d in docs.items()]}


# ------------------------------- the model -------------------------------
PROMPTS = {
    "pan": ("an Indian PAN card", "pan_number (the 10-character Permanent Account Number exactly as printed; nothing else from the card)"),
    "bill": ("an Indian electricity bill", "consumer_no, bill_name, tariff, sanctioned_load "
             "(number, kW), meter_no, bill_mobile, bill_email, address, pin, bill_district (the district of "
             "the address), bill_place (the village, town or area of the address, one short name), avg_units"),
    "aadhaar": ("an Indian Aadhaar card or its printout (either side)",
                "aadhaar_name, aadhaar_address, aadhaar_pin, aadhaar_district, aadhaar_dob, aadhaar_gender, "
                "aadhaar_mobile (only if a full 10-digit mobile number is printed), "
                "aadhaar_place (the village, town or area of the address, one short name), "
                "aadhaar_number (the 12-digit Aadhaar number exactly as printed)"),
    "passbook": ("the first page of an Indian bank passbook or a cancelled cheque",
                 "account_holder, account_no, ifsc"),
    "serial": ("a photo of the label on a solar PV module or inverter", "serial (the serial number, "
               "often after S/N or Serial No.)"),
    "inverter": ("a photo of the rating label on a grid-tied solar inverter",
                 "inverter_make (the company name printed on it, e.g. POLYCAB, in capitals as printed), "
                 "inverter_kva (the rated output power as a number in kVA: 3300 VA is 3.3; if only watts are given use that, 3000 W is 3), "
                 "inverter_phase (exactly \"Single phase\" for a 220/230/240 V AC output, \"Three phase\" for a 380/400/415 V AC output), "
                 "serial (the long serial number printed under the model name)"),
    "panels": ("one photo (the first picture) of solar panels, each with a QR code and a printed panel number; the next pictures, if any, are its four quarters enlarged",
               "panel_numbers (a JSON array with the serial number printed on or beside every panel's QR code, usually 16 characters, digits and sometimes leading letters such as WS11269080841599, each distinct number once, exactly as printed, no spaces; leave out a number you cannot read clearly)"),
}
STRICT = {"consumer_no", "bill_name", "pin", "bill_mobile", "aadhaar_name", "aadhaar_pin", "aadhaar_masked"}
_LLM_CACHE = {}   # one model call per document version: uploading the Aadhaar does not re-read the bill


GEMINI_BACKUP = [m.strip() for m in os.environ.get("SOLARA_MODEL_BACKUP",
                                                   "gemini-3-flash-preview,gemini-flash-lite-latest").split(",") if m.strip()]
GEMINI_TIMEOUT = 25   # seconds per try; the bill usually takes 3-8


def gemini_keys():
    """GEMINI_API_KEY holds one or more keys, comma-separated; quotes around each are tolerated."""
    return [k for k in (x.strip(" \"'") for x in os.environ.get("GEMINI_API_KEY", "").split(",")) if k]


async def llm_read_cached(doc, kind, st, **kw):
    # the stored file itself, not its time: a new upload in the same second is still a new document
    key = (hashlib.sha1(Path(doc["path"]).read_bytes()).hexdigest(), kind, st["provider"], st["model"])
    if key not in _LLM_CACHE:
        _LLM_CACHE[key] = await llm_read(kind, st, **kw)
    return _LLM_CACHE[key]


def split_aadhaar(got):
    """(fields with the number masked, the full 12-digit number or None). The full number is returned only
    when it passes the format and check-digit test; it is stored encrypted, never in the extraction rows."""
    v = (got or {}).get("aadhaar_number")
    d = re.sub(r"\D", "", str(v.get("value") if isinstance(v, dict) else v or ""))
    out = {k: x for k, x in (got or {}).items() if k != "aadhaar_number"}
    full = None
    try:
        valid.aadhaar_number(d)
        full = d
    except ValueError:
        pass
    if len(d) >= 4:
        sure = bool(isinstance(v, dict) and v.get("sure")) and (full is not None or len(d) == 4)
        out["aadhaar_masked"] = {"value": f"XXXX XXXX {d[-4:]}", "sure": sure}
    return out, full


def _jpeg64(im):
    im = im.copy()
    im.thumbnail((1600, 1600))
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=85)
    return base64.b64encode(buf.getvalue()).decode()


async def llm_read(kind, st, text=None, images=None):
    """Ask the model for the fields, each with how sure it is."""
    what, keys = PROMPTS[kind]
    ask = (f"This is {what}. Reply with JSON only, no prose. For each of these keys: {keys} "
           'give {"value": <exact text as printed, or null if absent>, "sure": <true only if you '
           'can read it clearly>}.')
    ask += ("\n\nTEXT:\n" + text[:6000]) if text else ""
    b64s = [_jpeg64(im) for im in images or []]
    import httpx
    async with httpx.AsyncClient(timeout=60) as cl:
        if st["provider"] == "gemini":
            parts = [{"text": ask}] + [{"inline_data": {"mime_type": "image/jpeg", "data": b}} for b in b64s]
            # GEMINI_API_KEY may hold several keys, comma-separated, each from its own Google project with its own
            # quota and capacity. A rate limit (429), a busy model (5xx) or a timeout on one key is tried on the next
            # key; when every key fails, the next backup model is tried. shortcut: in order every call, no memory.
            r, err = None, None
            for model in dict.fromkeys([st["model"], *GEMINI_BACKUP]):
                for key in gemini_keys():
                    try:
                        r = await cl.post(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                                          headers={"x-goog-api-key": key}, timeout=GEMINI_TIMEOUT,
                                          json={"contents": [{"parts": parts}],
                                                "generationConfig": {"responseMimeType": "application/json", "temperature": 0}})
                    except httpx.TransportError as ex:   # timeouts included
                        err, r = ex, None
                        continue
                    if r.status_code != 429 and r.status_code < 500:
                        break
                if r is not None and r.status_code != 429 and r.status_code < 500:
                    break
            if r is None:
                raise err
            r.raise_for_status()
            out = r.json()["candidates"][0]["content"]["parts"][0]["text"]
        elif st["provider"] == "anthropic":
            content = [{"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": b}}
                       for b in b64s] + [{"type": "text", "text": ask}]
            r = await cl.post("https://api.anthropic.com/v1/messages",
                              headers={"x-api-key": os.environ["ANTHROPIC_API_KEY"],
                                       "anthropic-version": "2023-06-01"},
                              json={"model": st["model"], "max_tokens": 900,
                                    "messages": [{"role": "user", "content": content}]})
            r.raise_for_status()
            out = r.json()["content"][0]["text"]
        else:
            content = [{"type": "text", "text": ask}] + [
                {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + b}} for b in b64s]
            r = await cl.post("https://api.openai.com/v1/chat/completions",
                              headers={"Authorization": f"Bearer {os.environ['OPENAI_API_KEY']}"},
                              json={"model": st["model"], "max_tokens": 900,
                                    "messages": [{"role": "user", "content": content}]})
            r.raise_for_status()
            out = r.json()["choices"][0]["message"]["content"]
    m = re.search(r"\{.*\}", out, re.S)
    return json.loads(m.group(0)) if m else {}


def merge_model(fields, got, st):
    """The rules and the QR read first. The model fills what they missed (unsure values are flagged);
    where it disagrees with a value they read, only the identifying fields in STRICT are flagged."""
    for k, v in (got or {}).items():
        if k not in PRETTY:
            continue
        val, sure = (v.get("value"), v.get("sure")) if isinstance(v, dict) else (v, True)
        if val in (None, ""):
            continue
        val = " ".join(str(val).split())
        if k in fields:
            if k in STRICT and val.upper() != str(fields[k]["value"]).upper():
                fields[k]["status"] = "review"
                fields[k]["note"] = (fields[k]["note"] + " " if fields[k]["note"] else "") + \
                                    f"The model read this as “{val}”."
            fields[k]["source"] += f" + {st['provider']}"
        else:
            fields[k] = _f(val, 90 if sure else 50, st["provider"], "ok" if sure else "review",
                           "" if sure else "The model was not sure of this; check it on the document.")


# ------------------------------- into the record -------------------------------
def apply_to_record(customer_id, only=None, overwrite=False):
    """Copy extracted values into the customer record. Flagged values are skipped until a
    person confirms them; by default nothing already in the record is overwritten."""
    from . import closeout
    rows = {KEY_OF.get(r["field"]): r for r in saved(customer_id)}
    read = {k: r["value"] for k, r in rows.items() if k and r["status"] != "review" and r["value"] != "not read"}
    ok = {k: v for k, v in read.items() if only is None or k in only}
    c = db.one("SELECT * FROM customers WHERE id=?", (customer_id,))
    cols = {}
    for key, col in (("consumer_no", "consumer_no"), ("aadhaar_name", "aadhaar_name")):
        if key in ok:
            cols[col] = ok[key]
    if "aadhaar_address" in ok or "address" in ok:
        cols["address"] = ok.get("address") or ok.get("aadhaar_address")  # the premises is on the bill
    if "aadhaar_pin" in ok or "pin" in ok:
        cols["pin"] = ok.get("pin") or ok.get("aadhaar_pin")
    if "account_no" in ok and "ifsc" in ok:
        cols["bank"] = f"{ok['account_no']} / {ok['ifsc']}"
    district = valid.district(read.get("bill_district") or read.get("aadhaar_district") or "", strict=False)
    place = read.get("bill_place") or read.get("aadhaar_place")
    if place and ok.keys() & {"bill_place", "aadhaar_place", "bill_district", "aadhaar_district"}:
        cols["place"] = place.title() + (f", {district}" if district and district.lower() != place.lower() else "")
    if "bill_name" in ok or "aadhaar_name" in ok:
        # the bill is the ground truth (the portal matches the DISCOM's records); the Aadhaar when the bill has none
        cols["name"] = read.get("bill_name") or read.get("aadhaar_name")
    for col, v in cols.items():
        if v and (overwrite or not c[col]):
            db.ex(f"UPDATE customers SET {col}=? WHERE id=?", (v, customer_id))
    _, d = closeout.data(customer_id)
    def checked(fn, *keys):   # the first value that passes the check, or None
        for k in keys:
            try:
                if v := fn(ok.get(k) or ""):
                    return v
            except ValueError:
                pass
        return None
    extra = {"email": checked(valid.email, "bill_email"), "sanctioned_load": ok.get("sanctioned_load"),
             "tariff": ok.get("tariff"),
             # the bill's district first (the premises), the Aadhaar's when the bill gives none
             "district": district if ok.keys() & {"bill_district", "aadhaar_district"} else None,
             "aadhaar_last4": (ok.get("aadhaar_masked") or "")[-4:] or None}
    # the mobile and email the owner typed are the ones the OTP and mail go to: a bill never replaces them
    extra["pan"] = ok.get("pan_number")
    extra = {k: v for k, v in extra.items() if v and ((overwrite and k != "email") or not d.get(k))}
    if only is None or only & {"bill_mobile", "aadhaar_mobile"}:
        # the bill's mobile, as printed even when partly hidden (90xxxxxx32); else a full one on the Aadhaar; else N/A.
        # A full number already on file (typed by the owner: the OTP goes to it) is never replaced.
        bill_m = (read.get("bill_mobile") or "").replace(" ", "")
        mob = (checked(valid.mobile, "aadhaar_mobile") or checked(valid.mobile, "bill_mobile")   # the Aadhaar's first (the owner's rule), then a full one on the bill
               or (bill_m if valid.mobile_masked(bill_m) else None) or "N/A")
        try:
            have_full = bool(valid.mobile(d.get("mobile") or ""))
        except ValueError:
            have_full = False
        if not have_full and mob != d.get("mobile"):
            extra["mobile"] = mob
    if extra:
        closeout.save(customer_id, extra, "extraction")


def confirm(customer_id, key, value, user):
    """A person checked a field against the document: store their value and file it. The source
    and what was read are kept in the note. An unread document is resolved by typing the field
    it should have given."""
    label = PRETTY.get(key)
    row = db.one("SELECT * FROM extractions WHERE customer_id=? AND field=?", (customer_id, label))         if label else None
    if not row:
        raise KeyError(key)
    from . import valid
    value = " ".join(valid.text(value, "value").split())
    if not value:
        raise ValueError("enter the value as it appears on the document")
    refuse_aadhaar_number(key, value)
    if key in ("aadhaar_name", "bill_name", "owner_name", "account_holder"):
        value = valid.name(value, "the name")
    elif key == "aadhaar_masked":
        value = f"XXXX XXXX {valid.aadhaar_any(value)}"   # a full number is checked, then only 4 digits kept
    elif key in ("pin", "aadhaar_pin", "property_pin"):
        value = valid.pin(value)
    elif key == "ifsc":
        value = valid.ifsc(value)
    elif key == "consumer_no":
        value = valid.consumer_no(value)
    elif key == "bill_mobile":
        value = valid.mobile(value)
    if key == "aadhaar_unread":
        real = "aadhaar_name"  # typed text becomes the name, so it is checked as a name below
    elif key == "bill_unread":
        real = "consumer_no"
        try:
            value = valid.consumer_no(value)
        except ValueError:
            raise ValueError("type the 12-digit consumer number printed on the bill; the name goes in Details")
    else:
        real = key
    if real == "aadhaar_name":
        value = valid.name(value, "the name on the Aadhaar")
    was = row["value"] if row["value"] != "not read" else None
    note = f"Checked by {user['name']}" + (f" (read as “{was}”)" if was and was != value else "")
    if real != key:
        db.ex("DELETE FROM extractions WHERE customer_id=? AND field=?", (customer_id, label))
        db.ex("""INSERT INTO extractions(customer_id,field,value,confidence,source,status,note,ts)
                 VALUES(?,?,?,?,?,?,?,?)""",
              (customer_id, PRETTY[real], value, 100, "typed from the document", "ok", note, db.now()))
    else:
        db.ex("""UPDATE extractions SET value=?, status='ok', confidence=100, note=?, ts=?
                 WHERE customer_id=? AND field=?""", (value, note, db.now(), customer_id, label))
    apply_to_record(customer_id, only={real, "account_no", "ifsc"}, overwrite=True)
    db.audit(user["username"], user["role"], "Confirmed extracted field", customer_id, PRETTY[real])


def saved(customer_id):
    return db.q("SELECT * FROM extractions WHERE customer_id=? ORDER BY id", (customer_id,))


def filing_values(customer_id):
    """What the agent should type into the portal, as decided by extraction."""
    rows = {r["field"]: r for r in saved(customer_id)}
    g = lambda k: (rows.get(k) or {}).get("value")
    return {
        "consumer_no": g("Consumer number"),
        "mobile": g("Registered mobile"),
        "bill_name": g("Consumer name (bill)"),
        "aadhaar_name": g("Name on identity document"),
        "address": g("Billing address"),
        "pin": g("PIN code"),
        "bank": f"{g('Bank account (masked)')} / {g('IFSC code')}",
        "load": g("Sanctioned load (kW)"),
        "roof_area": "41",  # sandbox agent only: the sandbox portal requires a roof area
        "owner_name": g("Property owner"),
        "owner_address": g("Property address"),
        "owner_pin": g("Property PIN code"),
        "flagged": [r["field"] for r in saved(customer_id) if r["status"] == "review"],
    }


if __name__ == "__main__":
    db.seed()
    print(json.dumps(asyncio.run(run("SS-2045")), indent=1, ensure_ascii=False))
