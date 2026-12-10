"""Input rules for the registration fields, in one place. Each function returns the clean value or
raises ValueError with a sentence the owner can act on. Nothing here guesses: a value that does not
fit is refused, never trimmed into something else."""
import re, unicodedata
from decimal import Decimal, InvalidOperation

# The installation costs on the vendor's price list: nothing else is ever entered. Typing is allowed, but it must match one.
COST_OPTIONS = (125000, 143000, 170000, 185000, 200000, 220000, 225000, 240000, 250000, 300000)
cost_options = lambda: COST_OPTIONS   # registration.py replaces this with the quotations on file, so a new one counts at once
KW_MIN, KW_MAX = 0.5, 10


def text(v, field):
    """Only plain text or a number may come in; a list, object or true/false is a mistake."""
    if v is None:
        return ""
    if isinstance(v, bool) or not isinstance(v, (str, int, float)):
        raise ValueError(f"{field} must be typed as plain text")
    return str(v)


def name(v, field="name", required=True):
    # phones type a curly apostrophe (D’Souza); Marathi spellings carry invisible joiners
    n = " ".join(text(v, field).replace("\u2019", "'").replace("\u200c", "").replace("\u200d", "").split())
    if not n and not required:
        return ""
    if not 3 <= len(n) <= 80:
        raise ValueError(f"{field} must be 3 to 80 characters")
    letter = lambda ch: unicodedata.category(ch)[0] in "LM"  # letters and the marks that go on them (Marathi)
    if not any(ch.isalpha() for ch in n) or any(not (letter(ch) or ch in " .'-") for ch in n):
        raise ValueError(f"{field}: use letters and spaces (a full stop, apostrophe or hyphen is fine); no digits or symbols")
    return n


def ok_name(v):
    try:
        name(v)
        return True
    except ValueError:
        return False


def mobile(v):
    raw = text(v, "mobile number")
    n = re.sub(r"\D", "", raw)
    if raw.strip() and not n:
        raise ValueError("the mobile number has digits only; it has none")
    n = n[-10:] if len(n) > 10 and n[:-10] in ("91", "091", "0091") else n
    n = n[1:] if len(n) == 11 and n[0] == "0" else n
    if n and not re.match(r"^[6-9]\d{9}$", n):
        raise ValueError("the mobile number has 10 digits and starts with 6, 7, 8 or 9")
    return n


def consumer_no(v):
    """An MSEDCL consumer number is 12 digits. Spaces and hyphens are allowed in typing."""
    raw = text(v, "consumer number").strip()
    if not raw:
        return ""
    if re.search(r"[^\d\s-]", raw):
        raise ValueError("the consumer number has digits only (spaces and hyphens are fine)")
    n = re.sub(r"\D", "", raw)
    if len(n) != 12:
        raise ValueError(f"the consumer number on an MSEDCL bill has 12 digits; this has {len(n)}")
    if len(set(n)) == 1:
        raise ValueError("that consumer number repeats one digit; check it on the bill")
    return n


def pin(v):
    n = re.sub(r"[\s-]", "", text(v, "PIN code"))
    if n and not re.match(r"^[1-9]\d{5}$", n):
        raise ValueError("the PIN code has 6 digits and does not start with 0")
    return n


def cost(v):
    """Rupees, whole or with up to 2 decimals; 1,50,000 / Rs / ₹ allowed. Kept exactly as typed:
    250000.50 stays 250000.50, it is never cut to 250000 or run together into 25000050."""
    raw = text(v, "installation cost")
    s = re.sub(r"(?i)^\s*(rs\.?|inr|₹)\s*", "", raw).replace(",", "").strip()
    if not s:
        return ""
    if not re.match(r"^\d+(\.\d{1,2})?$", s):
        raise ValueError("pick the installation cost from the list: " + ", ".join(f"{c:,}" for c in cost_options()))
    try:
        amt = Decimal(s)
    except InvalidOperation:
        raise ValueError("the installation cost is not a valid amount")
    if amt not in [Decimal(str(c)) for c in cost_options()]:
        raise ValueError("the installation cost must be one of: " + ", ".join(f"{c:,}" for c in cost_options()))
    return str(int(amt))


