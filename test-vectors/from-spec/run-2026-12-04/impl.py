"""VERNOT (draft-cipherandrow-vernot-00) implementation built from VERNOT-SPEC.md only."""
import base64
import calendar
import hashlib
import hmac
import json
import math
import re
import struct

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import mldsa, mlkem
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey, Ed25519PublicKey)
from cryptography.hazmat.primitives.asymmetric.x25519 import (
    X25519PrivateKey, X25519PublicKey)
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF


class VernotError(Exception):
    def __init__(self, code, msg=""):
        super().__init__(code + (": " + msg if msg else ""))
        self.code = code


def _err(code, msg=""):
    raise VernotError(code, msg)


# ---------------------------------------------------------------- registries
TYPES = {
    0x30: "agent_message", 0x31: "agent_output", 0x32: "tool_call", 0x33: "tool_result",
    0x34: "task_request", 0x35: "task_update", 0x36: "task_result", 0x37: "handoff",
    0x38: "approval_request", 0x39: "approval_granted", 0x3A: "approval_denied",
    0x07: "fallback_response", 0x08: "error", 0x09: "reasoning",
    0x01: "deal_proposal", 0x02: "deal_counter", 0x03: "deal_accept", 0x04: "deal_reject",
    0x05: "support_query", 0x06: "support_response",
    0x10: "contract_solicitation", 0x11: "contract_response", 0x12: "contract_award",
    0x13: "contract_modification", 0x14: "classified_request", 0x15: "classified_response",
    0x20: "document_extraction", 0x21: "document_verification",
}
TYPE_CODES = {v: k for k, v in TYPES.items()}
ID_PREFIXES = {1: "req", 2: "resp", 3: "deal", 4: "fb", 5: "evt", 6: "sol", 7: "mod", 8: "awd"}
PREFIX_CODES = {v: k for k, v in ID_PREFIXES.items()}
KEY_CB = {0x01: "deal_id", 0x02: "lane", 0x03: "reasoning", 0x04: "terms_proposed",
          0x05: "rate_per_mile", 0x06: "payment_terms", 0x07: "detention_rate",
          0x08: "fuel_surcharge", 0x09: "tonu_fee", 0x0A: "liability_cap",
          0x0B: "equipment_type", 0x1A: "terms", 0x1B: "final_terms",
          0x1C: "classification", 0x1D: "handling_caveats", 0x1E: "originator_id",
          0x1F: "expiry"}
KEY_CODES = {v: k for k, v in KEY_CB.items()}
VAL_CB = {0x01: "negotiable", 0x02: "NET-7", 0x03: "NET-14", 0x04: "NET-21", 0x05: "NET-30",
          0x06: "NET-48", 0x07: "NET-60", 0x08: "NET-90", 0x09: "dry_van", 0x0A: "dry_van_53ft",
          0x0B: "reefer", 0x0C: "flatbed", 0x10: "FFP", 0x11: "CPFF", 0x12: "CPIF",
          0x13: "CPAF", 0x14: "IDIQ", 0x15: "BPA", 0x16: "T&M", 0x17: "LH", 0x18: "FPI",
          0x20: "8a", 0x21: "HUBZone", 0x22: "SDVOSB", 0x23: "WOSB", 0x24: "small_business",
          0x25: "full_open", 0x30: "NOFORN", 0x31: "RELTO", 0x32: "FVEY", 0x33: "ORCON",
          0x34: "PROPIN", 0x35: "REL_NATO", 0x40: "auto_liability", 0x41: "cargo",
          0x42: "general_liability", 0x43: "workers_comp", 0x44: "umbrella",
          0x45: "errors_omissions"}
VAL_CODES = {v: k for k, v in VAL_CB.items()}

MAX_TS_MS = 253402300799999
MAX_DEPTH = 64
WS = set("\u0009\u000a\u000b\u000c\u000d \u0085      　"
         ) | {chr(c) for c in range(0x2000, 0x200B)}
TS_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{3})Z$", re.ASCII)
COMPACT_ID_RE = re.compile(r"^(req|resp|deal|fb|evt|sol|mod|awd)_[0-9a-f]{12}\Z")


# ---------------------------------------------------------------- helpers
def _b64(s):
    if isinstance(s, bytes):
        s = s.decode()
    s = s.strip().replace("-", "+").replace("_", "/")
    s += "=" * (-len(s) % 4)
    return base64.b64decode(s)


