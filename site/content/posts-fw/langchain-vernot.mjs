// Claims follow kit/langchain-vernot/langchain_vernot/middleware.py and kit/langchain-vernot/tests/.
import { d, pre, rows } from "./_shared.mjs";

const CODE = `from langchain.agents import create_agent
from langchain_vernot import VernotMiddleware
from vernot import Vernot, create_identity

me = create_identity()
mw = VernotMiddleware(Vernot(me, []), path="run-1.jsonl")
agent = create_agent(model, tools, middleware=[mw])
# ... run the agent, then close the record:
mw.seal()`;

const ROWS = [
  ["Before a tool runs", "The call (name and arguments) is signed with the agent's ML-DSA-44 key and chained to the record before it."],
  ["After a tool runs", "The result, or the error, is signed and paired with its call."],
  ["When the agent ends", "The final answer is signed. seal() then signs a closing record, so steps cut from the end are noticed."],
  ["With stamp=\"required\"", "A call that cannot be stamped does not run. The model gets an error tool message."],
];

export default {
  slug: "langchain-vernot-signed-tool-calls-middleware",
  title: "langchain-vernot: a signed record of every LangChain tool call",
  seoTitle: "langchain-vernot: LangChain agent middleware that signs tool calls with VERNOT",
  description: "langchain-vernot adds a middleware to a LangChain agent that signs every tool call and result with ML-DSA-44 into a hash-chained, tamper-evident trail, with optional stamps into VERNOT Cloud.",
  summary: "One middleware line gives a LangChain agent a tamper-evident record of each tool call and result that anyone with the agent's public key can check offline.",
  date: d,
  tldr: `<p><code>langchain-vernot</code> is a LangChain package with <code>VernotMiddleware</code>. Add it to <code>create_agent</code> and each tool call is signed before the tool runs and each result after it, with the agent's ML-DSA-44 key, chained to the record before. The result is a tamper-evident trail. A changed, missing or reordered step fails <code>verify_trail</code>. Stamping into VERNOT Cloud is optional, and with <code>stamp="required"</code> a call that cannot be stamped does not run.</p>
${rows(ROWS)}`,
  faq: [
    ["Do I need VERNOT Cloud?", "No. Signing and checking are local and need no account. VERNOT Cloud adds a timestamped receipt from a hosted log for each record you stamp."],
    ["Does it work with LangGraph?", "Yes. create_agent runs on LangGraph. For a graph you build yourself, use VernotCallbackHandler from the same package."],
    ["Does it prove a tool's answer was right?", "No. It proves which key signed each call and result, in what order, and that nothing was changed afterwards."],
    ["Is there a LangChain.js version?", "LangChain.js uses vernotCallbacks in @vernotprotocol/sdk."],
  ],
  body: `
<h2>The problem</h2>
<p>An agent calls tools: it quotes a price, sends a message, moves money. When someone asks later what it did, the answer is usually a log the same team can edit. A signed, chained record is different: each step is signed by the agent's key, so an edit shows.</p>

<h2>Use it</h2>
${pre(CODE)}
<p>Install with <code>pip install langchain-vernot</code>. Check the file later with <code>verify_trail(load_trail("run-1.jsonl"), [public_record(me)], require_sealed=True)</code>. The <a href="/langchain.html">guide</a> has the stamping setup.</p>

<h2>How we tested it</h2>
<p><code>langchain</code> 1.7.1, <code>langchain-core</code> 1.9.6, <code>langgraph</code> 1.3.5 and <code>vernot</code> 0.6.0, with a scripted chat model that asks for two tool calls, one of which throws. The tests check that the trail verifies, that deleting a record fails verification, that a refused stamp stops the tool before it runs, that a tool's answer is kept when only its result could not be stamped, that a working stamp service stamps every record, and that async agents are signed, that a cancelled tool is recorded as cancelled, that overlapping runs stay paired, and that records cut from a sealed trail are noticed. In those tests a fake stamp service stands in for VERNOT Cloud. Beyond the scripted model, we ran it once with a live model and the VERNOT Cloud sandbox, and that passed.</p>
`,
};
