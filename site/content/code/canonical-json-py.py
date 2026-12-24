# pip install rfc8785
import hashlib, json, rfc8785

def sha(b): return hashlib.sha256(b).hexdigest()[:12]

order = {"to": "Zoë", "amount": 40.0, "lane": 1e21, "currency": "USD"}
plain = json.dumps(order).encode()
print(plain.decode(), sha(plain))
print(rfc8785.dumps(order).decode(), sha(rfc8785.dumps(order)))