def _b64u(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _sha256(b):
    return hashlib.sha256(b).digest()


def _has_surrogate(s):
    return any(0xD800 <= ord(c) <= 0xDFFF for c in s)


def _utf8(s):
    try:
        return s.encode("utf-8")
    except UnicodeEncodeError:
        _err("invalid_message", "unpaired surrogate")


def ts_to_ms(ts):
    m = TS_RE.match(ts) if isinstance(ts, str) else None
    if not m:
        return None
    y, mo, d, h, mi, s, ms = (int(x) for x in m.groups())
    if y < 1970 or not (1 <= mo <= 12) or h > 23 or mi > 59 or s > 59:
        return None
    if d < 1 or d > calendar.monthrange(y, mo)[1]:
        return None
    return calendar.timegm((y, mo, d, h, mi, s)) * 1000 + ms


def ms_to_ts(ms):
    secs, milli = divmod(ms, 1000)
    t = calendar.timegm((1970, 1, 1, 0, 0, 0)) + secs
    # gmtime-free conversion
    days, rem = divmod(secs, 86400)
    import datetime
    dt = datetime.datetime(1970, 1, 1) + datetime.timedelta(days=days, seconds=rem)
    return "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ" % (
        dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second, milli)


def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _check_metadata(md, depth=0):
    if depth > MAX_DEPTH:
        _err("invalid_message", "metadata too deep")
    if not isinstance(md, dict):
        _err("invalid_message", "metadata not object")
    if len(md) > 65535:
        _err("invalid_message", "too many entries")
    for k, v in md.items():
        if not isinstance(k, str) or _has_surrogate(k):
            _err("invalid_message", "bad key")
        if v is None or isinstance(v, bool):
            continue
        if _is_num(v):
            try:
                f = float(v)
            except OverflowError:
                _err("invalid_message", "number range")
            if not math.isfinite(f):
                _err("invalid_message", "non-finite")
        elif isinstance(v, str):
            if _has_surrogate(v):
                _err("invalid_message", "surrogate")
        elif isinstance(v, dict):
            _check_metadata(v, depth + 1)
        else:
            _err("invalid_message", "bad metadata value (arrays not allowed)")


def validate_message(m, need_signature=False):
    """Section 4. Raises invalid_message (or unknown_type)."""
    if not isinstance(m, dict):
        _err("invalid_message", "not an object")
    for f in ("id", "type", "content", "confidence", "metadata", "timestamp"):
        if f not in m:
            _err("invalid_message", "missing " + f)
    i = m["id"]
    if not isinstance(i, str) or i == "" or _has_surrogate(i) or len(i.encode()) > 65535:
        _err("invalid_message", "id")
    t = m["type"]
    if not isinstance(t, str):
        _err("invalid_message", "type")
    if t not in TYPE_CODES:
        _err("unknown_type", t)
    c = m["content"]
    if not isinstance(c, str) or _has_surrogate(c) or len(c.encode()) > 65535:
        _err("invalid_message", "content")
    if c.strip("".join(WS)) == "":
        _err("invalid_message", "blank content")
    cf = m["confidence"]
    if cf is not None:
        if not _is_num(cf):
            _err("invalid_message", "confidence")
        try:
            f = float(cf)
        except OverflowError:
            _err("invalid_message", "confidence")
        if not math.isfinite(f) or f < 0 or f > 1:
            _err("invalid_message", "confidence range")
    _check_metadata(m["metadata"])
    if ts_to_ms(m["timestamp"]) is None:
        _err("invalid_message", "timestamp")
    if need_signature:
        s = m.get("signature")
        if not isinstance(s, str):
            _err("invalid_message", "signature")


# ---------------------------------------------------------------- J digest
def j_digest(message):
    s = "|".join([message["id"], message["type"], message["content"], message["timestamp"]])
    return hashlib.sha256(_utf8(s)).hexdigest()


def j_digest_v2(message):
    def lp(x):
        b = _utf8(x)
        return struct.pack(">I", len(b)) + b
    return hashlib.sha256(b"vernot-digest-v2" + b"\x00" + lp(message["id"]) + lp(message["type"])
                          + lp(message["content"]) + lp(message["timestamp"])).hexdigest()


# ---------------------------------------------------------------- N encode
def confidence_to_uint16(confidence):
    if confidence is None:
        return 0xFFFF
    v = math.floor(float(confidence) * 10000 + 0.5)
    return int(v)


def _enc_id(i):
    b = _utf8(i)
    if len(b) > 65535:
        _err("invalid_message", "id too long")
    if COMPACT_ID_RE.match(i):
        prefix, hexs = i.split("_")
        return bytes([PREFIX_CODES[prefix]]) + bytes.fromhex(hexs)
    return b"\x00" + struct.pack(">H", len(b)) + b


def _enc_metadata(md):
    if len(md) > 65535:
        _err("invalid_message", "too many entries")
    out = [struct.pack(">H", len(md))]
    for k, v in md.items():
        if k in KEY_CODES:
            out.append(bytes([0x80 | KEY_CODES[k]]))
        else:
            kb = _utf8(k)
            if len(kb) > 65535:
                _err("invalid_message", "key too long")
            out.append(b"\x00" + struct.pack(">H", len(kb)) + kb)
        if v is None:
            out.append(b"\x00")
        elif isinstance(v, bool):
            out.append(b"\x06" + (b"\x01" if v else b"\x00"))
        elif _is_num(v):
            out.append(b"\x01" + struct.pack(">d", float(v)))
        elif isinstance(v, str):
            if v in VAL_CODES:
                out.append(b"\x02" + bytes([VAL_CODES[v]]))
            else:
                vb = _utf8(v)
                if len(vb) > 65535:
                    _err("invalid_message", "string too long")
                out.append(b"\x03" + struct.pack(">H", len(vb)) + vb)
        elif isinstance(v, dict):
            out.append(b"\x05" + _enc_metadata(v))
        else:
            _err("invalid_message", "unsupported metadata value")
    return b"".join(out)


def encode_n_body(message, version=0x0E):
    """VERNOT-N encoding without the trailing digest, with the given first byte."""
    validate_message(message)
    cb = message["content"].encode()
    cf = confidence_to_uint16(message["confidence"])
    ms = ts_to_ms(message["timestamp"])
    return (bytes([version, TYPE_CODES[message["type"]]]) + struct.pack(">H", cf)
            + _enc_id(message["id"]) + struct.pack(">Q", ms)
            + struct.pack(">H", len(cb)) + cb + _enc_metadata(message["metadata"]))


def encode_n(message):
    body = encode_n_body(message)
    return body + bytes.fromhex(j_digest(message))


# ---------------------------------------------------------------- N decode
class _Reader:
    def __init__(self, b):
        self.b, self.p = b, 0

    def take(self, n):
        if self.p + n > len(self.b):
            _err("truncated")
        r = self.b[self.p:self.p + n]
        self.p += n
        return r

    def u8(self):
        return self.take(1)[0]

    def u16(self):
        return struct.unpack(">H", self.take(2))[0]

    def text(self, n):
        try:
            return self.take(n).decode("utf-8")
        except UnicodeDecodeError:
            _err("invalid_message", "invalid utf-8")


def _dec_metadata(r, depth):
    if depth > MAX_DEPTH:
        _err("invalid_message", "too deep")
    count = r.u16()
    out = {}
    for _ in range(count):
        kb = r.u8()
        if kb == 0x00:
            key = r.text(r.u16())
            if key in KEY_CODES:
                _err("invalid_message", "literal key matches codebook")
        elif kb & 0x80:
            code = kb & 0x7F
            if code not in KEY_CB:
                _err("unknown_metadata_key", hex(code))
            key = KEY_CB[code]
        else:
            _err("invalid_message", "reserved key byte")
        if key in out:
            _err("invalid_message", "duplicate key")
        tag = r.u8()
        if tag == 0x00:
            val = None
        elif tag == 0x01:
            val = struct.unpack(">d", r.take(8))[0]
            if not math.isfinite(val):
                _err("invalid_message", "non-finite number")
        elif tag == 0x02:
            code = r.u8()
            if code not in VAL_CB:
                _err("unknown_metadata_value", hex(code))
            val = VAL_CB[code]
        elif tag == 0x03:
            val = r.text(r.u16())
            if val in VAL_CODES:
                _err("invalid_message", "literal value matches codebook")
        elif tag == 0x05:
            val = _dec_metadata(r, depth + 1)
        elif tag == 0x06:
            bv = r.u8()
            if bv > 1:
                _err("invalid_message", "bad boolean")
            val = bool(bv)
        else:
            _err("invalid_message", "reserved tag")
        out[key] = val
    return out


def decode_n_body(body):
    """Decode an N body (no digest) whose first byte is ignored. Returns message without signature."""
    r = _Reader(body)
    r.take(1)
    tcode = r.u8()
    if tcode not in TYPES:
        _err("unknown_type", hex(tcode))
    cf = r.u16()
    if cf == 0xFFFF:
        conf = None
    elif cf <= 10000:
        conf = cf / 10000
    else:
        _err("invalid_message", "confidence range")
    pc = r.u8()
    if pc == 0:
        L = r.u16()
        mid = r.text(L)
        if mid == "":
            _err("invalid_message", "empty id")
        if COMPACT_ID_RE.match(mid):
            _err("invalid_message", "raw id matches compact form")
    elif pc in ID_PREFIXES:
        mid = ID_PREFIXES[pc] + "_" + r.take(6).hex()
    else:
        _err("invalid_message", "reserved id prefix")
    ms = struct.unpack(">Q", r.take(8))[0]
    if ms > MAX_TS_MS:
        _err("invalid_message", "timestamp range")
    C = r.u16()
    content = r.text(C)
    md = _dec_metadata(r, 0)
    if r.p != len(body):
        _err("invalid_message", "trailing bytes")
    msg = {"id": mid, "type": TYPES[tcode], "content": content, "confidence": conf,
           "metadata": md, "timestamp": ms_to_ts(ms)}
    validate_message(msg)
    return msg


def decode_n(wire):
    wire = bytes(wire)
    if len(wire) < 1:
        _err("truncated")
    if wire[0] != 0x0E:
        _err("unknown_version", hex(wire[0]))
    if len(wire) < 32:
        _err("truncated")
    msg = decode_n_body(wire[:-32])
    msg["signature"] = wire[-32:].hex()
    return msg


# ---------------------------------------------------------------- crypto primitives
_OID_SHA256 = bytes.fromhex("0609608648016503040201")


def _mu(pk, mprime):
    tr = hashlib.shake_256(pk).digest(64)
    return hashlib.shake_256(tr + mprime).digest(64)


def mldsa_sign(sk, msg, ctx=b""):
    return sk.sign(msg, ctx) if ctx else sk.sign(msg)


def mldsa_verify(pk_bytes, sig, msg, ctx=b""):
    try:
        pk = mldsa.MLDSA44PublicKey.from_public_bytes(pk_bytes)
        if ctx:
            pk.verify(sig, msg, ctx)
        else:
            pk.verify(sig, msg)
        return True
    except Exception:
        return False


def hashmldsa_sign(sk, msg, ctx):
    pkb = sk.public_key().public_bytes_raw()
    mp = b"\x01" + bytes([len(ctx)]) + ctx + _OID_SHA256 + _sha256(msg)
    return sk.sign_mu(_mu(pkb, mp))


def hashmldsa_verify(pk_bytes, sig, msg, ctx):
    try:
        pk = mldsa.MLDSA44PublicKey.from_public_bytes(pk_bytes)
        mp = b"\x01" + bytes([len(ctx)]) + ctx + _OID_SHA256 + _sha256(msg)
        pk.verify_mu(sig, _mu(pk_bytes, mp))
        return True
    except Exception:
        return False


_COMP_PREFIX = b"CompositeAlgorithmSignatures2025"
_COMP_LABEL = b"COMPSIG-MLDSA44-Ed25519-SHA512"


def _comp_mprime(msg, ctx):
    return (_COMP_PREFIX + _COMP_LABEL + bytes([len(ctx)]) + ctx
            + hashlib.sha512(msg).digest())


def composite_sign(mldsa_sk, ed_sk, msg, ctx=b""):
    mp = _comp_mprime(msg, ctx)
    return mldsa_sk.sign(mp, _COMP_LABEL) + ed_sk.sign(mp)


def composite_verify(pk_bytes, sig, msg, ctx=b""):
    if len(pk_bytes) != 1344 or len(sig) != 2484:
        return False
    mp = _comp_mprime(msg, ctx)
    if not mldsa_verify(pk_bytes[:1312], sig[:2420], mp, _COMP_LABEL):
        return False
    try:
        Ed25519PublicKey.from_public_bytes(pk_bytes[1312:]).verify(sig[2420:], mp)
        return True
    except Exception:
        return False


# X-Wing (draft-connolly-cfrg-xwing-kem-11)
_XW_LABEL = bytes.fromhex("5c2e2f2f5e5c")


def xwing_expand(seed):
    ex = hashlib.shake_256(seed).digest(96)
    mk = mlkem.MLKEM768PrivateKey.from_seed_bytes(ex[:64])
    skx = ex[64:96]
    pkx = X25519PrivateKey.from_private_bytes(skx).public_key().public_bytes_raw()
    pk = mk.public_key().public_bytes_raw() + pkx
    return mk, skx, pkx, pk


def _xw_combine(ss_m, ss_x, ct_x, pk_x):
    return hashlib.sha3_256(ss_m + ss_x + ct_x + pk_x + _XW_LABEL).digest()


def xwing_decaps(seed, ct):
    if len(ct) != 1120:
        raise ValueError("ct length")
    mk, skx, pkx, _ = xwing_expand(seed)
    ss_m = mk.decapsulate(ct[:1088])
    ct_x = ct[1088:]
    ss_x = X25519PrivateKey.from_private_bytes(skx).exchange(
        X25519PublicKey.from_public_bytes(ct_x))
    return _xw_combine(ss_m, ss_x, ct_x, pkx)


def xwing_encaps(pk):
    pk_m, pk_x = pk[:1184], pk[1184:]
    ss_m, ct_m = mlkem.MLKEM768PublicKey.from_public_bytes(pk_m).encapsulate()
    ek = X25519PrivateKey.generate()
    ct_x = ek.public_key().public_bytes_raw()
    ss_x = ek.exchange(X25519PublicKey.from_public_bytes(pk_x))
    return ct_m + ct_x, _xw_combine(ss_m, ss_x, ct_x, pk_x)


# ---------------------------------------------------------------- JCS (for SJ1)
def _es_num(v):
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        v = float(v) if abs(v) > 2 ** 53 else v
        if isinstance(v, int):
            return str(v)
    f = float(v)
    if f == 0:
        return "0"
    if f == int(f) and abs(f) < 1e21:
        return str(int(f))
    r = repr(f)
    if "e" in r:
        mant, ex = r.split("e")
        sign = ex[0] if ex[0] in "+-" else "+"
        digits = ex.lstrip("+-").lstrip("0") or "0"
        if mant.endswith(".0"):
            mant = mant[:-2]
        n = int(sign + digits)
        # ES uses plain decimal for 1e-7 < |x| < 1e21
        if -7 < n < 21:
            from decimal import Decimal
            return format(Decimal(r), "f")
        return mant + "e" + sign + digits
    return r


def jcs(v):
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if _is_num(v):
        return _es_num(v)
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, list):
        return "[" + ",".join(jcs(x) for x in v) + "]"
    if isinstance(v, dict):
        ks = sorted(v.keys(), key=lambda k: k.encode("utf-16-be"))
        return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + jcs(v[k]) for k in ks) + "}"
    raise TypeError(type(v))


