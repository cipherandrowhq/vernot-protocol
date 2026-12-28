# Stamps and receipts (optional)

Signing, verifying and signed trails need no account and no service. A stamp adds a receipt
from a receipt log: proof that the message existed, and was checked, at a time. It uses the
hosted VERNOT Cloud service, which needs an API key.

VERNOT Cloud is open, with a free plan. Create a free account at https://dash.vernot.dev/account/ and
make an API key in the dashboard. The free plan includes 10,000 receipts a month. If you only want to
test, ask for a sandbox key at https://cipherandrow.com/early-access.html?want=sandbox: it allows
10,000 receipts a month (60 a minute, hard stop) for 60 days, then stamping stops. Signing and
verifying keep working without any account.

## Stamp trail records

Add `stamper=Stamper(api_url, api_key)` to `VernotCallbackHandler` or `VernotRunHooks` to stamp
every trail record. Stamps are blind by default: only a digest of each record and its signature
leave your process, and the trail gives the Stamper the agent's public key. By default stamping runs beside the agent. A tool call
only asks whether the agent was stopped in the dashboard, 2 seconds at most (`stop_check=False` turns that off).
`block_if_unsure=["pay_invoice"]` holds the tools it names back until VERNOT Cloud said it was not. Call
`handler.trail.flush()` (or `hooks.trail.flush()`) before reading the file to wait for the last
stamps. With `stamp="required"` the call is stamped before the tool runs, and a failed stamp
stops the run (`stamp_failed`); a trail that asks for it without a Stamper is refused when it is made.

## Keep stamps out of the agent loop

`Stamper(..., mode="background")` makes `stamp()` only queue the stamp and return `pending`; a worker
thread sends it, with retries. `flush()` sends what is due, `close()` sends the rest at shutdown and
returns how many are still pending. A program that ends on its own waits until each queued stamp has been tried
once, or one is turned away (no answer, a server error, a rate limit, a key that stopped working). It does not wait to
try again, so call `close()` when receipts matter. Stamps that can never get a receipt (refused, cap reached, queue
full) are counted in `stats()["dropped"]` and passed to `on_error`. `submit()` queues the same way and
returns a `Future` with the stamp's outcome after its first try. Trails and session stamps use it, so their
records carry the receipt; a record says `pending` only when the service could not be reached in time.

`SessionStamper(v, stamper=...)` stamps only a session's start and its signed end. `add()` hash chains
each message locally; the closing message names the count and the chain head, so two receipts cover
the session. `verify_session(proof, messages, peers, receipt_resolver=..., receipt_logs=...)` fails if a
message was changed, removed, added or reordered. For trails, `stamp="ends"` stamps only the first
record and the closing record (`seal()`), and `verify_trail(..., require_stamped_ends=True)` checks both.

## Stamp, with a queue for outages

```python
from vernot import Stamper, JsonFileStampStore

stamper = Stamper("https://api.vernot.dev", api_key, signer_public_key=me.public_key,
                  store=JsonFileStampStore("stamps.json"),
                  on_receipt=lambda wire_id, receipt: save(wire_id, receipt))
stamper.start()                     # sends what an earlier run left in stamps.json
r = stamper.stamp(wire_bytes)       # r.status: stamped, pending, rejected or cap_reached
# With your order number, to search for it in the dashboard (kept beside the receipt, never in it):
# r = stamper.stamp(wire_bytes, reference="ORD-1042")
```

The message is valid the moment it is signed; only the receipt is late. A pending stamp is
retried on its own while the process runs; call `close()` before it exits. Refusals are never retried.
If `on_receipt` raises, the stamp stays queued and its receipt is delivered again, not billed twice.

Blind by default (spec 10.4.1): the Stamper sends the signer's key id, a 64 byte digest of the
signed message and the signature, never the message. VERNOT Cloud accounts take only these
unless an owner allows full stamps. `blind=False` sends the full wire, for an account that does.

**Keep the wire.** A blind receipt proves nothing without the wire it was made for. Keep the
wire (and, for redactable trails, the values and salts) as long as you keep the receipt.
Trails already keep them together in each record; if you stamp wires yourself, store
`wire_bytes` beside the receipt you get in `on_receipt`.

**Use a random message id.** A blind stamp's digest is guessable when the message is, so a
blind-stamped message needs a message id with at least 96 bits from a CSPRNG (the SDK's
default ids carry 128). The Stamper refuses a compact (48-bit, 7-byte) id with
`blind_low_entropy_id`; counter or derived ids must not be stamped blind either.

### Check a receipt offline

```python
from vernot.receipts import TrustedLog, verify_receipt

v = verify_receipt(receipt, wire_bytes, resolver=attester_keys, logs=[TrustedLog(log_public_key, log_origin)],
                   signer_resolver=signer_keys)
if v.ok: print(v.trusted_time, v.results)   # historical: proves it existed and was checked, nothing more
```

No call to the service that issued it: the attester's key record, the log's public key and the
wire are enough. The receipt's time is when VERNOT Cloud first saw the message, not when the
work ran: the time inside the message is the signer's own claim.

From saved files, with outside anchors (two or more RFC 3161 time-stamps under pinned TSA keys,
the OpenTimestamps file shape, and a Rekor entry when you pin the anchor key):

```python
import json
from vernot.offline_verify import load_anchors, load_trust, verify_one

trust = load_trust(json.load(open("trust.json")))        # GET /api/vernot/trust-keys + your signers
anchors = load_anchors(json.load(open("anchors.json")))  # GET /api/vernot/anchors
r = verify_one(receipt, wire_bytes, trust, anchors=anchors, require_anchor=True)
print(r["status"], r.get("anchor"))                      # "ok", "ok, wire missing", "wire mismatch" or a code
```

Or from the shell: `vernot verify receipt 1234.json --wire 1234.wire --trust trust.json --anchors anchors.json`,
and `vernot verify dir receipts/ --wires wires/ --trust trust.json` for a whole folder. Bitcoin
confirmation of the OpenTimestamps file is not checked offline: the command prints the
`ots verify` line to run with the OpenTimestamps client.


## Stamp any record: a call, a transcript, a text, a file

```python
from vernot import stamp_record, verify_record, hash_file
res = stamp_record(v, [{"name": "CA1.txt", "kind": "transcript", "bytes": text},
                       {"name": "CA1.wav", "kind": "recording", **hash_file("CA1.wav")}],
                   scope="everything", subject="call CA1", stamper=stamper)
report = verify_record(res.bundle, {"CA1.txt": text, "CA1.wav": hash_file("CA1.wav")}, [public_record(me)],
                       receipt_resolver=attesters, receipt_logs=logs, require_stamped=True)
```

One signed bundle per record, one blind stamp. The default scope `"tools"` skips files; choose `"conversation"`
or `"everything"`. Same bundle JSON as TypeScript `stampRecord`. Proves the files are unchanged since the stamp,
not that a transcript matches the audio.
