# VERNOT for Python

Sign every message your agents send, verify every message they receive. Post-quantum by
default (ML-DSA-44, FIPS 204), hybrid on request (ML-DSA-44 + Ed25519, RFC 10073). Same wire
as the TypeScript SDK: a Python agent and a TypeScript agent verify each other.

## 1. Install (1 minute)

```sh
pip install vernot            # core: needs cryptography >= 50
pip install "vernot[mcp]"     # plus the MCP wrapper
pip install "vernot[a2a]"     # plus the A2A wrapper
```

Python 3.10 and later. From a checkout of the repo: `pip install ./kit/vernot-py`.

## 2. Make a key (1 minute, once)

```python
from vernot import load_or_create_identity, public_record

me = load_or_create_identity()       # ML-DSA-44, made on the first run, the same key after that
# me = load_or_create_identity(hybrid=True)  # ML-DSA-44 + Ed25519: safe if either breaks
print(me.key_id)                     # share this and public_record(me), never the key file
```

The first call makes the key and saves its seed in `~/.vernot/identity.json` (mode 0600; set
`VERNOT_HOME` or pass a path to move it). Every later call loads the same key, so you do this
once per agent. The TypeScript SDK reads and writes the same file. For production, keep the
secret in your secret store instead: `create_identity()` makes a key in memory and
`me.secret_key` is the 32-byte seed to store. Give peers `public_record(me)`.

Signing and verifying need no account and no API key.

## 3. Sign and verify a message (10 lines)

```python
import json
from vernot import Vernot, create_identity, new_message, public_record

me, them = create_identity(), create_identity()     # in real use, the other agent makes its own key
peers = [public_record(me, "my-agent", "my-company"), public_record(them, "their-agent", "their-company")]

msg = new_message("tool_call", json.dumps({"sku": "1182", "qty": 40}), metadata={"tool": "place_order"})
envelope = Vernot(me, peers).sign(msg, them.key_id)  # a JSON-safe dict: send it any way you like

receiver = Vernot(them, peers)                       # make it once: it remembers what it has seen
result = receiver.verify(envelope)
print(result.verified, result.reject_reason)         # True None
print(receiver.verify(envelope).reject_reason)       # replay
```

`new_message(type, content)` fills in the id, the timestamp (`YYYY-MM-DDTHH:MM:SS.sssZ`, which
`datetime.isoformat()` does not produce) and the empty signature. `type` is one of
`vernot.MESSAGE_TYPES`; `content` is text, so send structured data as `json.dumps(...)`. Act only
on a result where `verified` is true, and look up the sender's key from a source you trust, never
from the message.

## 4. Wrap your MCP client or server (1 line each)

```python
from vernot import Vernot
from vernot.mcp import with_vernot

# Client: calls go to this server and its replies must be signed by it.
async with stdio_client(params) as (read, write):
    async with with_vernot(read, write, Vernot(me, [server_record]), to=server_record.key_id) as (read, write):
        async with ClientSession(read, write) as session: ...

# Server: tool code does not change. Unsigned or altered calls never reach it.
async with stdio_server() as (read, write):
    async with with_vernot(read, write, Vernot(server_key, [client_record])) as (read, write):
        await server.run(read, write, server.create_initialization_options())
```

## 5. Or wrap your A2A agent (1 line each)

```python
import httpx
from vernot.a2a import VernotA2AMiddleware, VernotA2ATransport

# Client (a2a-sdk or any httpx client):
http = httpx.AsyncClient(transport=VernotA2ATransport(Vernot(me, [agent_record]), to=agent_record.key_id))
client = ClientFactory(ClientConfig(httpx_client=http)).create(card)

# Server (any ASGI app, such as the a2a-sdk Starlette app):
app = VernotA2AMiddleware(app, Vernot(agent_key, [client_record]))
```

Streaming replies are signed event by event, and the last signed event carries an end mark.
A dropped, repeated, reordered or edited event ends the stream with JSON-RPC error `-32050`,
and so does a stream cut short (`vernot: truncated`).

