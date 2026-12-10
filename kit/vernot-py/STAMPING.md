# Stamps and receipts (optional)

Signing, verifying and signed trails need no account and no service. A stamp adds a receipt
from a receipt log: proof that the message existed, and was checked, at a time. It uses the
hosted VERNOT Cloud service, which needs an API key.

VERNOT Cloud opens in Q1 2027. Until then you can ask for a free sandbox key: join the early
access list at https://cipherandrow.com/early-access.html?want=sandbox and tick the sandbox box. Once
approved, we email you a sign-in link and you create the key yourself in the dashboard. A
sandbox key allows 1,000 stamps a month (10 a minute, hard stop) for 60 days; after that,
stamping stops and signing and verifying keep working. The 2,500 free stamps a month on the
pricing page is the planned free tier once Cloud opens, not the sandbox.

## Stamp trail records

Add `stamper=Stamper(api_url, api_key)` to `VernotCallbackHandler` or `VernotRunHooks` to stamp
every trail record. Stamps are blind by default: only a digest of each record and its signature
leave your process, and the trail gives the Stamper the agent's public key. By default stamping runs beside the agent and never holds it up; call
`handler.trail.flush()` (or `hooks.trail.flush()`) before reading the file to wait for the last
stamps. With `stamp="required"` the call is stamped before the tool runs, and a failed stamp
stops the run (`stamp_failed`).

## Keep stamps out of the agent loop

`Stamper(..., mode="background")` makes `stamp()` only queue the stamp and return `pending`; a worker
thread sends it, with retries. `flush()` sends what is due, `close()` sends the rest at shutdown and
returns how many are still pending. Stamps that can never get a receipt (refused, cap reached, queue
full) are counted in `stats()["dropped"]` and passed to `on_error`.

`SessionStamper(v, stamper=...)` stamps only a session's start and its signed end. `add()` hash chains
each message locally; the closing message names the count and the chain head, so two stamps cover
the session. `verify_session(proof, messages, peers, receipt_resolver=..., receipt_logs=...)` fails if a
message was changed, removed, added or reordered. For trails, `stamp="ends"` stamps only the first
record and the closing record (`seal()`), and `verify_trail(..., require_stamped_ends=True)` checks both.

## Stamp, with a queue for outages

```python
from vernot import Stamper, JsonFileStampStore

stamper = Stamper("https://api.vernot.dev", api_key, signer_public_key=me.public_key,
                  store=JsonFileStampStore("stamps.json"),
                  on_receipt=lambda wire_id, receipt: save(wire_id, receipt))
stamper.start()                     # retries queued stamps every 15 s
r = stamper.stamp(wire_bytes)       # r.status: stamped, pending, rejected or cap_reached
```

The message is valid the moment it is signed; only the receipt is late. Refusals are never retried.

Blind by default (spec 10.4.1): the Stamper sends the signer's key id, a 64 byte digest of the
signed message and the signature, never the message. VERNOT Cloud accounts take only these
unless an owner allows full stamps. `blind=False` sends the full wire, for an account that does.

### Check a receipt offline

```python
from vernot.receipts import TrustedLog, verify_receipt

v = verify_receipt(receipt, wire_bytes, resolver=attester_keys, logs=[TrustedLog(log_public_key, log_origin)],
                   signer_resolver=signer_keys)
if v.ok: print(v.trusted_time, v.results)   # historical: proves it existed and was checked, nothing more
```

No call to the service that issued it: the attester's key record, the log's public key and the
wire are enough. Python does not check outside anchors (TSA, Rekor) yet.

