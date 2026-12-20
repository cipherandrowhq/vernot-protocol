# SPDX-License-Identifier: Apache-2.0
"""Proof that the person on the call approved a held action: a one-time code sent to a number you already
have on file, or a passkey (WebAuthn) tapped on their own phone. Same behaviour as kit/vernot-twilio/src/proof.ts.

    line = VernotLine(agent, approver, proof=OneTimeCode(deliver=lambda code, ctx: send_sms(on_file_number, code)))
    out = transfer({"amount": 900})     # Outcome(status="needs_confirmation", challenge=Challenge(say=...))
    call.confirm("one two three four five six")   # checks the code, then signs the approval and runs the tool

The signing key is still yours: the signed approval records which method you checked ("one_time_code" or
"passkey"), and for a passkey it carries the SHA-256 of the assertion, which you keep (Closed.evidence) so an
auditor can check the passkey signature too. Nothing here proves a person's identity beyond "controls that
phone / that passkey".
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from html import escape
from typing import Any, Callable, Optional, Protocol

__all__ = [
    "ProofContext", "Challenge", "ProofResult", "OneTimeCode", "PasskeyProof", "MemoryPasskeyStore", "PasskeyCredential",
    "twilio_sms", "spoken_digits", "verify_assertion", "passkey_challenge", "passkey_evidence_sha256", "verify_passkey_evidence",
]


@dataclass
class ProofContext:
    principal: str
    tool: str
    wire: str    # wire_sha256 of the held call: what the approval will name
    trail: str


@dataclass
class Challenge:
    id: str
    kind: str    # "code" | "passkey"
    say: str     # what to tell the caller
    url: Optional[str] = None


@dataclass
class ProofResult:
    ok: bool
    reason: str = ""
    final: bool = False                   # no more tries: the held call is denied
    evidence_sha256: Optional[str] = None  # goes into the signed approval as reason_sha256
    evidence: Any = None


class ApprovalProof(Protocol):
    method: str

    def begin(self, ctx: ProofContext) -> Challenge: ...
    def check(self, challenge_id: str, answer: Any = None) -> ProofResult: ...


def _sha(b: "bytes | str") -> str:
    return hashlib.sha256(b.encode() if isinstance(b, str) else b).hexdigest()


def _b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _from_b64u(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


# ─── one-time code ────────────────────────────────────────────────────────────

_WORDS = {"zero": "0", "oh": "0", "o": "0", "one": "1", "two": "2", "to": "2", "too": "2", "three": "3", "four": "4", "for": "4",
          "five": "5", "six": "6", "seven": "7", "eight": "8", "ate": "8", "nine": "9"}


def spoken_digits(s: str) -> str:
    """"one two 3", "1-2-3" and "123" all become "123". Anything else is dropped."""
    return "".join(w if w.isdigit() else _WORDS.get(w, "") for w in re.split(r"[\s,.\-]+", s.lower()))


class OneTimeCode:
    """A short code the caller reads back. Single use, 3 tries, 5 minutes by default; the server keeps only an HMAC of it.
    `deliver(code, ctx)` sends it: to a number or address you already have on file, never one the caller gives you."""
    method = "one_time_code"

    def __init__(self, deliver: Callable[[str, ProofContext], Any], digits: int = 6, ttl_ms: int = 5 * 60_000,
                 max_tries: int = 3, now: Callable[[], float] = time.time):
        self.deliver, self.digits, self.ttl_ms, self.max_tries, self.now = deliver, digits, ttl_ms, max_tries, now
        self._key = os.urandom(32)
        self._open: dict[str, dict] = {}

    def _mac(self, id: str, code: str) -> bytes:
        return hmac.new(self._key, f"{id}:{code}".encode(), hashlib.sha256).digest()

    def begin(self, ctx: ProofContext) -> Challenge:
        id = secrets.token_hex(9)
        code = str(secrets.randbelow(10 ** self.digits)).zfill(self.digits)
        self._open[id] = {"mac": self._mac(id, code), "tries": 0, "expires": self.now() * 1000 + self.ttl_ms}
        try:
            self.deliver(code, ctx)
        except Exception as e:  # noqa: BLE001
            del self._open[id]
            raise RuntimeError(f"code_not_sent: {e}") from e
        return Challenge(id, "code", f"I sent a {self.digits}-digit code to your phone. Ask the caller to read it back, "
                                     "then check it. Do not say the code yourself.")

    def check(self, id: str, answer: Any = None) -> ProofResult:
        c = self._open.get(id)
        if c is None:
            return ProofResult(False, "no_challenge", True)
        if self.now() * 1000 > c["expires"]:
            del self._open[id]
            return ProofResult(False, "expired", True)
        given = spoken_digits(str(answer or ""))
        if len(given) == self.digits and hmac.compare_digest(self._mac(id, given), c["mac"]):
            del self._open[id]
            return ProofResult(True)
        c["tries"] += 1
        if c["tries"] >= self.max_tries:
            del self._open[id]
            return ProofResult(False, "too_many_tries", True)
        return ProofResult(False, "wrong_code")


def twilio_sms(account_sid: str, auth_token: str, from_: str,
               post: Optional[Callable[[str, dict, bytes], int]] = None) -> Callable[[str, str], None]:
    """Sends a code or link by SMS with Twilio's REST API. `to` must be a number you already have on file.
    post(url, headers, body) -> http status, injectable for tests."""
    def default_post(url: str, headers: dict, body: bytes) -> int:
        try:
            with urllib.request.urlopen(urllib.request.Request(url, data=body, headers=headers, method="POST"), timeout=10) as r:
                return r.status
        except urllib.error.HTTPError as e:
            return e.code

    def send(to: str, body: str) -> None:
        auth = base64.b64encode(f"{account_sid}:{auth_token}".encode()).decode()
        status = (post or default_post)(f"https://api.twilio.com/2010-04-01/Accounts/{account_sid}/Messages.json",
                                         {"Authorization": "Basic " + auth, "Content-Type": "application/x-www-form-urlencoded"},
                                         urllib.parse.urlencode({"To": to, "From": from_, "Body": body}).encode())
        if not 200 <= status < 300:
            raise RuntimeError(f"twilio_sms_{status}")
    return send


# ─── passkey (WebAuthn) ───────────────────────────────────────────────────────

@dataclass
class PasskeyCredential:
    id: str            # base64url credential id
    public_key: str    # base64 SPKI DER public key (response.getPublicKey())
    alg: int           # COSE algorithm: -7 ES256, -8 EdDSA, -257 RS256
    sign_count: int = 0


class MemoryPasskeyStore:
    """Subclass (list / save / set_sign_count) to keep passkeys in your own database."""

    def __init__(self) -> None:
        self._m: dict[str, list[PasskeyCredential]] = {}

    def list(self, label: str) -> list[PasskeyCredential]:
        return [PasskeyCredential(c.id, c.public_key, c.alg, c.sign_count) for c in self._m.get(label, [])]

    def save(self, label: str, c: PasskeyCredential) -> None:
        self._m[label] = [x for x in self._m.get(label, []) if x.id != c.id] + [PasskeyCredential(c.id, c.public_key, c.alg, c.sign_count)]

    def set_sign_count(self, label: str, id: str, n: int) -> None:
        for c in self._m.get(label, []):
            if c.id == id:
                c.sign_count = n


def passkey_challenge(wire: str, nonce: str) -> bytes:
    """The challenge a passkey signs: tied to the one held call and one nonce. Auditors recompute it."""
    return hashlib.sha256(f"vernot-passkey-v1\n{wire}\n{nonce}".encode()).digest()


def verify_assertion(*, rp_id: str, origin: str, challenge: bytes, public_key: str, alg: int, sign_count: int = 0,
                     authenticator_data: str, client_data_json: str, signature: str,
                     require_user_verification: bool = True) -> tuple[bool, "int | str"]:
    """The WebAuthn assertion checks (W3C level 3, 7.2) that matter here. Returns (True, new sign count) or (False, reason)."""
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec, ed25519, padding, rsa
    from cryptography.hazmat.primitives.serialization import load_der_public_key
    try:
        auth, cdj, sig = _from_b64u(authenticator_data), _from_b64u(client_data_json), _from_b64u(signature)
        cd = json.loads(cdj.decode())
        if not isinstance(cd, dict):
            return False, "client_data_not_json"
    except Exception:  # noqa: BLE001
        return False, "client_data_not_json"
    if cd.get("type") != "webauthn.get":
        return False, "wrong_type"
    try:
        ok_ch = isinstance(cd.get("challenge"), str) and hmac.compare_digest(_from_b64u(cd["challenge"]), challenge)
    except Exception:  # noqa: BLE001
        ok_ch = False
    if not ok_ch:
        return False, "wrong_challenge"
    if cd.get("origin") != origin:
        return False, "wrong_origin"
    if len(auth) < 37:
        return False, "authenticator_data_short"
    if not hmac.compare_digest(auth[:32], hashlib.sha256(rp_id.encode()).digest()):
        return False, "wrong_rp_id"
    flags = auth[32]
    if not flags & 0x01:
        return False, "user_not_present"
    if require_user_verification and not flags & 0x04:
        return False, "user_not_verified"
    count = int.from_bytes(auth[33:37], "big")
    if (count != 0 or sign_count != 0) and count <= sign_count:
        return False, "sign_count_not_increasing"
    data = auth + hashlib.sha256(cdj).digest()
    try:
        key = load_der_public_key(base64.b64decode(public_key))
    except Exception:  # noqa: BLE001
        return False, "bad_public_key"
    try:
        if alg == -7 and isinstance(key, ec.EllipticCurvePublicKey):
            key.verify(sig, data, ec.ECDSA(hashes.SHA256()))
        elif alg == -8 and isinstance(key, ed25519.Ed25519PublicKey):
            key.verify(sig, data)
        elif alg == -257 and isinstance(key, rsa.RSAPublicKey):
            key.verify(sig, data, padding.PKCS1v15(), hashes.SHA256())
        elif alg in (-7, -8, -257):
            return False, "bad_signature"
        else:
            return False, "unsupported_alg"
    except InvalidSignature:
        return False, "bad_signature"
    return True, count


def passkey_evidence_sha256(e: dict) -> str:
    """SHA-256 of the evidence: this is the reason_sha256 of the signed approval."""
    return _sha("\n".join(["vernot-passkey-evidence-v1", e["wire"], e["nonce"], e["credential"]["id"],
                           e["authenticatorData"], e["clientDataJSON"], e["signature"]]))


def verify_passkey_evidence(e: dict, *, wire: str, reason_sha256: str) -> tuple[bool, str]:
    """Offline check for an auditor: the evidence matches the held call, the passkey signed it, and its hash is the one in the approval."""
    if e["wire"] != wire:
        return False, "evidence_for_another_call"
    if passkey_evidence_sha256(e) != reason_sha256:
        return False, "evidence_hash_mismatch"
    ok, r = verify_assertion(rp_id=e["rpId"], origin=e["origin"], challenge=passkey_challenge(e["wire"], e["nonce"]),
                             public_key=e["credential"]["publicKey"], alg=e["credential"]["alg"], sign_count=0,
                             authenticator_data=e["authenticatorData"], client_data_json=e["clientDataJSON"], signature=e["signature"])
    return (True, "") if ok else (False, str(r))


class PasskeyProof:
    """A passkey tapped on the caller's own phone. The held call's hash is the WebAuthn challenge, so the tap
    approves that one action. Serve `route()` from your web server (it is framework free)."""
    method = "passkey"

    def __init__(self, rp_id: str, origin: str, store: Any, deliver: Optional[Callable[[str, ProofContext], Any]] = None,
                 base_path: str = "/approve", ttl_ms: int = 5 * 60_000, require_user_verification: bool = True,
                 now: Callable[[], float] = time.time):
        self.rp_id, self.origin, self.store, self.deliver = rp_id, origin, store, deliver
        self.base_path, self.ttl_ms, self.uv, self.now = base_path, ttl_ms, require_user_verification, now
        self._open: dict[str, dict] = {}
        self._enrol: dict[str, dict] = {}

    def _url(self, path: str) -> str:
        return self.origin.rstrip("/") + self.base_path + path

    def _ms(self) -> float:
        return self.now() * 1000

    def enroll_link(self, label: str) -> str:
        """One-time link to add a passkey for this caller label (`line.label(number)`). Give it only to a person you have signed in yourself."""
        t = secrets.token_hex(18)
        self._enrol[t] = {"label": label, "expires": self._ms() + 15 * 60_000}
        return self._url("/enroll/" + t)

    def begin(self, ctx: ProofContext) -> Challenge:
        if not self.store.list(ctx.principal):
            raise RuntimeError("no_passkey_enrolled")
        id = secrets.token_hex(12)
        self._open[id] = {"nonce": secrets.token_hex(16), "ctx": ctx, "expires": self._ms() + self.ttl_ms, "done": None}
        url = self._url("/" + id)
        if self.deliver:
            try:
                self.deliver(url, ctx)
            except Exception as e:  # noqa: BLE001
                del self._open[id]
                raise RuntimeError(f"link_not_sent: {e}") from e
        return Challenge(id, "passkey", "I sent a link to your phone. Ask the caller to open it and approve with Face ID, "
                                        "fingerprint or their screen lock, then check again.", url)

    def check(self, id: str, answer: Any = None) -> ProofResult:
        c = self._open.get(id)
        if c is None:
            return ProofResult(False, "no_challenge", True)
        if self._ms() > c["expires"]:
            del self._open[id]
            return ProofResult(False, "expired", True)
        if c["done"] is None:
            return ProofResult(False, "waiting")
        del self._open[id]
        return ProofResult(True, evidence=c["done"], evidence_sha256=passkey_evidence_sha256(c["done"]))

    def complete(self, id: str, a: dict) -> tuple[bool, str]:
        """The phone's answer. Called by route(); exposed for tests and custom servers."""
        c = self._open.get(id)
        if c is None or self._ms() > c["expires"]:
            return False, "no_challenge"
        if c["done"] is not None:
            return False, "already_used"
        ctx: ProofContext = c["ctx"]
        cred = next((x for x in self.store.list(ctx.principal) if x.id == a.get("id")), None)
        if cred is None:
            return False, "unknown_credential"
        ok, r = verify_assertion(rp_id=self.rp_id, origin=self.origin, challenge=passkey_challenge(ctx.wire, c["nonce"]),
                                 public_key=cred.public_key, alg=cred.alg, sign_count=cred.sign_count,
                                 authenticator_data=a["authenticatorData"], client_data_json=a["clientDataJSON"],
                                 signature=a["signature"], require_user_verification=self.uv)
        if not ok:
            return False, str(r)
        self.store.set_sign_count(ctx.principal, cred.id, int(r))
        c["done"] = {"rpId": self.rp_id, "origin": self.origin, "nonce": c["nonce"], "wire": ctx.wire,
                     "credential": {"id": cred.id, "publicKey": cred.public_key, "alg": cred.alg},
                     "authenticatorData": a["authenticatorData"], "clientDataJSON": a["clientDataJSON"], "signature": a["signature"]}
        return True, ""

    def route(self, method: str, path: str, body: Any = None) -> Optional[tuple[int, str, str]]:
        """Framework-free routes: GET {base}/:id (approve page), POST {base}/:id (assertion), GET and POST {base}/enroll/:token.
        Returns (status, content_type, body) or None for other paths."""
        def js(status: int, v: Any) -> tuple[int, str, str]:
            return status, "application/json", json.dumps(v)
        base = re.escape(self.base_path)
        m = re.fullmatch(base + r"/enroll/([0-9a-f]{36})", path)
        if m:
            e = self._enrol.get(m.group(1))
            if e is None or self._ms() > e["expires"]:
                return 404, "text/plain", "link expired"
            if method == "GET":
                return 200, "text/html", _page("enroll", {"rpId": self.rp_id})
            b = body if isinstance(body, dict) else {}
            if method != "POST" or not b.get("id") or not b.get("publicKey") or b.get("alg") not in (-7, -8, -257):
                return js(400, {"ok": False, "reason": "bad_credential"})
            del self._enrol[m.group(1)]
            self.store.save(e["label"], PasskeyCredential(b["id"], b["publicKey"], int(b["alg"]), 0))
            return js(200, {"ok": True})
        m = re.fullmatch(base + r"/([0-9a-f]{24})", path)
        if not m:
            return None
        c = self._open.get(m.group(1))
        if c is None:
            return 404, "text/plain", "link expired"
        if method == "GET":
            ctx: ProofContext = c["ctx"]
            return 200, "text/html", _page("approve", {"rpId": self.rp_id, "tool": ctx.tool,
                                                         "challenge": _b64u(passkey_challenge(ctx.wire, c["nonce"])),
                                                         "allow": [x.id for x in self.store.list(ctx.principal)]})
        if method != "POST":
            return js(405, {"ok": False})
        a = body if isinstance(body, dict) else {}
        if not all(isinstance(a.get(k), str) for k in ("id", "authenticatorData", "clientDataJSON", "signature")):
            return js(400, {"ok": False, "reason": "bad_assertion"})
        ok, reason = self.complete(m.group(1), a)
        return js(200, {"ok": True}) if ok else js(403, {"ok": False, "reason": reason})


