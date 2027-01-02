# VERNOT for Python

Sign every message your agents send, verify every message they receive. Post-quantum by
default (ML-DSA-44, FIPS 204), hybrid on request (ML-DSA-44 + Ed25519, RFC 10073). Same wire
as the TypeScript SDK: a Python agent and a TypeScript agent verify each other.

Source, examples and issues are on [GitHub](https://github.com/cipherandrowhq/vernot-protocol). A star there helps other
developers find it.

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
result = receiver.verify(envelope, from_=me.key_id)  # the sender you expect
print(result.actionable, result.reject_reason)        # True None
print(receiver.verify(envelope, from_=me.key_id).reject_reason)  # replay
```

`new_message(type, content)` fills in the id, the timestamp (`YYYY-MM-DDTHH:MM:SS.sssZ`, which
`datetime.isoformat()` does not produce) and the empty signature. `type` is one of
`vernot.MESSAGE_TYPES`; `content` is text, so send structured data as `json.dumps(...)`. Act only
on a result where `actionable` is true (`verified`, plus the sender and recipient you expect), always
pass `from_`, and look up the sender's key from a source you trust, never from the message.

To give another process your public key, save it as JSON and read it back:

```python
import json
from vernot import KeyRecord

text = json.dumps(public_record(me, "my-agent", "my-company").to_json())   # send or save this
peer = KeyRecord.from_json(json.loads(text))                               # then Vernot(identity, [peer])
```

In TypeScript the helpers are `keyRecordToJson` and `keyRecordFromJson`. The Python `secret_key` is the
32 byte seed; the TypeScript `secretKey` is the full 2,560 byte key. Move keys between languages as the
seed (`create_identity(seed=...)`, `createIdentity({ seed })`).

The replay guard keeps what it has seen in memory, in one process. Run one verifier per agent, or one
process, and note that a restart forgets it: a message accepted before the restart can be accepted again
until it is older than the 5 minute window. The TypeScript guard has a shared store and a
`notBeforeMs` floor for this; the Python guard does not yet, so add the rule yourself. This refuses every
message for the first 30 seconds after a start, which also covers a sender whose clock runs up to 30 seconds ahead:

```python
import time
from vernot import ReplayGuard, Vernot

class StartGuard(ReplayGuard):
    def __init__(self, **options):
        super().__init__(**options)
        self.start_ms = int(time.time() * 1000) + 30_000
    def check(self, key_id, message_id, ts_ms, namespace="nq"):
        return "stale" if ts_ms < self.start_ms else super().check(key_id, message_id, ts_ms, namespace)

v = Vernot(me, peers, replay_guard=StartGuard())  # make it in each worker process, after a fork
```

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

To make every tool call carry a person's grant (spec 12.8) for `mcp:tool:<name>`, pass
`check_delegation=DelegationPolicy(trusted_roots=[person_key_id])` (from `vernot.delegation`) on the server.
The server then asks VERNOT Cloud whether the grant was cancelled; `grant_status="off"` turns that off.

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

The agent gets the verified sender in the `vernot-signer-key-id`, `vernot-signer-agent-id` and
`vernot-signer-owner` headers (a caller's own copies are removed). Task reads (`GetTask`,
`SubscribeToTask`) come back signed to the caller of the send that made the task, and the client
checks them. Pass `check_delegation=DelegationPolicy(...)` to require a person's grant for `a2a:<type>`.

Streaming replies are signed event by event, and the last signed event carries an end mark.
A dropped, repeated, reordered or edited event ends the stream with JSON-RPC error `-32050`,
and so does a stream cut short (`vernot: truncated`).

## 6. Or record what your agent framework does (1 line)

Every tool call, tool result, handoff and final answer is signed by the agent's key and
chained to the one before it. Pass the handler or hooks and nothing else changes:

```python
from vernot.langchain import VernotCallbackHandler      # pip install "vernot[langchain]"
from vernot.openai_agents import VernotRunHooks          # pip install "vernot[openai-agents]"

v = Vernot(me, [])                   # me: the key from step 2
agent.invoke({"messages": [...]}, config={"callbacks": [VernotCallbackHandler(v, path="trail.jsonl")]})
result = await Runner.run(agent, "Quote Chicago to Dallas", hooks=VernotRunHooks(v, path="trail.jsonl"))
```

The same trail works with the other common Python frameworks. All of them sign the call before
the tool runs, so with `stamp="required"` a call that could not be stamped never runs:

| Framework | One line | Install |
|---|---|---|
| Google ADK | `Runner(..., plugins=[VernotAdkPlugin(v, path="trail.jsonl")])` | `vernot[adk]` |
| CrewAI | `with VernotCrewHooks(v, path="trail.jsonl") as h: crew.kickoff(); h.output(out)` | `vernot[crewai]` |
| LlamaIndex | `FunctionAgent(tools=vernot_tools(tools, trail), llm=llm)` | `vernot[llamaindex]` |
| Haystack | `Agent(chat_generator=llm, tools=vernot_tools(tools, trail))` | `vernot[haystack]` |
| smolagents | `vernot_agent(CodeAgent(tools=tools, model=model), trail)` (local executor only; remote ones are refused) | `vernot[smolagents]` |
| DSPy | `dspy.ReAct(signature, tools=vernot_tools(tools, trail))` | `vernot[dspy]` |
| Upsonic | `Agent(model, tools=vernot_tools(tools, trail))` | `vernot[upsonic]` |
| Instructor | `client = vernot_instructor(instructor.from_provider(...), trail)` (signs each request and its validated answer) | `vernot[instructor]` |
| Langflow | the "VERNOT signed tools" component from `vernot.langflow`, between your tools and the Agent | `vernot[langflow]` |
| Letta | `VernotLetta(trail).record(client.agents.messages.create(...))`; `run_client_tools` for tools your process runs | `vernot[letta]` |
| Claude Agent SDK | `ClaudeAgentOptions(hooks=VernotClaudeHooks(v, path="trail.jsonl").hooks())` | `vernot[claude-agent-sdk]` |
| PydanticAI | `Agent(model, capabilities=[VernotCapability(v, path="trail.jsonl")])` | `vernot[pydantic-ai]` |
| LiveKit Agents (voice) | `Agent(tools=VernotLiveKit(v, path="call.jsonl").wrap_all(tools))`, or `@vk.tool` in place of `@function_tool`; add `stamp_scope="conversation"` and `vk.attach(session)` to stamp spoken turns | `vernot[livekit]` |
| Pipecat (voice) | `vp = VernotPipecat(v, path="call.jsonl")`, then `vp.register(llm, {"tool": handler})` in place of `llm.register_function`; `vp.close()` when the call ends. For the words: `stamp_scope="conversation"` and `observers=[vp.observer()]` on the PipelineTask | `vernot[pipecat]` |
| Grok (xAI API, no framework) | `grok = with_vernot_grok(OpenAI(base_url=XAI_BASE_URL, api_key=...), trail)`, then `run_grok_tool_calls(trail, res, {"tool": fn})` returns the messages to send back; `VernotGrokVoice(trail, handlers).handle(event)` for Grok Voice | `vernot[xai]` |
| Any trail, across processes | `Trail.resume(v, "trail.jsonl")` then `trail.result(trail.open_calls[0], out)` (TypeScript: `await Trail.resume(v, records)`, `openCalls()`) | built in |
| Codex, GitHub Copilot CLI, OpenCode, OpenClaw (local daemon) | `vernot hooks serve`, then `vernot hooks install codex` (or `copilot`, `opencode`, `openclaw`). `vernot hooks serve` only records; a `HookRecorder` with a `Stamper` also refuses calls after Stop in the dashboard | built in |
| Claude Code, Cursor (local daemon) | `vernot hooks serve`, then HTTP hooks in `.claude/settings.json` / command hooks on `afterShellExecution`, `afterFileEdit` and `stop` in `.cursor/hooks.json` (see `vernot/hooks.py`; it never answers a permission) | built in |
| LiteLLM (SDK or proxy) | `litellm.callbacks = [VernotLogger(v, path="llm-trail.jsonl")]` (signs each model call, any provider) | `vernot[litellm]` |
| AutoGen AgentChat | `async for m in vernot_stream(agent.run_stream(task=...), trail): ...` | `vernot[autogen]` |
| Twilio voice agents (ConversationRelay, Agent Connect) | `call = VernotLine(agent, approver).call(setup)`, then `call.tool("name", fn, approval=True)` (see `vernot/twilio.py`; code or passkey approval in `vernot/twilio_proof.py`; `stamp_scope="conversation"` also stamps spoken turns and the transcript, `"everything"` the recording, which needs the callback's `X-Twilio-Signature` checked: `recording_callback(line, ...)` or `callback_url=`/`signature=`, see `vernot/twilio_stamp.py` and `vernot/twilio_signature.py`) | built in |
| Any tool function | `@signed_tool(trail=trail)` on the function (your own loop, or a framework not listed here) | none |

`trail` is `Trail(v, path="trail.jsonl")`. Imports: `vernot.adk`, `vernot.crewai`,
`vernot.llamaindex`, `vernot.haystack`, `vernot.smolagents`, `vernot.dspy`, `vernot.upsonic`, `vernot.instructor`, `vernot.letta`, `vernot.langflow`, `vernot.autogen`, `vernot.claude_agent_sdk`, `vernot.pydantic_ai`, `vernot.livekit`, `vernot.pipecat`, `vernot.xai`, `vernot.litellm`, `vernot.tools`. CrewAI's hooks are global while
installed. AutoGen's stream is read after the fact, so for `stamp="required"` there wrap the
tool functions with `signed_tool` too. Letta runs its tools on the Letta server, so those are signed from its
reply and cannot be stopped here; its client tools can. In TypeScript the same comes for LangChain.js, the OpenAI
Agents SDK and the Vercel AI SDK (`vernotTools(tools, trail)`).

OpenAI's newest models (GPT-6 Luna, for one) refuse tools over Chat Completions unless reasoning is off. LangGraph, CrewAI, Strands and
the OpenAI Agents SDK work as they are. With these four, set it yourself: LlamaIndex `OpenAI(..., additional_kwargs={"reasoning_effort": "none"})`,
AutoGen `OpenAIChatCompletionClient(..., reasoning_effort="none")`, Semantic Kernel `OpenAIChatPromptExecutionSettings(extra_body={"reasoning_effort": "none"})`,
Pipecat `OpenAILLMService.Settings(..., extra={"reasoning_effort": "none"})`. Semantic Kernel also needs `pip install httpx`.

Each line of `trail.jsonl` holds one signed record. Check a whole trail later, by anyone with
your public record:

```python
from vernot import load_trail, verify_trail

report = verify_trail(load_trail("trail.jsonl"), [public_record(me)])
report.ok, report.problems, report.unanswered_calls
```

A changed, missing, reordered or copied-in record fails the check, and so does a trail whose
key has since been revoked. A trail with its last records cut off still passes the default check,
because nothing says more was coming. Close the trail with `trail.seal()` when the run ends and check with
`verify_trail(records, peers, require_sealed=True)`: a trail with no closing record then fails. Address the records to an auditor with `to=auditor_key_id`.

Without a framework, record a trail by hand:

```python
from vernot import Trail

trail = Trail(v, path="trail.jsonl")
trail.call("call-1", "place_order", {"sku": "1182", "qty": 40})   # key pairs the result with the call
trail.result("call-1", {"status": "ok"})
trail.output("Ordered 40 units.")
trail.seal()                                                        # the closing record
```

One file holds one trail. Run the script again and the new trail goes to `trail~2.jsonl`, with a warning; `trail.path` says which.

The trail needs no service. Optional hosted stamps: register the agent's key once, then stamp
(the API key needs the keys scope; an unregistered key gets `key_unknown`). Steps and every
refusal: https://cipherandrow.com/stamping.html

```python
from vernot import Stamper, register_agent_key
# Agent names are shared by every account, so make yours unique: here, part of the key id.
register_agent_key("https://api.vernot.dev", api_key, me, f"claims-agent-{me.key_id[:8]}")   # once per key
out = Stamper("https://api.vernot.dev", api_key, signer_public_key=me.public_key).stamp(envelope)
```

The stamp queue and receipt checks are described in
[STAMPING.md](https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-py/STAMPING.md).

To share a trail without its content, record it with `redactable=True` (on `Trail`,
`VernotCallbackHandler` or `VernotRunHooks`). Arguments and outputs are then signed as salted
SHA-256 digests, and the values sit beside each record. `redact_trail(records)` drops the values
and salts; the copy still passes `verify_trail`, and the salt stops anyone checking guesses
against a digest. Tool names, order and errors stay signed in the clear.

Salted values are hashed through JCS, so they must be I-JSON: integers stay within
+-(2^53 - 1), in both SDKs. Media and infrastructure callers should pass 64-bit byte counts,
frame offsets and IDs as decimal strings (`"9007199254740993"`); a larger integer is refused
(`not_ijson`). `check_value_digest(value, salt, signed)` returns `ok`, `bad_salt`,
`digest_mismatch` or `not_ijson`, and `verify_trail` reports the same codes.

What this proves: these records were signed by this key, in this order, and none were changed,
reordered or removed from before the last record. Records cut off the end are not detected by
the chain alone: the shortened trail still checks as `ok`, and only a call left in
`report.unanswered_calls` hints at it. To catch that, keep the hash of the last record somewhere
else (a stamp, see [STAMPING.md](https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-py/STAMPING.md), or a copy held by the auditor). It does not prove
the tool did what its result says, and an agent holding its own key could have chosen not to
record something.

### Let your agent ask you first

Choose in the [VERNOT Cloud](https://cipherandrow.com) dashboard what each tool may do: do it, ask you, or never. Set an
amount, a limit for a day or a limit for each customer. A new rule works at once, with no new version of your app. Name
your agent on [Get started](https://dash.vernot.dev/#setup) and save its key as `VERNOT_KEY`. No gateway is needed.

```python
from vernot import connect
vernot = connect()  # reads VERNOT_KEY, from the environment or .env

@vernot.tool(
    amount="amount", unit="dollars",
    says=lambda booking, amount: f"Refund {amount} dollars on booking {booking}",  # what you read before you say yes
    block_if_unsure=True,  # never runs while VERNOT Cloud can't be reached
)
def refund_guest(booking: str, amount: float) -> str:
    ...

@vernot.tool(reads=True)  # goes on when VERNOT Cloud can't be reached
def find_booking(booking: str) -> dict:
    ...
```

Put it directly above the function and below a framework's own decorator. A call that needs you waits, and you get an
email. After your yes it runs once; the same call asked again is not done twice. A tool that may not run returns a sentence
that starts with `NOT DONE`, for the model to read. Code that shows "Sent" or "Paid" after a tool has to look for it first.

In a web app, add the address VERNOT Cloud calls after your yes: `connect(wake="/api/vernot")` and, in FastAPI,
`@app.api_route("/api/vernot", methods=["GET", "POST"])` over `def vernot_wake(): return vernot.wake()`. A script finds the
yes by itself while it runs, or the next time it does. `vernot.check()` tells you whether it is connected, and does nothing
real. Don't name a file of your own `vernot.py`: it hides the package.

Without `VERNOT_KEY` only tools marked as reads run, and the program says so. Every option: [Ask me first](https://cipherandrow.com/ask-me-first.html).

### Stop your agent from the dashboard

Give the trail a `Stamper` and there is nothing else to add. Press Stop on the agent in the VERNOT Cloud dashboard and
its next tool call is refused before the tool runs. Press Start and it works again. The refusal is a
`ToolRefusedError` with `code == "agent_stopped"`, and it is in the signed record:
`agent_stopped: This agent was stopped in the VERNOT Cloud dashboard. The call did not run.`
A spending limit raises the same kind of error, so one `except` covers both.

**What waits.** Before each tool call the trail asks VERNOT Cloud one thing: was this agent stopped? The answer needs no
receipt, so it normally takes well under half a second. If there is none within 2 seconds the tool runs, and the next 30
seconds of calls don't wait. Turn it off with `Trail(v, stamper=stamper, stop_check=False)`.

**Block if unsure.** For risky tools, such as payments, that can be the wrong way round. Name them, and they run only once
VERNOT Cloud said that nobody stopped the agent: `Trail(v, stamper=stamper, block_if_unsure=["pay_invoice"])`, or `True` for every tool.
The agent's signing key has to be in the dashboard, under Agents. The call waits up to 6 seconds, then `StopUnknownError` is raised (`code == "stop_unknown"`) and the tool does not run. The
other tools go on as before.

In async code of your own, use `await trail.acall(...)`: a plain `trail.call(...)` inside a running event loop never waits,
so it can notice a stop one call later. So do LangChain's `invoke()` and a plain `def` tool on a Twilio call when your code
runs in an event loop: use `ainvoke()` and `async def` there. AutoGen's `vernot_stream`, LiteLLM's logger and the tools Letta runs on its own server
report what already happened and cannot stop a tool.

It runs inside your agent's program, so it stops an agent that follows its own code, not one that can edit it. The
[gateway](https://vernot.dev/gateway.html) stops an agent from outside.

### Set a spending limit

Free, on your machine, with no account. A call over the limit is refused before your tool runs.

```python
from vernot import SpendLimit

limit = SpendLimit(name="refund-agent",               # the running total is kept under this name
                   tools={"refund_order": "amount"},  # the tools that spend, and the argument that holds the amount
                   per_call=100, per_day=500, per_month=5000)

@limit.tool
def refund_order(order_id: str, amount: float) -> str:
    ...                                               # your code
```

Put your framework's own decorator above `@limit.tool`. Over the limit it raises `SpendLimitError` with
`code == "spend_limit"`, a `reason` such as `over_day`, and a sentence the model can read:
`spend_limit: refund_order for 120 is over the limit of 100 for one call. The call did not run.`

LangChain and some others end the run when a tool raises. To let the model read the refusal and go on, give the
framework a function that calls `refund_order`, catches `SpendLimitError` and returns `str(e)`.

To keep signed proof of each refusal, give the limit to the trail instead, `Trail(v, path="trail.jsonl", limit=limit)`,
and use any wrapper above that takes a trail. Use one of the two for a tool, or it is counted twice. AutoGen's
`vernot_stream`, `VernotLetta` and LiteLLM's logger read what already happened and cannot stop a tool, so use `@limit.tool` there.

- Days and months are UTC. Amounts have no currency, so keep to one.
- The total is kept in `~/.vernot/spend` (or `$VERNOT_HOME/spend`), so a restart does not reset it. In a container, put
  that folder on a volume. Agents on the same machine with the same `name` share one total, in Python and Node.
- An amount is counted before the tool runs and stays counted if the tool fails, because the money may have gone out.
- A missing, negative or unreadable amount is refused. So is every call when the saved total is damaged.
- Only the tools you list are limited, by the name the framework gives them. `limit.status()` returns what is spent and
  what is left.
- A tool that pauses halfway for a person and starts again (LangGraph's `interrupt()`) is counted each time it starts.
- If a tool asks a person, ask before spending: frameworks start the tool again after the answer, so the amount goes back
  when it pauses and counts when it runs.
- On Windows, give each Python process its own `name`: two that write at the same moment can lose a line.

The limit runs inside your agent's process. It stops a model that asks for too much, not an agent that can edit its
own code or files. For limits outside the agent's process, shared by many machines, or with approvals, use the
gateway in [VERNOT Cloud](https://cipherandrow.com).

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
for a message, see [STAMPING.md](https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-py/STAMPING.md), which covers the stamp queue and checking a
receipt offline.

To check saved receipts with no network, one at a time or a whole folder, use the `vernot`
command this package installs (or `python -m vernot`). Same options, output and exit codes as
the TypeScript command:

```sh
vernot verify receipt 1234.json --wire 1234.wire --trust trust.json [--anchors anchors.json] [--require-anchor] [--json]
vernot verify dir receipts/ --wires wires/ --trust trust.json [--warn-missing-wires]
```

Each receipt reads `ok`, `ok, wire missing` (valid, but you cannot show what was signed),
`wire mismatch`, or a failure code. With `--anchors`, a receipt is also dated by two or more
RFC 3161 time-stamps under pinned TSA keys (and a Rekor entry when trust.json pins the anchor
key). What to save and the trust.json format: `docs/vernot/VERIFY-WITHOUT-CLOUD.md`.

### Check a proof package

```sh
vernot verify-pack package.zip [--trust my-trust.json] [--json]
```

A proof package is one zip (or folder) with receipts, signed messages, files, keys and a cover page, made
by `vernot pack`, an agent or the dashboard. This checks it offline and rebuilds the cover pages, so a page that
says something the receipts do not is refused. Pass `--trust` with keys you saved yourself from
https://api.vernot.dev/api/vernot/trust-keys: without it the keys inside the package are used, and the answer
says so. In code: `verify_proof_package(read_proof_package("package.zip"), trust=...)`.

### Check an audit pack or a folder of scheduled exports

```sh
vernot verify-pack ./exports --trust my-trust.json
```

The same command takes an audit pack from the VERNOT Cloud dashboard, or the folder that scheduled exports arrive in.
It checks every receipt, that no listed file is missing or changed, and names days no export covers. In code:
`verify_export_folder("exports", trust=...)`, `verify_audit_exports(names, read)` when the files are not on disk, and
`verify_audit_pack(read_proof_package("pack.zip"))` for one pack. Every failure code:
[docs/vernot/TOOL-ERROR-CODES.md](https://github.com/cipherandrowhq/vernot-protocol/blob/main/docs/vernot/TOOL-ERROR-CODES.md).

### Check when a file existed

```sh
vernot verify-anchor report.pdf [--anchor report.pdf.anchor.json] [--min-tsa 2] [--json]
```

`vernot anchor` (TypeScript command) sends only a file's SHA-256 to public time-stamp authorities and to
OpenTimestamps, and writes `report.pdf.anchor.json`. This checks the file against that record offline. It shows that
this exact file existed by then, not who made it or that it is true. In code: `check_file_anchor(record, "report.pdf")`.

### Stamp files as one record, and check them later

```sh
vernot stamp call.wav call.txt [--kind recording] [--subject "call CA1"] [--out call.vernot-record.json] [--no-stamp]
vernot verify record call.vernot-record.json --files ./ --trust trust.json [--get-signer] [--require-stamped] [--allow-missing] [--json]
vernot snapshot pull --trust trust.json --signer <key_id> --out snapshot.json
```

`vernot stamp` hashes each file as a stream, signs one message listing every file's name, kind,
size and SHA-256, and stamps it blind with `VERNOT_API_KEY` (Vernot Cloud sees a key id, a digest
and a signature, never a file or its name). It signs as the agent you set up on
this computer (`--agent <name>` picks one, `live/<name>` or `test/<name>` when both sides have it), or with `--identity`.
A `~/.vernot/identity.json` you already use goes on signing, and with no agent set up it is made on first use.
`--no-stamp` only signs. It never overwrites `--out`.
`vernot verify record` re-hashes the files in `--files`, opening only plain names the bundle lists.
Get `trust.json` once with `curl -o trust.json https://api.vernot.dev/api/vernot/trust-keys`. `--get-signer` reads the
signer's public key record from VERNOT Cloud, checked against the registry key in `trust.json`; only the key id is sent.
Without it the check is offline, and `trust.json` has to list the key under `signers`.
`vernot snapshot pull` saves the revocation feed and signed key records for air gapped checks with
`vernot verify ... --snapshot snapshot.json --max-age 24h`; it writes nothing that fails the 1 hour
freshness rule. Exit codes: 0 ok, 1 a check or the stamp failed, 2 bad usage.

## Check the caller's SPIFFE ID

```python
from vernot import check_spiffe_caller

r = rx.verify(envelope, from_=planner_key_id)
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
`tests/test_interop.py`, `tests/test_trail_interop.py`, `tests/test_wire_interop.py` (live MCP and A2A sessions,
each language on one side), `tests/test_mcp_interop.py` and `tests/test_a2a_interop.py` (delegation, task reads,
signer headers), `tests/test_commerce_interop.py` (AP2, UCP, ACP evidence) and `tests/test_x402_wag.py` check Python and TypeScript against each other; they need the
TypeScript checkout (`npm ci` at the repo root) and are skipped without it. The framework tests
(`test_adk.py`, `test_crewai.py`, `test_llamaindex.py`, `test_haystack.py`, `test_smolagents.py`, `test_dspy.py`,
`test_upsonic.py`, `test_instructor.py`, `test_letta.py`, `test_langflow.py`, `test_autogen.py`) run the real framework with a scripted
model and are skipped when it is not installed. CrewAI pins `mcp<2`, so install it in its own environment:
`pip install -e ".[crewai]" pytest pytest-asyncio && pytest tests/test_crewai.py`.
