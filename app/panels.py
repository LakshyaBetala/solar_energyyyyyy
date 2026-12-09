"""Panel photos with QR codes -> one column of panel numbers in an Excel file.

Any number of photos; each photo may show many panels, each with its own QR. Every code in every photo is read
on this computer (zxing-cpp, offline), the panel number is taken from it, repeats are dropped, and the numbers go
into a single Excel column in the order they were found."""
import io
import re
from PIL import Image, ImageOps

from .field import pick_serial


def _codes(img):
    """Every QR / barcode text in one image. A first pass at the photo's own size; when it finds few, the photo is
    also read enlarged and in tiles, because a QR that is small in a wide photo is easily missed whole."""
    import zxingcpp
    seen, order = set(), []

    def take(im):
        for b in zxingcpp.read_barcodes(im):
            t = (b.text or "").strip()
            if t and t not in seen:
                seen.add(t)
                order.append((t, b.position))

    gray = ImageOps.grayscale(img)
    for im in (img, gray, ImageOps.autocontrast(gray)):
        take(im)
    if len(order) < 6:   # a wall of panels shows many codes; few found means some may be too small
        w, h = gray.size
        big = gray.resize((w * 2, h * 2)) if max(w, h) < 3000 else gray
        take(big)
        for n in (2, 3):   # overlapping tiles, each also enlarged
            tw, th = w // n, h // n
            for i in range(n):
                for j in range(n):
                    box = (max(0, i * tw - tw // 4), max(0, j * th - th // 4), min(w, (i + 1) * tw + tw // 4), min(h, (j + 1) * th + th // 4))
                    tile = gray.crop(box)
                    take(tile.resize((tile.width * 2, tile.height * 2)) if max(tile.size) < 1600 else tile)
    return [t for t, _ in order]


def panel_number(text):
    """The panel number in a code's text: the serial when it has one, else the text itself."""
    s = pick_serial(text)
    if s:
        return s
    t = re.sub(r"\s+", " ", (text or "").strip())
    return t if 3 <= len(t) <= 80 else None


def scan_photo(raw):
    """[panel numbers] in one photo (in reading order); raises ValueError when it is not a photo."""
    try:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    except Exception:
        raise ValueError("not a photo")
    out = []
    for t in _codes(img):
        n = panel_number(t)
        if n and n not in out:
            out.append(n)
    return out


def _serial(v):
    """A panel serial as printed: letters and digits, often 16 (WS11269080841599 is 2 letters + 14 digits), never a
    bare 16-digit rule. None when it does not look like one."""
    n = re.sub(r"[^A-Z0-9]", "", str(v or "").upper())
    return n if 10 <= len(n) <= 24 and sum(ch.isdigit() for ch in n) >= 8 else None


async def read_ai(raw):
    """Gemini (or whichever model is set) as the backup: the panel numbers read off the picture, for the panels
    whose QR could not be decoded. [] when no model is set or it fails: the QR reading never depends on it."""
    from . import extract
    st = extract.llm_status()
    if not st["enabled"]:
        return []
    try:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
        w, h = img.size
        images = [img]
        if max(w, h) > 1800:   # a wall of panels: the four quarters are sent too, so each label is big enough to read
            images += [img.crop((i * w // 2, j * h // 2, (i + 1) * w // 2, (j + 1) * h // 2)) for j in range(2) for i in range(2)]
        got = await extract.llm_read("panels", st, images=images)
    except Exception:
        return []
    v = (got or {}).get("panel_numbers")
    items = v.get("value") if isinstance(v, dict) else v
    if isinstance(items, str):
        items = re.split(r"[\s,;]+", items)
    out = []
    for x in items or []:   # the model answers ["…"] or [{"value": "…", "sure": true}]
        n = _serial(x.get("value") if isinstance(x, dict) else x)
        if n and n not in out:
            out.append(n)
    return out


def workbook(numbers):
    """An .xlsx with one column: the panel numbers."""
    from openpyxl import Workbook
    from openpyxl.styles import Font
    wb = Workbook()
    ws = wb.active
    ws.title = "Panels"
    ws["A1"] = "Panel number"
    ws["A1"].font = Font(bold=True)
    for i, n in enumerate(numbers, start=2):
        ws.cell(row=i, column=1, value=str(n))   # text, so a long number keeps every digit
    ws.column_dimensions["A"].width = 34
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