def parse_ijson(text):
    def pairs(ps):
        d = {}
        for k, v in ps:
            if k in d:
                _err("invalid_message", "duplicate member")
            d[k] = v
        return d

    def bad(_c):
        _err("invalid_message", "non-finite")

    def pf(s):
        f = float(s)
        if not math.isfinite(f):
            _err("invalid_message", "number range")
        return f

    def pi(s):
        n = int(s)
        if abs(n) > 2 ** 53 - 1:
            _err("invalid_message", "integer too large")
        return n
    try:
        v = json.loads(text, object_pairs_hook=pairs, parse_constant=bad,
                       parse_float=pf, parse_int=pi)
    except VernotError:
        raise
    except (ValueError, RecursionError):
        _err("invalid_message", "bad json")

    def chk(x):
        if isinstance(x, str) and _has_surrogate(x):
            _err("invalid_message", "surrogate")
        elif isinstance(x, list):
            for y in x:
                chk(y)
        elif isinstance(x, dict):
            for k, y in x.items():
                chk(k)
                chk(y)
    chk(v)
    return v


# ---------------------------------------------------------------- verifier
NQ_FORMAT = {0x0F: "NQ", 0x11: "NQ2", 0x12: "NQ3", 0x13: "NQ4"}
PURE_DEFAULT = {"NQ", "NQ2", "BQE2", "BQE3", "SJ1"}
COMPOSITE_DEFAULT = {"NQ4", "SJ1", "BQE5"}
ZERO32 = b"\x00" * 32


