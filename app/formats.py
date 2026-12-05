"""The client's own close-out forms, filled the way their Excel mail merge fills them.

The client keeps two Word forms with blanks written as <<Column name>>, the column names of their
"Project Monitoring" sheet:
- the Work Completion Report bundle (WCR, guarantee, Aadhaar copy, Annexure-I, Proforma-A, DCR declaration);
- MSEDCL's joint inspection (QC) report, filled before the inspecting engineer's visit.

Solara fills the same blanks from the customer's record. The forms are the client's files and may
carry a past customer's details (the WCR form holds an Aadhaar card picture), so they are kept with
the data (data/formats, or SOLARA_FORMATS_DIR) and never in the repository. The picture after the
Aadhaar number is always replaced: with this customer's Aadhaar, or a blank one.
"""
import html, io, os, re, zipfile
from pathlib import Path
from . import closeout, db, vault
from .config import DATA
from .drafts import _esc

FORMS = {"wcr": "WCR", "qc": "QC"}   # key -> what the client's file name contains
TITLES = {"wcr": ("WCR bundle", "6 parts, with the Aadhaar copy"),
          "qc": ("QC inspection report", "MSEDCL joint inspection")}
SOURCE = {  # blank -> the close-out field it prints, for saying what is missing
    "consumermobile": "mobile", "modulemake": "module_make", "modulecapacity": "module_wp",
    "noofmodules": "module_count", "moduleserial": "module_serials", "noofstrings": "strings",
    "invertermake": "inverter_make", "inverterrating": "inverter_kw", "bunumber": "billing_unit",
    "sanctionedload": "sanctioned_load", "1ph/3ph": "phase", "tariffcat": "tariff", "metermake": "meter_make",
    "meterclass": "meter_class", "metercapacity": "meter_capacity", "meterconstant": "meter_constant",
    "meterserial": "meter_serial", "sanctionnumber": "sanction_no", "sanctiondate": "sanction_date"}
OTHER = {"name": "Name (upload the bill)", "address": "Address (upload the bill)",
         "consumernumber": "Consumer no. (upload the bill)",
         "consumeraadhar": "Full Aadhaar number (upload the Aadhaar in Registration)",
         "capacity": "Wattage and no. of modules", "totalcapacity": "Wattage and no. of modules"}
T = re.compile(r"(<w:t(?: [^>]*)?>)([^<]*)(</w:t>)")
BLANK = re.compile(r"<<\s*([^<>]+?)\s*>>")
BREAK = '</w:t><w:br/><w:t xml:space="preserve">'
OPTIONAL = {"moduleserialremaining"}   # empty when there is only one module
PHASE = {"Single phase": "1ph", "Three phase": "3ph"}
PASTE_HERE = re.compile(r"Upload Xerox of AADHAR CARD HERE\s*SHOULD BE SELF ATTESTED BY CONSUMER", re.I)


def folder():
    return Path(os.environ.get("SOLARA_FORMATS_DIR") or DATA / "formats")


def template(key):
    hits = sorted(p for p in folder().glob("*.docx") if FORMS[key].lower() in p.name.lower() and not p.name.startswith("~$"))
    if not hits:
        raise FileNotFoundError(f"no {FORMS[key]} form: put the client's Word file (its name containing "
                                f"'{FORMS[key]}') in {folder()}")
    return hits[0]


def norm(name):
    return re.sub(r"\s+", "", name).lower()


