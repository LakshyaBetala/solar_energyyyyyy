"""The client's own forms (WCR, QC), filled the way their Excel mail merge fills them. No server needed.

  python tests/forms.py

- every <<blank>> is filled, also when Word split it over several runs or a text box repeats it;
- the serial numbers go one per line; on the QC form the first is in the table and the rest under the remarks;
- the picture after the Aadhaar number is replaced (a past customer's card never goes out);
- a blank Solara does not know, or one left over, stops the form; empty details are listed.
Synthetic data only; the forms are made here, in the test.
"""
import io, re, sys, zipfile
sys.path.insert(0, ".")
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
from PIL import Image  # noqa: E402
from app import formats  # noqa: E402

PASS, FAIL = [], []


def check(name, ok, detail=""):
    (PASS if ok else FAIL).append(name)
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))


def jpeg(color, size=(40, 30)):
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, "JPEG")
    return buf.getvalue()


def form(paras, picture=True):
    """A small Word file: each paragraph a list of runs; with a picture after the Aadhaar line."""
    body = "".join("<w:p>" + "".join(f'<w:r><w:t xml:space="preserve">{t}</w:t></w:r><w:proofErr w:type="spellStart"/>'
                                     for t in runs) + "</w:p>" for runs in paras)
    if picture:
        body += ('<w:p><w:r><w:drawing><wp:inline><wp:extent cx="4000000" cy="2000000"/>'
                 '<a:blip r:embed="rId9"/></wp:inline></w:drawing></w:r></w:p>')
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
        z.writestr("word/_rels/document.xml.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.jpeg"/></Relationships>')
        z.writestr("word/document.xml", '<?xml version="1.0"?><w:document xmlns:w="w" xmlns:wp="wp" xmlns:a="a" xmlns:r="r"><w:body>'
                   f'{body}</w:body></w:document>')
        z.writestr("word/media/image1.jpeg", jpeg("red"))   # the past customer's card
    return buf.getvalue()


C = {"aadhaar_name": "Test Person", "name": "TEST PERSON", "address": "Sample Village, tal. Sample", "pin": "411001",
     "consumer_no": "170000000001"}
D = {"module_wp": "550", "module_count": "3", "module_serials": "SN001\nSN002\nSN003", "module_make": "Sample Solar",
     "inverter_make": "Sample Inverter", "inverter_kw": "3", "phase": "Single phase", "mobile": "9000000001",
     "billing_unit": "1234/Sample", "sanctioned_load": "2", "tariff": "90/LT 1 Res 1-Phase", "meter_serial": "M1"}
AADHAAR = "123412341234"


def doc(blob):
    return zipfile.ZipFile(io.BytesIO(blob)).read("word/document.xml").decode()


def text(blob):
    return re.sub(r"<[^>]+>", "", doc(blob)).replace("&lt;", "<").replace("&gt;", ">")


def main():
    # a WCR-like form: <<Name>> split over three runs (as spell-check marks leave it), repeated in a text box copy
    wcr = form([["Name: &lt;&lt;", "Na", "me&gt;&gt;"], ["Copy: &lt;&lt;Name&gt;&gt; at &lt;&lt;Address&gt;&gt;"],
                ["Capacity &lt;&lt;Capacity&gt;&gt; kW, &lt;&lt;1ph/3ph&gt;&gt;"], ["Serials: &lt;&lt;ModuleSerial&gt;&gt;"],
                ["Aadhar Number: &lt;&lt;ConsumerAadhar&gt;&gt;"],
                ["Sanction &lt;&lt;Sanctionnumber&gt;&gt; dated &lt;&lt;SanctionDate&gt;&gt;"]])
    vals = formats.values(C, D, AADHAAR, split_serials=False)
    out, empty = formats.fill(wcr, vals, jpeg("blue", (300, 200)))
    t = text(out)
    check("a blank Word split over several runs is filled", "Name: Test Person" in t, t[:80])
    check("the same blank twice (a text box's two copies) is filled both times", t.count("Test Person") == 2)
    check("the address carries the PIN", "Sample Village, tal. Sample, 411001" in t)
    check("capacity is the DC total of the modules (3 x 550 Wp = 1.65)", "Capacity 1.65 kW" in t)
    check("<<1ph/3ph>> prints 1ph for a single-phase connection", "kW, 1ph" in t)
    check("every serial goes on its own line, with its wattage",
          "SN001 (550 Wp)" in t and "SN003 (550 Wp)" in t and doc(out).count("<w:br/>") == 2, str(doc(out).count("<w:br/>")))
    check("the full Aadhaar number is printed", AADHAAR in t)
    check("no blank is left in the form", "<<" not in t and "&lt;&lt;" not in doc(out))
    check("empty details are listed, not silently printed blank", empty == ["SanctionDate", "Sanctionnumber"], str(empty))
    pic = Image.open(io.BytesIO(zipfile.ZipFile(io.BytesIO(out)).read("word/media/image1.jpeg"))).convert("RGB")
    r, g, b = pic.getpixel((pic.width // 2, pic.height // 2))
    check("the past customer's card picture is replaced by this customer's Aadhaar", b > 150 and r < 100, str((r, g, b)))
    check("...in the picture box's shape (2:1), not stretched", abs(pic.width / pic.height - 2) < 0.02, f"{pic.width}x{pic.height}")
    out2, _ = formats.fill(wcr, vals, None)
    pic2 = Image.open(io.BytesIO(zipfile.ZipFile(io.BytesIO(out2)).read("word/media/image1.jpeg"))).convert("RGB")
    check("no Aadhaar on file: the picture is left blank, never the old card",
          min(pic2.getpixel((x, y))[1] for x in range(0, pic2.width, 50) for y in range(0, pic2.height, 50)) > 240)
    check("the filled form is still a valid Word file", zipfile.ZipFile(io.BytesIO(out)).testzip() is None)

    # a QC-like form: first serial in the table, the rest under the remarks
    qc = form([["&lt;&lt;ModuleSerial&gt;&gt;"], ["Remarks"], ["&lt;&lt;ModuleSerialremaining&gt;&gt;"],
               ["&lt;&lt;BU Number&gt;&gt; &lt;&lt;sanctioned load&gt;&gt; &lt;&lt;tariffcat&gt;&gt;"]], picture=False)
    out, empty = formats.fill(qc, formats.values(C, D, AADHAAR, split_serials=True))
    paras = [re.sub(r"<[^>]+>", "", p) for p in re.findall(r"<w:p>.*?</w:p>", doc(out))]
    check("QC: the first serial is in the table", paras[0] == "SN001 (550 Wp)", paras[0])
    check("QC: the other serials are under the remarks", "SN002 (550 Wp)" in paras[2] and "SN001" not in paras[2], paras[2])
    check("QC: blanks with spaces in their names are filled", "1234/Sample 2 90/LT 1 Res 1-Phase" in paras[3], paras[3])
    one = formats.values(C, {**D, "module_count": "1", "module_serials": "SN001"}, AADHAAR, split_serials=True)
    check("QC: one module leaves the remaining-serials blank empty without calling it missing",
          formats.fill(qc, one)[1] == [], str(formats.fill(qc, one)[1]))

    for bad, why in ((form([["&lt;&lt;FavouriteColour&gt;&gt;"]]), "a blank Solara does not know stops the form"),):
        try:
            formats.fill(bad, vals)
            check(why, False, "no error")
        except ValueError as ex:
            check(why, "FavouriteColour" in str(ex), str(ex))
    print(f"\n  {len(PASS)} passed, {len(FAIL)} failed")
    sys.exit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