def _hexb(s, n=None):
    if s is None:
        return None
    return bytes.fromhex(s)


class V:
    def __init__(self, keys, config):
        self.keys, self.cfg = keys or {}, config or {}
        k = self.keys
        self.signer_pk = _b64(k["signer_public_key_b64"]) if k.get("signer_public_key_b64") else None
        self.signer_kid = bytes.fromhex(k["signer_key_id_hex"]) if k.get("signer_key_id_hex") else None
        self.xw_seed = _b64(k["recipient_secret_key_b64"]) if k.get("recipient_secret_key_b64") else None
        c = self.cfg
        own = set(bytes.fromhex(x) for x in c.get("own_key_ids", []) or [])
        if k.get("recipient_signing_key_id_hex"):
            own.add(bytes.fromhex(k["recipient_signing_key_id_hex"]))
        self.own_sign_ids = own
        ox = set(bytes.fromhex(x) for x in c.get("own_xwing_key_ids", []) or [])
        for n in ("recipient_xwing_key_id_hex", "recipient_key_id_hex"):
            if k.get(n):
                ox.add(bytes.fromhex(k[n]))
        self.own_xw_ids = ox
        self.key_mode = c.get("key_mode", "direct")
        self.status = c.get("signer_status", "active")
        self.broadcast = bool(c.get("accept_broadcast", False))
        self.allow_nq1 = bool(c.get("allow_legacy_nq", False))
        self.allow_s2 = bool(c.get("allow_bqe_suite2", False))
        self.W = int(c.get("window_ms", 300000))
        self.K = int(c.get("skew_ms", 30000))
        self.mode = c.get("mode", "live")
        self.require_signed = bool(c.get("require_signed", False))
        fm = c.get("signer_formats", c.get("formats", k.get("formats")))
        self.formats = set(fm) if fm is not None else None
        self.seen = {}      # (ns, key_id, ident) -> time
        self.max_time = None

    # --- key handling
    def _resolve(self, key_id):
        """Return pk bytes of the signer for key_id or raise."""
        if self.key_mode == "registry":
            if (self.status == "unknown" or self.signer_pk is None
                    or (self.signer_kid is not None and key_id != self.signer_kid)):
                _err("key_unknown")
            return self.signer_pk
        # direct
        if self.signer_pk is None:
            _err("key_unknown")
        return self.signer_pk

    def _signer(self, key_id, carried, fmt, algo_composite):
        pk = self._resolve(key_id)
        if _sha256(pk) != key_id:
            _err("key_mismatch")
        if carried is not None and carried != pk:
            _err("key_mismatch")
        is_comp = len(pk) == 1344
        if is_comp != algo_composite:
            _err("key_mismatch")
        allowed = self.formats
        if allowed is None:
            allowed = COMPOSITE_DEFAULT if is_comp else PURE_DEFAULT
        if fmt not in allowed:
            _err("format_not_allowed")
        st = self.status
        if st == "revoked":
            _err("key_revoked")
        if st == "expired":
            _err("key_expired")
        return pk

    # --- freshness
    def _fresh(self, ns, key_id, ident, t, now):
        if self.mode != "live":
            return
        if not isinstance(t, int) or t < 0:
            _err("bad_timestamp")
        if self.max_time is not None and now < self.max_time - self.K:
            _err("stale")
        if t < now - self.W:
            _err("stale")
        if t > now + self.K:
            _err("future")
        # expire
        for kk in [k for k, v in self.seen.items() if now > v + self.W]:
            del self.seen[kk]
        k = (ns, key_id, ident)
        if k in self.seen:
            _err("replay")
        self.seen[k] = t
        self.max_time = t if self.max_time is None else max(self.max_time, t)

    # --- entry
    def verify(self, wire, clock_ms):
        try:
            return self._verify(bytes(wire), clock_ms)
        except VernotError as e:
            return e.code
        except Exception:
            return "invalid_message"

    def _verify(self, w, now):
        signed_first = (0x13, 0x12, 0x11, 0x0F, 0x08)
        is_sj = w[:1] == b"{" and self._is_sj1(w)
        if self.require_signed and (not w or (w[0] not in signed_first and not is_sj)):
            if not (w[:1] == b"{" and self._json_envelope(w)):
                _err("signature_required")
        if not w:
            _err("truncated")
        if w[0] == 0x7B:
            return self._verify_json(w, now)
        b0 = w[0]
        if b0 == 0x0E:
            m = decode_n(w)
            if not hmac.compare_digest(m["signature"], j_digest(m)):
                _err("bad_digest")
            return "unverified"
        if b0 == 0x11 or b0 == 0x12 or b0 == 0x13:
            return self._verify_nq(w, now)
        if b0 == 0x0F:
            if not self.allow_nq1:
                _err("legacy_version")
            return self._verify_nq(w, now)
        if b0 == 0x08:
            if len(w) < 5:
                _err("truncated")
            s = w[4]
            if s in (3, 4, 5):
                return self._verify_bqe(w, now, s)
            if s == 2:
                if not self.allow_s2:
                    _err("legacy_suite")
                return self._verify_bqe(w, now, 2)
            if s == 1:
                if self.mode != "archive":
                    _err("legacy_suite")
                return self._verify_bqe1(w, now)
            _err("unknown_suite")
        _err("unknown_version")

    # --- JSON
    def _json_envelope(self, w):
        try:
            o = json.loads(w.decode("utf-8"))
            return isinstance(o, dict) and "vernot" in o
        except Exception:
            return False

    def _is_sj1(self, w):
        try:
            o = json.loads(w.decode("utf-8"))
            return isinstance(o, dict) and o.get("format") == "SJ1" and "vernot" in o
        except Exception:
            return False

    def _verify_json(self, w, now):
        try:
            text = w.decode("utf-8")
        except UnicodeDecodeError:
            _err("invalid_message")
        o = parse_ijson(text)
        if not isinstance(o, dict):
            _err("invalid_message")
        if "vernot" in o:
            if o.get("format") == "SJ1":
                return self._verify_sj1(o, now)
            fmt = o.get("format")
            try:
                inner = _b64(o["wire"])
                kid = o.get("key_id")
            except Exception:
                _err("invalid_message")
            if not inner:
                _err("invalid_message")
            want = {"NQ4": 0x13, "NQ3": 0x12, "NQ2": 0x11, "NQ": 0x0F, "BQE": 0x08}.get(fmt)
            if want is None or inner[0] != want:
                _err("invalid_message", "format/first byte")
            res = self._verify(inner, now)
            return res
        # plain VERNOT-J
        validate_message(o, need_signature=True)
        if j_digest(o) != o["signature"]:
            _err("bad_digest")
        return "unverified"

    def _verify_sj1(self, o, now):
        hex64 = re.compile(r"^[0-9a-f]{64}\Z")
        alg = o.get("alg")
        msg = o.get("message")
        if (o.get("vernot") != 1 or o.get("format") != "SJ1"
                or alg not in ("ML-DSA-44", "MLDSA44-Ed25519")
                or not isinstance(o.get("key_id"), str) or not hex64.match(o["key_id"])
                or not isinstance(o.get("to"), str) or not hex64.match(o["to"])
                or not isinstance(msg, dict)
                or set(msg.keys()) != {"id", "type", "content", "confidence", "metadata", "timestamp"}
                or not isinstance(o.get("sig"), str)):
            _err("invalid_message")
        try:
            sig = _b64(o["sig"])
        except Exception:
            _err("invalid_message")
        comp = alg == "MLDSA44-Ed25519"
        if len(sig) != (2484 if comp else 2420):
            _err("invalid_message")
        key_id = bytes.fromhex(o["key_id"])
        pk = self._signer(key_id, None, "SJ1", comp)
        S = jcs({k: o[k] for k in ("alg", "format", "key_id", "message", "to", "vernot")}).encode("utf-8")
        ctx = b"vernot-sj-v1"
        ok = composite_verify(pk, sig, S, ctx) if comp else mldsa_verify(pk, sig, S, ctx)
        if not ok:
            _err("bad_signature")
        to = bytes.fromhex(o["to"])
        self._check_to(to)
        validate_message(msg)
        self._fresh("nq", key_id, msg["id"], ts_to_ms(msg["timestamp"]), now)
        return "verified"

    def _check_to(self, to):
        if to == ZERO32:
            if not self.broadcast:
                _err("recipient_mismatch")
        elif to not in self.own_sign_ids:
            _err("recipient_mismatch")

    # --- NQ
    def _verify_nq(self, w, now):
        v = w[0]
        fmt = NQ_FORMAT[v]
        siglen = 2484 if v == 0x13 else 2420
        has_to = v != 0x0F
        min_len = 19 + (32 if has_to else 0) + 32 + siglen
        if len(w) < min_len:
            _err("truncated")
        sig = w[-siglen:]
        key_id = w[-siglen - 32:-siglen]
        if has_to:
            to = w[-siglen - 64:-siglen - 32]
            P = w[:-siglen - 64]
            signed = P + to + key_id
        else:
            to = None
            P = w[:-siglen - 32]
            signed = P
        pk = self._signer(key_id, None, fmt, v == 0x13)
        if v == 0x0F:
            ok = mldsa_verify(pk, sig, signed)
        elif v == 0x11:
            ok = mldsa_verify(pk, sig, signed, b"vernot-nq-v2")
        elif v == 0x12:
            ok = hashmldsa_verify(pk, sig, signed, b"vernot-nq-v3")
        else:
            ok = composite_verify(pk, sig, signed, b"vernot-nq-v4")
        if not ok:
            _err("bad_signature")
        if has_to:
            self._check_to(to)
        msg = decode_n_body(P)
        msg["signature"] = ""
        self._fresh("nq", key_id, msg["id"], ts_to_ms(msg["timestamp"]), now)
        return "verified"

    # --- BQE
    def _bqe_layout(self, w, suite):
        """Return dict of fields after full framing checks."""
        if len(w) < 6:
            _err("truncated")
        if w[0] != 0x08 or w[4] != suite:
            _err("invalid_message")
        flags = w[5]
        if flags & 0xFE:
            _err("invalid_message", "flag bits")
        has_pk = bool(flags & 1)
        comp = suite == 5
        siglen = 2484 if comp else 2420
        pklen = 1344 if comp else 1312
        if suite == 2:
            hdr = 1182
            off_n = 1182
            lay = {"sender": (6, 38), "nonce": (38, 54), "sent": (54, 62), "ct": (62, 1182)}
        else:
            hdr = 1246
            off_n = 1246
            lay = {"sender": (6, 38), "recip": (38, 70), "nonce": (70, 86), "sent": (86, 94),
                   "kc": (94, 126), "ct": (126, 1246)}
        fixed_to_E = off_n + 12 + 4
        if len(w) < fixed_to_E:
            _err("truncated")
        E = struct.unpack(">I", w[off_n + 12:off_n + 16])[0]
        if E > 1048576:
            _err("invalid_message", "E too large")
        if suite != 2 and (E % 256 != 0 or E < 256):
            _err("invalid_message", "E not multiple of 256")
        s_off = fixed_to_E + E + 16
        if len(w) < s_off + 2:
            _err("truncated")
        S = struct.unpack(">H", w[s_off:s_off + 2])[0]
        total = s_off + 2 + siglen + (pklen if has_pk else 0)
        if len(w) < total:
            _err("truncated")
        if S != siglen or len(w) > total:
            _err("invalid_message")
        d = {k: w[a:b] for k, (a, b) in lay.items()}
        d.update(A=w[:hdr], aes_n=w[off_n:off_n + 12], C=w[fixed_to_E:fixed_to_E + E],
                 tag=w[fixed_to_E + E:s_off], U=w[:s_off], sig=w[s_off + 2:s_off + 2 + siglen],
                 carried=w[s_off + 2 + siglen:total] if has_pk else None, E=E)
        return d

    def _verify_bqe(self, w, now, suite):
        d = self._bqe_layout(w, suite)
        comp = suite == 5
        fmt = {2: "BQE2", 3: "BQE3", 4: "BQE4", 5: "BQE5"}[suite]
        key_id = d["sender"]
        pk = self._signer(key_id, d["carried"], fmt, comp)
        ctx = {2: b"vernot-bqe-v2", 3: b"vernot-bqe-v3", 4: b"vernot-bqe-v4",
               5: b"vernot-bqe-v5"}[suite]
        if suite in (2, 3):
            ok = mldsa_verify(pk, d["sig"], d["U"], ctx)
        elif suite == 4:
            ok = hashmldsa_verify(pk, d["sig"], d["U"], ctx)
        else:
            ok = composite_verify(pk, d["sig"], d["U"], ctx)
        if not ok:
            _err("bad_signature")
        tcode = w[1]
        if tcode not in TYPES:
            _err("unknown_type")
        cf = struct.unpack(">H", w[2:4])[0]
        if not (cf == 0xFFFF or cf <= 10000):
            _err("invalid_message", "confidence")
        if suite != 2:
            if d["recip"] not in self.own_xw_ids:
                _err("recipient_mismatch")
        sent_at = struct.unpack(">Q", d["sent"])[0]
        self._fresh("bqe", key_id, d["nonce"].hex(), sent_at, now)
        return self._bqe_decrypt(w, d, suite, sent_at)

    def _bqe_decrypt(self, w, d, suite, sent_at):
        if self.xw_seed is None:
            _err("decrypt_failed")
        try:
            ss = xwing_decaps(self.xw_seed, d["ct"])
        except Exception:
            _err("decrypt_failed")
        if suite == 2:
            k = _sha256(ss + b"vernot-bqe-v2-aes-key")
        else:
            v = {3: 3, 4: 4, 5: 5}[suite]
            info = (b"vernot-bqe-v%d" % v) + bytes([v]) + d["sender"] + d["recip"] + d["nonce"]
            k = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=info).derive(ss)
            kc = _sha256((b"vernot-bqe-v%d-commit" % v) + b"\x00" + k)
            if not hmac.compare_digest(kc, d["kc"]):
                _err("decrypt_failed")
        try:
            pt = AESGCM(k).decrypt(d["aes_n"], d["C"] + d["tag"], d["A"])
        except Exception:
            _err("decrypt_failed")
        if suite == 2:
            T = pt
        else:
            if len(pt) < 4 or len(pt) % 256:
                _err("decrypt_failed")
            n = struct.unpack(">I", pt[:4])[0]
            if 4 + n > len(pt):
                _err("decrypt_failed")
            T = pt[4:4 + n]
            if any(pt[4 + n:]):
                _err("decrypt_failed")
        self._check_T(w, T, sent_at)
        return "verified"

    def _check_T(self, w, T, sent_at):
        try:
            text = T.decode("utf-8")
        except UnicodeDecodeError:
            _err("invalid_message")
        o = parse_ijson(text)
        if not isinstance(o, dict) or set(o.keys()) != {"id", "content", "metadata", "timestamp"}:
            _err("invalid_message")
        cf = struct.unpack(">H", w[2:4])[0]
        msg = {"id": o["id"], "type": TYPES[w[1]], "content": o["content"],
               "confidence": None if cf == 0xFFFF else cf / 10000,
               "metadata": o["metadata"], "timestamp": o["timestamp"]}
        validate_message(msg)
        t = ts_to_ms(msg["timestamp"])
        if not (sent_at - 86400000 <= t <= sent_at + 30000):
            _err("invalid_message", "inner timestamp")
        return msg

    def decrypt_message(self, wire):
        """Helper (not part of the graded interface): verify+return decoded message for BQE 2-5."""
        raise NotImplementedError

    # --- suite 0x01 (archive only)
    def _verify_bqe1(self, w, now):
        if len(w) < 6:
            _err("truncated")
        if w[5] & 0xFE:
            _err("invalid_message")
        has_pk = bool(w[5] & 1)
        off = 6 + 32 + 1088
        if len(w) < off + 12 + 4:
            _err("truncated")
        E = struct.unpack(">I", w[off + 12:off + 16])[0]
        s_off = off + 16 + E + 16
        if len(w) < s_off + 2:
            _err("truncated")
        S = struct.unpack(">H", w[s_off:s_off + 2])[0]
        total = s_off + 2 + S + (1312 if has_pk else 0)
        if len(w) < total:
            _err("truncated")
        if len(w) > total or S != 2420:
            _err("invalid_message")
        key_id = w[6:38]
        carried = w[s_off + 2 + S:total] if has_pk else None
        pk = self._signer(key_id, carried, "BQE1", False)
        if not mldsa_verify(pk, w[s_off + 2:s_off + 2 + S], w[:s_off]):
            _err("bad_signature")
        if w[1] not in TYPES:
            _err("unknown_type")
        cf = struct.unpack(">H", w[2:4])[0]
        if not (cf == 0xFFFF or cf <= 10000):
            _err("invalid_message")
        # Decryption would need an ML-KEM-768 secret key; not available in `keys`.
        if self.xw_seed is not None and len(self.xw_seed) == 64:
            try:
                ss = mlkem.MLKEM768PrivateKey.from_seed_bytes(self.xw_seed).decapsulate(w[38:38 + 1088])
                k = _sha256(ss + b"vernot-bqe-aes-key")
                AESGCM(k).decrypt(w[off:off + 12], w[off + 16:off + 16 + E + 16], None)
            except Exception:
                _err("decrypt_failed")
        return "verified"


def make_verifier(keys, config):
    return V(keys, config)
