# SPDX-License-Identifier: Apache-2.0
"""Verify a VERNOT signed webhook in Python 3.9+.

pip install dilithium-py   (pure Python ML-DSA, FIPS 204; any FIPS 204 library works:
liboqs-python, or pyca/cryptography where it ships ML-DSA)
Pass the raw body bytes exactly as received and your own endpoint id (from your config).
"""
import base64
import hashlib
import re
import time

from dilithium_py.ml_dsa import ML_DSA_44

CTX = b"vernot-webhook-v1"
ID = re.compile(r"^[A-Za-z0-9_:\-]{1,256}$")
TOLERANCE_SEC = 300


def verify_vernot_webhook(endpoint_id, headers, body, keys, now_sec=None):
    """keys: list of {"alg": "ml-dsa-44", "public_key": base64} from the sender's key set."""
    h = {k.lower(): v for k, v in headers.items()}
    msg_id, ts, sigs = h.get("webhook-id"), h.get("webhook-timestamp"), h.get("webhook-signature")
    if not (msg_id and ts and sigs) or not ID.match(msg_id) or not ID.match(endpoint_id):
        return False
    if not re.fullmatch(r"[0-9]{1,15}", ts):
        return False
    now_sec = int(time.time()) if now_sec is None else now_sec
    if abs(now_sec - int(ts)) > TOLERANCE_SEC:
        return False
    raw = body.encode() if isinstance(body, str) else body
    digest = hashlib.sha256(f"{endpoint_id}.{msg_id}.{ts}.".encode() + raw).digest()
    pks = [base64.b64decode(k["public_key"]) for k in keys
           if k.get("alg") == "ml-dsa-44" and k.get("status") != "revoked"]
    for token in sigs.strip().split()[:16]:
        if not token.startswith("vn1,"):
            continue
        try:
            sig = base64.b64decode(token[4:], validate=True)
        except ValueError:
            continue
        for pk in pks:
            try:
                if ML_DSA_44.verify(pk, digest, sig, ctx=CTX):
                    return True
            except Exception:
                pass
    return False
    # Then dedupe on (endpoint_id, webhook-id): reply 2xx to a repeat you already handled.


if __name__ == "__main__":
    import json, pathlib, sys
    v = json.loads((pathlib.Path(__file__).parent / "vectors.json").read_text())
    bad = 0
    for c in v["cases"]:
        got = verify_vernot_webhook(c["endpoint_id"], c["headers"], c["body"], v["keys"],
                                    now_sec=int(c["headers"]["webhook-timestamp"]))
        print(c["name"], "ok" if got == c["expect"] else "MISMATCH")
        bad += got != c["expect"]
    # Deliveries signed by the other senders (sign.py, go/sign.go), as JSON files.
    for p in sys.argv[1:]:
        d = json.loads(pathlib.Path(p).read_text())
        ts = int(d["headers"]["webhook-timestamp"])
        got = verify_vernot_webhook(d["endpoint_id"], d["headers"], d["body"], v["keys"], now_sec=ts)
        print(d["sender"], "delivery", "ok" if got else "MISMATCH")
        bad += not got
    sys.exit(1 if bad else 0)
