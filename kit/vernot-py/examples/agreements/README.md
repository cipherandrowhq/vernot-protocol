# Agreements from a Python agent

An agent in any framework that speaks MCP can work on an agreement with another company, through the
`vernot_agreement_*` tools of VERNOT's MCP server. Each file is a whole agent that writes a draft for a person to
check and send.

| Framework | File | Install |
|---|---|---|
| OpenAI Agents SDK | `openai_agents_agreement.py` | `pip install "openai-agents>=0.26"` |
| LangChain | `langchain_agreement.py` | `pip install langchain langchain-mcp-adapters` |

Both use a scripted model, so they run as shipped, with no account. CrewAI, Google ADK, LlamaIndex and the Claude Agent
SDK connect to MCP servers too: give them the same command, `npx -y @vernotprotocol/mcp`, and the same `env`.

Set the limit yourself, in `env`. An agent that can edit its own settings can change its limit, so keep them out of its
reach.

## A camera, a lock or an inspector as the witness

An agreement can ask that something other than the two companies signs what it saw of a step. In Python:

```python
from vernot import Vernot, load_or_create_identity
from vernot.agreement_witness import witness_step

lock = Vernot(load_or_create_identity(), [])
saw = witness_step(lock, worker_key_id, witness_this, "Lid opened, 3 kg added")
```

The agreement itself runs in TypeScript, with `agreements()` in `@vernotprotocol/sdk`: `witness_this` is on the step
once it has started, and `submit(id, step, { witness: [saw] })` hands it in. The MCP tools don't take a witness yet. A
statement shows what that key signed, not that the work was done well.