## 6. Or record what a LangChain or OpenAI Agents agent does (1 line)

Every tool call, tool result, handoff and final answer is signed by the agent's key and
chained to the one before it. Pass the handler or hooks and nothing else changes:

```python
from vernot.langchain import VernotCallbackHandler      # pip install "vernot[langchain]"
from vernot.openai_agents import VernotRunHooks          # pip install "vernot[openai-agents]"

v = Vernot(me, [])                   # me: the key from step 2
agent.invoke({"messages": [...]}, config={"callbacks": [VernotCallbackHandler(v, path="trail.jsonl")]})
result = await Runner.run(agent, "Quote Chicago to Dallas", hooks=VernotRunHooks(v, path="trail.jsonl"))
```

Each line of `trail.jsonl` holds one signed record. Check a whole trail later, by anyone with
your public record:

```python
from vernot import load_trail, verify_trail

report = verify_trail(load_trail("trail.jsonl"), [public_record(me)])
report.ok, report.problems, report.unanswered_calls
```

A changed, missing, reordered or copied-in record fails the check, and so does a trail whose
key has since been revoked. Address the records to an auditor with `to=auditor_key_id`.

The trail needs no service. Optional hosted receipts for it are described in
[STAMPING.md](STAMPING.md).

What this proves: these records were signed by this key, in this order, and none were changed,
reordered or removed from before the last record. Records cut off the end are not detected by
the chain alone: the shortened trail still checks as `ok`, and only a call left in
`report.unanswered_calls` hints at it. To catch that, keep the hash of the last record somewhere
else (a stamp, see [STAMPING.md](STAMPING.md), or a copy held by the auditor). It does not prove
the tool did what its result says, and an agent holding its own key could have chosen not to
record something.

## 7. Check it works (1 minute)

Change one argument in transit and the call is refused with JSON-RPC error `-32050`,
`vernot: binding_mismatch`. Send the same call twice and the second gets `vernot: replay`.

## Formats

| Option | Wire | When |
| --- | --- | --- |
| default | Signed binary: NQ2, or NQ4 with a hybrid key, in the JSON envelope | Everything |
| `format="json"` | Readable signed JSON (SJ1) | Debugging, logs people read, JSON-only tooling |

Encrypted messages (BQE): `v.encrypt(msg, recipient_xwing_public_key)` signs and encrypts to one
recipient, with suite `0x05` for a hybrid identity and `0x03` otherwise (check the recipient's
X-Wing record lists that suite). To receive, pass your X-Wing seeds as `Vernot(..., xwing_seeds=[seed])`.

## Receipts (optional)

Everything above works with no account. If you also want an independent, timestamped receipt
for a message, see [STAMPING.md](STAMPING.md) (`kit/vernot-py/STAMPING.md` in the repo), which covers the stamp queue and checking a
receipt offline.

## Check the caller's SPIFFE ID

```python
from vernot import check_spiffe_caller

r = rx.verify(envelope)
c = check_spiffe_caller(r, peer_spiffe_id, {"spiffe://acme.com/planner": [planner_key_id]})
if not c.ok: refuse(c.reason)       # signer_not_caller, no_binding, untrusted_domain, ...
```

Take the SPIFFE ID from the mTLS peer certificate, never from the message.

## Verified owners

```python
from vernot import OwnerDomainChecker

owners = OwnerDomainChecker()
o = owners.check("acme.com", r.key_id, r.agent_id)   # reads https://acme.com/.well-known/vernot-keys.json
if o.owner_verified: ...
```

A domain publishes `owner_document("acme.com", [{"key_id": ..., "agent_id": "planner"}])` at that path.
Fetching fails closed and failures are not cached.

## Tests

```sh
pip install -e ".[dev]"
pytest
```

`tests/test_vectors.py` runs the spec's test vectors and the RFC 10073 vectors.
`tests/test_interop.py` and `tests/test_trail_interop.py` check Python and TypeScript against each other; it needs the
TypeScript checkout (`npm ci` at the repo root) and is skipped without it.
