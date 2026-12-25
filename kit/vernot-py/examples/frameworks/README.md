# Framework examples

Each file is a whole agent in one file. It signs every tool call and result with the agent's own key
(post-quantum ML-DSA-44), writes a signed trail, then checks the trail. Signing needs no account and no API key.

| Framework | File | Install |
|---|---|---|
| LangChain / LangGraph | `langchain_agent.py` | `pip install "vernot[langchain]" langgraph` |
| OpenAI Agents SDK | `openai_agents_agent.py` | `pip install "vernot[openai-agents]"` |
| CrewAI | `crewai_agent.py` | `pip install "vernot[crewai]"` |
| LlamaIndex | `llamaindex_agent.py` | `pip install "vernot[llamaindex]"` |

```sh
python langchain_agent.py
python openai_agents_agent.py
python crewai_agent.py
python llamaindex_agent.py
```

All use a scripted model so they run offline as shipped. Each marks where to put your own model.

## Turn on Vernot Cloud receipts

Set one variable and each record is also stamped by a receipt log. Only a digest of the record and its
signature leave your process.

```sh
export VERNOT_API_KEY=...        # from the Vernot Cloud dashboard
python langchain_agent.py
```

With no key the examples say so and carry on, signed but not stamped. Stamps are blind and run in the
background. Only a tool call waits for its receipt, 2 seconds at most, so Stop in the dashboard works. For "no tool runs unless its call was stamped", pass
`stamp="required"` (see `STAMPING.md`).

Honest limits: the Cloud path is the same `Stamper` the tests cover against a fake service. These
files have not been run against the live service in this repo's CI.