def values(c, d, aadhaar, split_serials):
    """Each blank's value, by its normalised column name. split_serials: the QC form prints the first
    serial in its table and the rest under the remarks, as the client's QC sheet does."""
    wp, cap = d.get("module_wp"), closeout.capacity(d)
    lines = [f"{s} ({wp} Wp)" for s in closeout.serials(d)]
    return {
        "name": c["aadhaar_name"] or c["name"],
        "address": ", ".join(x for x in (c["address"], c["pin"]) if x),
        "consumernumber": c["consumer_no"], "consumermobile": d.get("mobile"), "consumeraadhar": aadhaar,
        "capacity": f"{cap:g}" if cap else "", "totalcapacity": f"{cap:g}" if cap else "",
        "modulemake": d.get("module_make"), "modulecapacity": wp, "noofmodules": d.get("module_count"),
        "moduleserial": "\n".join(lines[:1] if split_serials else lines),
        "moduleserialremaining": "\n".join(lines[1:]) if split_serials else "",
        "noofstrings": d.get("strings"),
        "invertermake": d.get("inverter_make"), "inverterrating": d.get("inverter_kw"),
        "bunumber": d.get("billing_unit"), "sanctionedload": d.get("sanctioned_load"),
        "1ph/3ph": PHASE.get(d.get("phase"), d.get("phase")), "tariffcat": d.get("tariff"),
        "metermake": d.get("meter_make"), "meterclass": d.get("meter_class"),
        "metercapacity": d.get("meter_capacity"), "meterconstant": d.get("meter_constant"),
        "meterserial": d.get("meter_serial"),
        "sanctionnumber": d.get("sanction_no"), "sanctiondate": closeout._date(d.get("sanction_date")),
    }


def _sub(xml, pattern, value_for):
    """Each match of pattern in the document's text replaced by value_for(match), even where Word split
    the text over several runs (spell-check marks do that). The runs keep their formatting; a value's
    line breaks become Word line breaks."""
    runs = list(T.finditer(xml))
    texts = [html.unescape(r.group(2)) for r in runs]
    starts = [0]
    for t in texts:
        starts.append(starts[-1] + len(t))
    new, changed = list(texts), set()
    for m in reversed(list(pattern.finditer("".join(texts)))):   # last first: earlier offsets stay valid
        v, (s, e) = value_for(m), m.span()
        covered = [i for i in range(len(runs)) if starts[i] < e and starts[i + 1] > s]
        for i in reversed(covered):
            a, b = max(s, starts[i]) - starts[i], min(e, starts[i + 1]) - starts[i]
            new[i] = new[i][:a] + (v if i == covered[0] else "") + new[i][b:]
            changed.add(i)
    out, last = [], 0
    for i in sorted(changed):
        r = runs[i]
        tag = r.group(1) if "xml:space" in r.group(1) else r.group(1).replace("<w:t", '<w:t xml:space="preserve"', 1)
        out.append(xml[last:r.start()] + tag + _esc(new[i]).replace("\n", BREAK) + r.group(3))
        last = r.end()
    return "".join(out) + xml[last:]


def fill_xml(xml, vals):
    """Every <<blank>> in the document filled, also where a text box repeats it in its two copies.
    Returns (xml, blanks left empty)."""
    empty = []

    def value(m):
        key = norm(m.group(1))
        if key not in vals:
            raise ValueError(f"the form has a blank Solara does not know: <<{m.group(1)}>>")
        v = str(vals[key] or "")
        if not v and key not in OPTIONAL:
            empty.append(m.group(1))
        return v
    xml = _sub(xml, BLANK, value)
    left = BLANK.findall(html.unescape(re.sub(r"<[^>]+>", "", xml)))
    if left:
        raise ValueError(f"a blank was not filled: <<{left[0]}>>")
    return xml, sorted(set(empty), key=str.lower)