_APPROVE_JS = (
    'const c=await navigator.credentials.get({publicKey:{challenge:u(d.challenge),rpId:d.rpId,allowCredentials:d.allow.map(i=>({type:"public-key",id:u(i)})),userVerification:"required",timeout:120000}});\n'
    'const r=c.response,o=await post({id:b(c.rawId),authenticatorData:b(r.authenticatorData),clientDataJSON:b(r.clientDataJSON),signature:b(r.signature)});\n'
    'm.textContent=o.ok?"Approved. You can go back to the call.":"Not approved ("+o.reason+").";')
_ENROLL_JS = (
    'const c=await navigator.credentials.create({publicKey:{challenge:crypto.getRandomValues(new Uint8Array(32)),rp:{id:d.rpId,name:d.rpId},user:{id:crypto.getRandomValues(new Uint8Array(16)),name:"caller",displayName:"Caller"},pubKeyCredParams:[{type:"public-key",alg:-7},{type:"public-key",alg:-8},{type:"public-key",alg:-257}],authenticatorSelection:{userVerification:"required",residentKey:"preferred"},timeout:120000}});\n'
    'const r=c.response,o=await post({id:b(c.rawId),publicKey:btoa(String.fromCharCode(...new Uint8Array(r.getPublicKey()))),alg:r.getPublicKeyAlgorithm()});\n'
    'm.textContent=o.ok?"Passkey added.":"Could not add it ("+o.reason+").";')


