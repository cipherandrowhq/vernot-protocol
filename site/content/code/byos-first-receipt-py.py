# Bring your own stack guide, Python. Run against vernot 0.2.0 and a VERNOT Cloud API key:
# VERNOT_API_KEY=... python byos-first-receipt.py  (prints "1. verified: True" ... "4. receipt: ok")
import base64, json, os, urllib.request
from vernot import (Vernot, Stamper, StaticKeyResolver, KeyRecord, create_identity,
                    load_or_create_identity, new_message, public_record, register_agent_key)
from vernot.receipts import TrustedLog, verify_receipt

api_url = os.environ.get("VERNOT_API_URL", "https://api.vernot.dev")
api_key = os.environ["VERNOT_API_KEY"]  # your sandbox key

# 1. Your agent's ML-DSA-44 key. Made once, kept in ~/.vernot/identity.json.
me = load_or_create_identity()
# Agent names are shared by every account, so make yours unique: here, part of the key id.
agent_id = f"billing-bot-{me.key_id[:8]}"
partner = create_identity()  # stands in for the system you talk to

# 2. Sign a message to the partner, and check it as the partner would.
peers = [public_record(me, agent_id), public_record(partner, "erp")]
envelope = Vernot(me, peers).sign(new_message("task_request", "Pay invoice INV-2209, $4,180.00"), partner.key_id)
check = Vernot(partner, peers).verify(envelope, from_=me.key_id)
print("1. verified:", check.actionable)

# 3. Register the agent's public key with your account. Once per key.
reg = register_agent_key(api_url, api_key, me, agent_id)
assert reg["status"] != "failed", reg
print("2. key:", reg["status"])

# 4. Stamp it. Only the key id, a 64 byte hash and the signature leave your machine.
out = Stamper(api_url, api_key, signer_public_key=me.public_key).stamp(envelope)
assert out.status == "stamped", (out.status, out.reason, out.next)
print("3. stamped, log index", out.receipt["attestation"]["log_index"])

# 5. Check the receipt offline with VERNOT Cloud's public keys (pin them in production).
tk = json.load(urllib.request.urlopen(f"{api_url}/v1/trust-keys"))
b64url = lambda s: base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))
attester = KeyRecord(tk["attester"]["key_id"], b64url(tk["attester"]["public_key"]), "ML-DSA-44", "receipt-attester", "Cipher & Row")
log = TrustedLog(b64url(tk["receipt_log"]["public_key"]), tk["receipt_log"]["origin"])
wire = b64url(envelope["wire"])
v = verify_receipt(out.receipt, wire, StaticKeyResolver([attester]), [log],
                   signer_resolver=StaticKeyResolver([public_record(me)]))
print("4. receipt: ok" if v.ok else "4. receipt: did not verify (see v.reason)")