def pan(v):
    """A PAN as printed on the card, or '' for none: ABCDE1234F."""
    s = re.sub(r"\s", "", text(v, "PAN")).upper()
    if s and not re.fullmatch(r"[A-Z]{5}[0-9]{4}[A-Z]", s):
        raise ValueError("a PAN is 10 characters: 5 letters, 4 digits and a letter, like ABCDE1234F")
    return s


def amount(v):
    """A new quotation's price: whole rupees, Rs 10,000 to Rs 25,00,000; 1,50,000 / Rs / ₹ allowed."""
    s = re.sub(r"(?i)^\s*(rs\.?|inr|₹)\s*", "", text(v, "amount")).replace(",", "").strip()
    if not re.match(r"^\d{5,7}$", s) or not 10_000 <= int(s) <= 2_500_000:
        raise ValueError("the amount is whole rupees between 10,000 and 25,00,000, like 185000")
    return str(int(s))


def kw(v):
    s = text(v, "capacity").strip()
    if not s:
        return None
    try:
        x = float(s)
    except ValueError:
        raise ValueError("capacity must be a number of kW, e.g. 3 or 3.3")
    if x != x or not KW_MIN <= x <= KW_MAX:
        raise ValueError(f"residential rooftop capacity is between {KW_MIN} and {KW_MAX} kW")
    return x


def email(v):
    s = text(v, "email").strip()
    if s and (len(s) > 120 or not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", s)):
        raise ValueError("that email address does not look right")
    return s


def mobile_masked(v):
    """A mobile as a bill prints it with digits hidden (90xxxxxx32), or N/A when there is none: kept as found."""
    s = (v or "").replace(" ", "")
    return s.upper() == "N/A" or (len(s) == 10 and bool(re.fullmatch(r"\d*[xX*]+\d*", s)))


def aadhaar_last4(v):
    """Only the last 4 digits are ever kept. Accepts 1234 or XXXX XXXX 1234."""
    s = text(v, "Aadhaar").strip()
    m = re.match(r"^(?:[Xx*]{4}[ -]?[Xx*]{4}[ -]?)?(\d{4})$", s)
    if not m:
        raise ValueError("enter only the last 4 digits of the Aadhaar, e.g. 4471")
    return m.group(1)


_D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],
      [5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]]
_P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],
      [9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]]


def verhoeff_ok(digits):
    """The check digit every real Aadhaar number carries (the Verhoeff algorithm). No lookup, no network."""
    c = 0
    for i, ch in enumerate(reversed(digits)):
        c = _D[c][_P[i % 8][int(ch)]]
    return c == 0


def aadhaar_number(v):
    """A full 12-digit Aadhaar number, checked fully on this computer (format and check digit).
    Returns only its last 4 digits: the full number is checked and dropped, never stored or logged."""
    raw = text(v, "Aadhaar number").strip()
    if re.search(r"[^\d\s-]", raw):
        raise ValueError("the Aadhaar number has digits only (spaces and hyphens are fine)")
    n = re.sub(r"\D", "", raw)
    if len(n) != 12:
        raise ValueError(f"the Aadhaar number has 12 digits; this has {len(n)}")
    if n[0] in "01":
        raise ValueError("an Aadhaar number never starts with 0 or 1; check it on the card")
    if not verhoeff_ok(n):
        raise ValueError("this Aadhaar number does not pass the check-digit test; check each digit on the card")
    return n[-4:]


def aadhaar_any(v):
    """What the Details box takes: the full number (checked, then only the last 4 kept), the last 4
    alone, or the masked form Solara already shows. Returns the last 4."""
    s = text(v, "Aadhaar").strip()
    return aadhaar_number(s) if len(re.sub(r"\D", "", s)) == 12 else aadhaar_last4(s)


def ifsc(v):
    s = text(v, "IFSC").strip().upper()
    if not re.match(r"^[A-Z]{4}0[A-Z0-9]{6}$", s):
        raise ValueError("the IFSC code has 11 characters, like MAHB0000412")
    return s


