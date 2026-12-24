# pip install "cryptography>=48"
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric import mldsa
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

CONTEXT = b"refunds-v1"                      # what this key is signing for; both sides must agree

key = mldsa.MLDSA44PrivateKey.generate()
seed = key.private_bytes_raw()               # 32 bytes: this is the secret, store it like a password
public = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)

message = b'{"action":"refund","amount":"48.20","order":"7731"}'
signature = key.sign(message, CONTEXT)
print(len(seed), len(public), len(signature))

# On the other machine: only the public key, the message and the signature.
checker = mldsa.MLDSA44PublicKey.from_public_bytes(public)

def check(sig, msg, ctx):
    try:
        checker.verify(sig, msg, ctx)
        return "ok"
    except InvalidSignature:
        return "refused"

print(check(signature, message, CONTEXT))
print(check(signature, message.replace(b"48.20", b"4820"), CONTEXT))
print(check(signature, message, b"invoices-v1"))
