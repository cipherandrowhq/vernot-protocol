# langchain-vernot

VERNOT for LangChain. It signs every tool call and every tool result your agent makes, chains them, and can stamp each one into a VERNOT Cloud receipt log. The result is a tamper-evident record: if anyone edits, drops or reorders a record, `verify_trail` says so (seal the trail to cover its end too). Signatures are post-quantum (ML-DSA-44, with Ed25519 in hybrid mode).

VERNOT is open. VERNOT Cloud is the hosted receipt log; the package works fully offline without it.

## Try it

```sh
pip install langchain-vernot
```

Runs as is, with no account, model key or network: a scripted model asks for one tool, and the call, its result and the answer are signed and checked.

```python
import os, tempfile
from langchain.agents import create_agent
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage
from langchain_core.tools import tool
from langchain_vernot import VernotMiddleware, load_trail, verify_trail
from vernot import Vernot, create_identity, public_record

class ScriptedModel(GenericFakeChatModel):  # put your own chat model here
    def bind_tools(self, tools, **kw):
        return self

@tool
def quote(lane: str) -> str:
    """Price a freight lane."""
    return f"{lane}: $2150"

model = ScriptedModel(messages=iter([
    AIMessage(content="", tool_calls=[{"name": "quote", "args": {"lane": "CHI-DAL"}, "id": "c1"}]),
    AIMessage(content="CHI-DAL is $2150"),
]))
me = create_identity()
path = os.path.join(tempfile.mkdtemp(), "trail.jsonl")
mw = VernotMiddleware(Vernot(me, []), path=path)
create_agent(model, [quote], middleware=[mw]).invoke({"messages": [("user", "price CHI-DAL")]})
mw.seal()

report = verify_trail(load_trail(path), [public_record(me)], require_sealed=True)
print(f"trail ok: {str(report.ok).lower()} ({report.records} records)")
```

## Middleware (LangChain v1 agents)

```python
from langchain.agents import create_agent
from langchain_vernot import VernotMiddleware
from vernot import Vernot, create_identity

me = create_identity()
mw = VernotMiddleware(Vernot(me, []), path="run-1.jsonl")  # a new file for each run
agent = create_agent(model, tools, middleware=[mw])
agent.invoke({"messages": [("user", "price CHI-DAL")]})
mw.seal()  # when the agent is finished for good
```

Each call is signed before the tool runs and each result after it. The final answer is signed when the agent ends. `seal()` signs a closing record that counts the ones before it; after it, nothing more can be added. For an agent that keeps running, call `mw.flush()` instead and seal at shutdown.

One file holds one trail. After a restart, use a new file, or continue the old one with `VernotMiddleware(trail=Trail.resume(Vernot(me, [public_record(me)]), path))`. That needs the same key as before, so keep it: `load_or_create_identity()` stores one on disk. With `trail=`, set `stamper=` and `stamp=` on `Trail.resume`.

## Check the trail later

```python
from langchain_vernot import load_trail, verify_trail
from vernot import public_record

report = verify_trail(load_trail("run-1.jsonl"), [public_record(me)], require_sealed=True)
assert report.ok, report.problems
```

Without `require_sealed=True`, records cut from the end go unnoticed.

## Stamp into VERNOT Cloud, and fail closed

```python
import os
from vernot import Stamper, register_agent_key

url, key = "https://api.vernot.dev", os.environ["VERNOT_API_KEY"]
# Agent names are shared by every account, so make yours unique: here, part of the key id.
register_agent_key(url, key, me, f"my-agent-{me.key_id[:8]}")  # once per agent key
mw = VernotMiddleware(Vernot(me, []), stamper=Stamper(url, key), stamp="required")
```

With `stamp="required"`, a call that cannot be stamped does not run: the model gets an error `ToolMessage` instead, and the refused call stays in the trail with no result. Once a tool has run, its answer always reaches the agent; if the stamp on the result is refused, the record says so. `required` without a `Stamper` is an error, not a silent pass. The default `stamp="best_effort"` stamps in the background and never slows the agent. Stamps are blind: Cloud sees a hash, not your arguments. `redactable=True` signs salted digests so a trail can be shared without its content.

## Callback handler (any runnable or graph)

```python
from langchain_vernot import VernotCallbackHandler
h = VernotCallbackHandler(Vernot(me, []), path="graph-1.jsonl")
graph.invoke(inputs, config={"callbacks": [h]})
h.seal()
```

The handler also records the LangChain run id, the LangGraph thread, node and step, and the OpenTelemetry trace and span ids when present.

## Tools you do not control

`sign_tools(tools, handler)` returns copies of your tools that always report to a `VernotCallbackHandler`, so no callbacks are needed at invoke time. `vernot_handler(agent_id, ...)` builds a ready handler (local key, optional VERNOT Cloud stamping from `$VERNOT_API_KEY`).

## What this does and does not do

It proves which key signed which call and result, in what order, and that nothing was changed afterwards. It does not prove the tool's answer was true, and it does not stop an agent from making a bad call (only the stamp gate can stop a call, and only when stamping fails). A tool that pauses for a person (`interrupt()`) is signed twice: once as paused, once when it runs again.

Values that signed JSON cannot hold (an integer beyond 2^53-1, `NaN`, a broken character) are signed as text; the tool still gets the real value. If VERNOT Cloud is down in `best_effort` mode, the agent carries on and those records say `pending`. The next `flush()` or `seal()` sends them again, so they reach the log, but the late receipt is not written back into the trail file.

Tested with a scripted model and a stand-in stamp service, and once with a live model and the VERNOT Cloud sandbox.

The TypeScript equivalent for LangChain.js is `vernotCallbacks` in `@vernotprotocol/sdk`.

Apache-2.0. Docs: https://vernot.dev/langchain.html