# Maharashtra's districts exactly as the PM Surya Ghar portal lists them (read from the live site's public
# State/District filter on 7 Nov 2026), and older names an Aadhaar or a bill may still carry.
MH_DISTRICTS = ["Ahilyanagar", "Akola", "Amravati", "BEED", "BULDHANA", "Bhandara", "Chandrapur",
                "Chhatrapati Sambhajinagar", "Dharashiv", "Dhule", "GONDIA", "Gadchiroli", "Hingoli", "Jalgaon",
                "Jalna", "Kolhapur", "Latur", "Mumbai", "Mumbai Suburban", "Nagpur", "Nanded", "Nandurbar",
                "Nashik", "PALGHAR", "Parbhani", "Pune", "RAIGAD", "Ratnagiri", "Sangli", "Satara",
                "Sindhudurg", "Solapur", "Thane", "Wardha", "Washim", "Yavatmal"]
_key = lambda s: re.sub(r"[^a-z]+", " ", s.lower()).strip()
DISTRICT_ALIAS = {"ahmednagar": "Ahilyanagar", "ahmadnagar": "Ahilyanagar", "ahilya nagar": "Ahilyanagar",
                  "aurangabad": "Chhatrapati Sambhajinagar", "sambhajinagar": "Chhatrapati Sambhajinagar",
                  "chhatrapati sambhaji nagar": "Chhatrapati Sambhajinagar", "osmanabad": "Dharashiv",
                  "mumbai city": "Mumbai", "raigarh": "RAIGAD", "gondiya": "GONDIA", "bid": "BEED",
                  "buldana": "BULDHANA", "nasik": "Nashik", "poona": "Pune", "sholapur": "Solapur"}


def district(v, strict=True):
    """The portal's spelling of a Maharashtra district; an older name becomes the new one.
    strict=False keeps a name that is not on the list (read from a document) instead of refusing it."""
    s = text(v, "district").strip()
    if not s:
        return ""
    k = _key(s)
    hit = next((d for d in MH_DISTRICTS if _key(d) == k), None) or DISTRICT_ALIAS.get(k)
    if hit:
        return hit
    if strict:
        raise ValueError(f"{s} is not a Maharashtra district on the portal; pick it from the list")
    return s


def app_no(v):
    s = text(v, "application number").strip().upper()
    if not re.match(r"^NP-[A-Z0-9]+-\d{6,}$", s):
        raise ValueError("the application number looks like NP-MHSED26-12345678")
    # shortcut: Maharashtra numbers seen so far end in 7 digits (older ones, on the portal's own list) or 8; widen if 9 appear
    if s.startswith("NP-MHSED") and len(s.rsplit("-", 1)[1]) not in (7, 8):
        raise ValueError("a Maharashtra application number ends in 7 or 8 digits, like NP-MHSED26-12345678; check for a missed digit")
    return s


LOCATION_TYPES = ("Urban", "Rural")
RESIDENCE_CATEGORIES = ("Residential (usual method)", "Residential Welfare Association")
GENDERS = ("Male", "Female", "Other")


def choice(v, options, field):
    """One of a short fixed list, matched without caring about case; blank is allowed (not set)."""
    t = text(v, field).strip()
    if not t:
        return ""
    for o in options:
        if t.lower() == o.lower():
            return o
    raise ValueError(f"{field} must be one of: " + ", ".join(options))


def coord(v, field):
    """A latitude or longitude inside India, kept to 6 decimals."""
    t = text(v, field).strip()
    if not t:
        return ""
    try:
        x = float(t)
    except ValueError:
        raise ValueError(f"{field} is a number, e.g. 18.5679")
    lo, hi = (6.0, 38.0) if field == "latitude" else (68.0, 98.0)
    if not lo <= x <= hi:
        raise ValueError(f"{field} {x} is outside India ({lo:g} to {hi:g})")
    return f"{x:.6f}".rstrip("0").rstrip(".")