def _picture(raw, cx, cy, ext):
    """The customer's Aadhaar (page 1 of a PDF, or a photo) on white, in the shape of the form's picture
    box so it is not stretched. None: a blank white box."""
    from PIL import Image
    w = 1200
    h = max(1, round(w * cy / cx))
    box = Image.new("RGB", (w, h), "white")
    if raw:
        if raw.startswith(b"%PDF"):
            import fitz
            with fitz.open(stream=raw, filetype="pdf") as doc:
                raw = doc[0].get_pixmap(dpi=150).tobytes("png")
        img = Image.open(io.BytesIO(raw)).convert("RGB")
        img.thumbnail((w, h))
        box.paste(img, ((w - img.width) // 2, (h - img.height) // 2))
    buf = io.BytesIO()
    box.save(buf, "PNG" if ext == "png" else "JPEG", quality=85)
    return buf.getvalue()


def fill(blob, vals, aadhaar_image=None):
    """The filled Word file and the blanks left empty. The picture that follows the Aadhaar number is
    replaced by aadhaar_image (or a blank), so a past customer's card never goes out."""
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        files = {n: z.read(n) for n in z.namelist()}
        infos = {n: z.getinfo(n) for n in z.namelist()}
    xml = files["word/document.xml"].decode("utf-8")
    at = xml.find("ConsumerAadhar")
    emb = re.compile(r'r:(?:embed|id)="([^"]+)"').search(xml, at) if at >= 0 else None
    if emb:
        rels = files["word/_rels/document.xml.rels"].decode("utf-8")
        target = re.search(rf'Id="{re.escape(emb.group(1))}"[^>]*Target="([^"]+)"', rels) or \
            re.search(rf'Target="([^"]+)"[^>]*Id="{re.escape(emb.group(1))}"', rels)
        size = re.compile(r'<wp:extent cx="(\d+)" cy="(\d+)"').search(xml, at)
        name = "word/" + target.group(1) if target else None
        if name in files:
            cx, cy = (int(size.group(1)), int(size.group(2))) if size else (4, 3)
            files[name] = _picture(aadhaar_image, cx, cy, name.rsplit(".", 1)[-1].lower())
    if aadhaar_image:   # the form's "put the Aadhaar copy here" note would sit on top of the card
        xml = _sub(xml, PASTE_HERE, lambda m: "")
    xml, empty = fill_xml(xml, vals)
    files["word/document.xml"] = xml.encode("utf-8")
    # one serial per line: in a justified paragraph Word would stretch each line ending in a line break
    # across the page; this is Word's own "don't expand character spaces on a line ending with Shift+Return"
    s = files.get("word/settings.xml", b"").decode("utf-8")
    if "<w:compat>" in s and "doNotExpandShiftReturn" not in s:   # placed where the schema's order wants it
        s = re.sub(r"(<w:compat>(?:<w:(?:spaceForUL|balanceSingleByteDoubleByteWidth|doNotLeaveBackslashAlone|ulTrailSpace)/>)*)",
                   r"\1<w:doNotExpandShiftReturn/>", s, count=1)
        files["word/settings.xml"] = s.encode("utf-8")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for n, data in files.items():
            z.writestr(infos[n], data)
    return buf.getvalue(), empty


def label(blank):
    """What to fill in, in the words of the Close-out screen."""
    k = norm(blank)
    return closeout.LABEL.get(SOURCE.get(k)) or OTHER.get(k, blank)


_BLANKS = {}


def blanks(path):
    """The form's blank names (normalised), read once per version of the file."""
    key = (str(path), path.stat().st_mtime)
    if key not in _BLANKS:
        xml = zipfile.ZipFile(path).read("word/document.xml").decode("utf-8")
        _BLANKS[key] = {norm(n) for n in BLANK.findall(html.unescape(re.sub(r"<[^>]+>", "", xml)))}
    return _BLANKS[key]


def state(cid):
    """Each form for the Close-out screen: whether the client's file is in place, and what this customer's
    record still lacks for it."""
    c, d = closeout.data(cid)
    full, out = closeout.aadhaar_full(d), []
    for key, (title, line) in TITLES.items():
        f = {"key": key, "title": title, "line": line, "template": True, "missing": [], "folder": str(folder())}
        try:
            need = blanks(template(key))
        except FileNotFoundError:
            f["template"] = False
        else:
            vals = values(c, d, full, "moduleserialremaining" in need)
            f["missing"] = sorted({label(k) for k in need if k not in OPTIONAL and not str(vals.get(k) or "")})
        out.append(f)
    return out


def make(cid, key):
    """One customer's form as a Word file, and the blanks it left empty."""
    c, d = closeout.data(cid)
    doc = db.one("SELECT path FROM documents WHERE customer_id=? AND kind='aadhaar' ORDER BY id DESC", (cid,))
    image = vault.read(Path(doc["path"])) if doc and Path(doc["path"]).exists() else None
    path = template(key)
    split = "moduleserialremaining" in blanks(path)
    return fill(path.read_bytes(), values(c, d, closeout.aadhaar_full(d), split), image)