def _page(kind: str, data: dict) -> str:
    approve = kind == "approve"
    title = "Approve" if approve else "Add a passkey"
    intro = (f"Your agent is waiting for you to approve <b>{escape(str(data.get('tool', '')))}</b>. Only approve it if you asked for it on the call."
             if approve else "Use your phone's Face ID, fingerprint or screen lock to add a passkey for approving actions on calls.")
    return ('<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">'
            f'<title>{title}</title>'
            '<style>:root{color-scheme:dark}body{margin:0;background:#0b1020;color:#e5e9f5;font:18px/1.5 system-ui,sans-serif}'
            'main{max-width:480px;margin:0 auto;padding:32px 20px}button{font:inherit;font-weight:700;padding:14px 22px;border-radius:12px;border:0;background:#7dd3fc;color:#04121f;width:100%}#m{margin-top:16px;color:#b6bfd9}</style>'
            f'<main id=app data-x="{escape(json.dumps(data), quote=True)}"><h1>{"Approve this action" if approve else "Add a passkey"}</h1><p>{intro}</p>'
            f'<button id=go>{"Approve" if approve else "Add passkey"}</button><p id=m></p></main>\n<script>\n'
            'const d=JSON.parse(document.getElementById("app").dataset.x),m=document.getElementById("m"),u=s=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0)),b=a=>btoa(String.fromCharCode(...new Uint8Array(a))).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"");\n'
            'const post=x=>fetch(location.pathname,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(x)}).then(r=>r.json());\n'
            'document.getElementById("go").onclick=async()=>{try{\n'
            + (_APPROVE_JS if approve else _ENROLL_JS) +
            '\n}catch(e){m.textContent="Cancelled.";}};\n</script></html>')
