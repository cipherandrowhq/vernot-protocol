# SPDX-License-Identifier: Apache-2.0
"""Sign a VERNOT webhook in Python 3.9+ (the sender side of verify.py).

pip install dilithium-py            (ML-DSA-44, FIPS 204)
pip install cryptography            (only for the optional Ed25519 v2a token)

Each delivery gets three headers: webhook-id, webhook-timestamp, webhook-signature.
Signed content, the same digest Standard Webhooks v2a signs:
    D = SHA-256(endpoint_id "." msg_id "." timestamp "." body)
Tokens: vn1 = ML-DSA-44(D, ctx "vernot-webhook-v1"); v2a = Ed25519(D);
v1 = HMAC-SHA256(secret, msg_id "." timestamp "." body), for receivers not yet on VERNOT.
Retries reuse msg_id with a new timestamp. During a key rotation, pass both ML-DSA keys.
"""
import base64
import hashlib
import hmac
import re
import time

from dilithium_py.ml_dsa import ML_DSA_44

CTX = b"vernot-webhook-v1"
ID = re.compile(r"^[A-Za-z0-9_:\-]{1,256}$")
MAX_TOKENS = 16


def ml_dsa_44_key_from_seed(seed):
    """(public_key, secret_key) bytes from a 32-byte seed (FIPS 204 ML-DSA.KeyGen_internal)."""
    if len(seed) != 32:
        raise ValueError("seed must be 32 bytes")
    return ML_DSA_44.key_derive(seed)


def webhook_digest(endpoint_id, msg_id, timestamp, body):
    if not ID.match(endpoint_id) or not ID.match(msg_id):
        raise ValueError("endpoint_id and msg_id must match [A-Za-z0-9_:-]{1,256}")
    if not isinstance(timestamp, int) or isinstance(timestamp, bool) or not 0 <= timestamp < 10**15:
        raise ValueError("timestamp must be whole seconds since the epoch")
    raw = body.encode() if isinstance(body, str) else bytes(body)
    return hashlib.sha256(f"{endpoint_id}.{msg_id}.{timestamp}.".encode() + raw).digest()


def _hmac_secret(secret):
    s = secret[6:] if secret.startswith("whsec_") else secret
    raw = base64.b64decode(s, validate=True)
    if len(raw) < 24:
        raise ValueError("hmac secret: whsec_ base64, 24 bytes or more")
    return raw


def sign_vernot_webhook(endpoint_id, msg_id, body, ml_dsa_secret_keys, timestamp=None,
                        ed25519_private_keys=(), hmac_secret=None):
    """Returns the three headers for one delivery.

    ml_dsa_secret_keys: one or more ML-DSA-44 secret keys (bytes, FIPS 204 encoding).
    ed25519_private_keys: optional cryptography Ed25519PrivateKey objects (hybrid receivers).
    hmac_secret: optional Standard Webhooks v1 secret (whsec_...).
    """
    if not ml_dsa_secret_keys:
        raise ValueError("at least one ml-dsa-44 key is required")
    ts = int(time.time()) if timestamp is None else timestamp
    d = webhook_digest(endpoint_id, msg_id, ts, body)
    tokens = ["vn1," + base64.b64encode(ML_DSA_44.sign(sk, d, ctx=CTX)).decode() for sk in ml_dsa_secret_keys]
    tokens += ["v2a," + base64.b64encode(k.sign(d)).decode() for k in ed25519_private_keys]
    if hmac_secret:
        raw = body.encode() if isinstance(body, str) else bytes(body)
        mac = hmac.new(_hmac_secret(hmac_secret), f"{msg_id}.{ts}.".encode() + raw, hashlib.sha256).digest()
        tokens.append("v1," + base64.b64encode(mac).decode())
    if len(tokens) > MAX_TOKENS:
        raise ValueError("too many signatures")
    return {"webhook-id": msg_id, "webhook-timestamp": str(ts), "webhook-signature": " ".join(tokens)}


if __name__ == "__main__":
    # Self-check against vectors.json: the seed-1 key is the vectors' key, our signature
    # verifies with verify.py, and a changed body does not. With a path argument, also
    # writes the delivery there so the Node and Go receivers can check it.
    import json, pathlib, sys
    from verify import verify_vernot_webhook

    here = pathlib.Path(__file__).parent
    v = json.loads((here / "vectors.json").read_text())
    pk, sk = ml_dsa_44_key_from_seed(bytes([1]) * 32)
    case = v["cases"][0]
    ts = int(case["headers"]["webhook-timestamp"])
    ok = base64.b64encode(pk).decode() == v["keys"][0]["public_key"]
    print("seed key matches vectors", "ok" if ok else "MISMATCH")
    h = sign_vernot_webhook(case["endpoint_id"], case["headers"]["webhook-id"], case["body"], [sk], timestamp=ts)
    good = verify_vernot_webhook(case["endpoint_id"], h, case["body"], v["keys"], now_sec=ts)
    bad = verify_vernot_webhook(case["endpoint_id"], h, case["body"] + " ", v["keys"], now_sec=ts)
    print("signed delivery verifies", "ok" if good else "MISMATCH")
    print("changed body refused", "ok" if not bad else "MISMATCH")
    if len(sys.argv) > 1:
        pathlib.Path(sys.argv[1]).write_text(json.dumps(
            {"sender": "python", "endpoint_id": case["endpoint_id"], "headers": h, "body": case["body"]}, indent=2) + "\n")
    sys.exit(0 if ok and good and not bad else 1)
