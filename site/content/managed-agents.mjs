// Guide: VERNOT with Claude Managed Agents, and its post. The recorder and the permission checks need package 0.7.9.
// What is claimed as tested follows managed-agents.ts and managed_agents_python_live.py in kit/live-tests, run on 28 December 2026 against real sessions.
// Anthropic facts read on 28 December 2026 at platform.claude.com/docs/en/managed-agents. Say only what the code does.
import { SITE, esc } from "./site.mjs";
import { STOP_WAIT } from "./ask-first.mjs";

const pre = s => `<pre><code>${esc(s)}</code></pre>`;
const DOCS = "https://platform.claude.com/docs/en/managed-agents";

export const SETUP_TS = `import Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import {
  loadOrCreateIdentity, publicRecord, registerAgentKey, spendLimit,
  Stamper, Trail, vernotClaudeTools,
} from "@vernotprotocol/sdk";

const me = await loadOrCreateIdentity(); // the key stays on this machine
const apiUrl = "https://api.vernot.dev", apiKey = process.env.VERNOT_API_KEY!;
// Once per key: VERNOT Cloud gives receipts only to keys it knows.
// Agent names are shared by every account, so make yours unique.
const reg = await registerAgentKey(
  { apiUrl, apiKey, identity: me, agentId: \`payer-\${me.keyId.slice(0, 8)}\` },
);
if (reg.status === "failed") throw new Error(reg.next ?? reg.error);

const v = { identity: me, peers: [publicRecord(me)] };
const trail = new Trail(v, {
  stamper: new Stamper({
    apiUrl, apiKey,
    signerPublicKey: me.publicKey, // blind stamps, the default
  }),
  stamp: "required", // no receipt, no tool call
  limit: spendLimit({ tools: { pay_invoice: "amount" }, perCall: 100 }),
});

const payInvoice = betaTool({
  name: "pay_invoice",
  description: "Pays an invoice.",
  inputSchema: {
    type: "object",
    properties: {
      invoice: { type: "string" }, amount: { type: "number" },
    },
    required: ["invoice", "amount"],
  },
  run: async ({ invoice, amount }) => \`paid \${amount} on \${invoice}\`,
});

const client = new Anthropic();
const sessionId = process.env.CLAUDE_SESSION_ID!; // a session you made
for await (const call of client.beta.sessions.events.toolRunner(sessionId, {
  tools: vernotClaudeTools([payInvoice], trail, { sessionId }),
})) {
  console.log(call.name, call.isError ? "refused or failed" : "ok");
}
await trail.seal();
await trail.flush(); // trail.records is complete after this`;

export const SETUP_PY = `import asyncio, os
import anthropic
from vernot import (SpendLimit, Stamper, Trail, Vernot, load_or_create_identity,
                    public_record, register_agent_key)
from vernot.anthropic import vernot_claude_tools

me = load_or_create_identity()  # the key stays on this machine
url, key = "https://api.vernot.dev", os.environ["VERNOT_API_KEY"]
# Once per key: VERNOT Cloud gives receipts only to keys it knows.
# Agent names are shared by every account, so make yours unique.
reg = register_agent_key(url, key, me, f"payer-{me.key_id[:8]}")
if reg["status"] == "failed":
    raise SystemExit(reg.get("next") or reg["error"])

trail = Trail(
    Vernot(me, [public_record(me)]),
    stamper=Stamper(url, key, signer_public_key=me.public_key),
    stamp="required",  # no receipt, no tool call
    limit=SpendLimit({"pay_invoice": "amount"}, per_call=100),
)

@anthropic.beta_tool
def pay_invoice(invoice: str, amount: float) -> str:
    """Pays an invoice."""
    return f"paid {amount} on {invoice}"

async def main():
    client = anthropic.AsyncAnthropic()
    session_id = os.environ["CLAUDE_SESSION_ID"]  # a session you made
    async for call in client.beta.sessions.events.tool_runner(
        session_id,
        tools=vernot_claude_tools([pay_invoice], trail, session_id=session_id),
    ):
        print(call.name, "refused or failed" if call.is_error else "ok")
    trail.seal()
    trail.flush()  # trail.records is complete after this

asyncio.run(main())`;

export const ASK_TS = `// In your own event loop, for an agent.custom_tool_use event
if (event.evaluated_permission === "deny") return; // send no result
if (event.evaluated_permission === "ask") {
  const yes = await askAPerson(event); // your screen, chat or email
  await client.beta.sessions.events.send(sessionId, { events: [{
    type: "user.tool_confirmation",
    tool_use_id: event.id,
    result: yes ? "allow" : "deny",
  }] });
  if (!yes) return; // Claude is told. Send no result.
  // Someone may have stopped the session while you waited.
  for await (const e of client.beta.sessions.events.list(sessionId))
    if (e.type === "agent.tool_result" && e.tool_use_id === event.id) return;
}
const result = await runClaudeToolUse(trail, event, (input) => pay(input), {
  sessionId,
  confirmed: event.evaluated_permission === "ask",
});
await client.beta.sessions.events.send(sessionId, { events: [result] });`;

export const RECORD_TS = `import { claudeSessionRecorder } from "@vernotprotocol/sdk";

const record = claudeSessionRecorder(trail, { sessionId });
const stream = await client.beta.sessions.events.stream(sessionId);
for await (const event of stream) {
  await record(event);
  if (event.type === "session.status_idle"
    && event.stop_reason?.type !== "requires_action") break; // turn over
}`;

export const RECORD_PY = `from vernot.anthropic import claude_session_recorder

record = claude_session_recorder(trail, session_id=session_id)
with client.beta.sessions.events.stream(session_id) as stream:
    for event in stream:
        record(event)
        if (event.type == "session.status_idle"
                and event.stop_reason.type != "requires_action"):
            break  # turn over`;

export const RESUME_TS = `// Save after each call, in storage that outlives this machine
await save(sessionId, JSON.stringify(trail.records));

// Later, in a new process with the same agent key
const trail = await Trail.resume(v, JSON.parse(await load(sessionId)), {
  stamper, stamp: "required", limit,
});`;

const ROWS = [
  ["Your own tools (custom tools)", "Your app", "Yes", "Yes: limits, Stop, required receipts and your own approvals"],
  ["Claude's bash, files, web search and fetch, in Anthropic's cloud", "Anthropic", "Yes, from what the session reports", "No. Use Anthropic's permission policies"],
  ["MCP connectors", "Anthropic", "Yes, from what the session reports", "No. Use Anthropic's permission policies"],
  ["Claude's bash and files in a sandbox you host", "Your machine", "Yes", "Yes, the same as your own tools"],
];
const TABLE = `<div class="scroll"><table>
<thead><tr><th scope="col">Tool</th><th scope="col">Who runs it</th><th scope="col">Signed record</th><th scope="col">Can VERNOT hold it back?</th></tr></thead>
<tbody>
${ROWS.map(([a, ...r]) => `<tr><th scope="row">${a}</th>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("\n")}
</tbody></table></div>`;

const TESTED = `<p>We ran this on 28 December 2026 against real Managed Agents sessions, with Claude Haiku 5.5. In TypeScript and in Python:</p>
<ul>
<li>a payment inside the limit ran once, and one over the limit never ran;</li>
<li>an agent stopped in the middle of a session did not run its next call, and Claude was told;</li>
<li>nothing ran until Anthropic's own permission question was answered;</li>
<li>Anthropic ran bash and a web fetch, and both were in the signed record;</li>
<li>taking one record out was caught every time.</li>
</ul>
<p>In TypeScript only:</p>
<ul>
<li>a new process carried on the same signed record;</li>
<li>a call that waited 340 seconds for a person's signed yes still finished;</li>
<li>an agent used the VERNOT Cloud connector with a key from a vault.</li>
</ul>`;
const NOT_TESTED = `<ul>
<li>We stopped the agent through the VERNOT Cloud API, not with the button in the dashboard.</li>
<li>The sandbox you host was tested with Anthropic's own bash and file tools on one machine, not through a live session.</li>
<li>The connector was tested with a key in a vault, not with the browser sign in.</li>
</ul>`;

export const managedAgents = {
  path: "managed-agents.html", side: true,
  title: "VERNOT with Claude Managed Agents: limits, approvals and signed records",
  seoTitle: "Claude Managed Agents: spending limits, approvals and signed receipts | VERNOT",
  description: "Add limits, approvals, Stop and signed receipts to Claude Managed Agents. What VERNOT can hold back, what it can only record, and code in TypeScript and Python.",
  schema: ["org", "techarticle"], crumbs: [["Claude Managed Agents"]],
  body: `
<h1>VERNOT with Claude Managed Agents</h1>
<p class="lede">Anthropic runs the agent. Your app runs your tools. VERNOT sits in your app: it checks each call before your tool runs, and signs what was asked and what came back.</p>

<h2 id="covers">What it covers</h2>
${TABLE}
<p>The difference matters. A tool that Anthropic runs has already run by the time your app hears of it. VERNOT can sign what the session said about it. It cannot stop it.</p>

<h2 id="start">Set it up</h2>
<p>You need an agent and a session in Claude with a custom tool, and a <a href="${SITE.cloud}/">VERNOT Cloud</a> API key that may register agent keys. Without VERNOT Cloud, leave out the key registration, <code>stamper</code> and <code>stamp</code>. The record is still signed and the limit still works, but there are no receipts and no Stop.</p>
<h3>TypeScript</h3>
${pre("npm install @vernotprotocol/sdk @anthropic-ai/sdk")}
${pre(SETUP_TS)}
<h3>Python</h3>
${pre("pip install vernot anthropic")}
${pre(SETUP_PY)}
<p>Both packages need version 0.7.9 or later.</p>
<p>A call over the limit does not run. Claude gets an error result and carries on. In Python, Anthropic's runner also writes the refusal to your log as an error with a traceback. That is expected.</p>
<p><b>Stop.</b> ${STOP_WAIT}</p>

<h2 id="approvals">Ask a person first</h2>
<p>Set the tool's permission policy to <code>always_ask</code> in Claude. The session then waits for your answer. For your own loop, <code>runClaudeToolUse</code> (Python <code>run_claude_tool_use</code>) refuses to run a call that Anthropic marked "ask" until you pass <code>confirmed</code>. It never runs one marked "deny".</p>
${pre(ASK_TS)}
<p><code>pay</code> is your own function. An event with no <code>evaluated_permission</code> has no decision yet: wait until a <code>session.status_idle</code> event lists its id in <code>stop_reason.event_ids</code>.</p>
<p>To keep proof of who said yes, sign the approval too: see <a href="/several-approvers.html">signed approvals</a>. If you check a record with required approvals, a call that someone denied in Claude is flagged too, because it has no signed approval.</p>
<p><b>Long waits.</b> Anthropic's tool runner gives each call about five minutes. If a person may take longer, use your own loop as above.</p>

<h2 id="cloud-tools">Record the tools Anthropic runs</h2>
<p>Give the recorder every event of the session. It signs each built in or connector call together with its result, once, even if you read the same events again.</p>
${pre(RECORD_TS)}
<p>Python:</p>
${pre(RECORD_PY)}
<p>Each of these records carries <code>vernot.reported_by</code>. It means: this app signed what Anthropic's session reported. It is not proof that VERNOT saw the tool run. To hold these tools back, use Anthropic's <a href="${DOCS}/permission-policies">permission policies</a>.</p>

<h2 id="self-hosted">A sandbox you host</h2>
<p>With a <a href="${DOCS}/self-hosted-sandboxes">self hosted environment</a>, Claude's bash and file tools run on your machine. Pass Anthropic's own tools through <code>vernotClaudeTools</code> before you give them to the worker. They then follow the same rules as your own tools.</p>
<p>Two things to get right:</p>
<ul>
<li><b>Keep the signing key out of the sandbox.</b> Claude's bash can read any file the sandbox can. Run the worker that holds the key where that bash cannot reach it.</li>
<li><b>Keep the key and the records longer than the sandbox.</b> If both go when the sandbox does, nobody can carry on the record.</li>
</ul>

<h2 id="restart">After a restart</h2>
<p>A session can outlive your process. The recorder above also carries on: it adds only what the saved records lack. Save the records, then carry on the same trail:</p>
${pre(RESUME_TS)}

<h2 id="connector">The VERNOT Cloud connector</h2>
<p>A managed agent can also look things up in VERNOT Cloud: usage, limits, held calls, agent keys. Add <code>https://api.vernot.dev/mcp</code> as an MCP server on the agent, and put a VERNOT API key in an Anthropic <a href="${DOCS}/vaults">vault</a> as a <code>static_bearer</code> credential. The connector only reads. It does not sign or limit the agent's calls. For that, use the code above.</p>
<p>By default Anthropic asks before each connector call. Set its permission policy to <code>always_allow</code> if nobody is there to answer.</p>

<h2 id="tested">What we tested</h2>
${TESTED}
<p>Not tested live yet:</p>
${NOT_TESTED}

<h2 id="limits">Limits</h2>
<ul>
<li>Managed Agents is in beta at Anthropic, so names and behavior may change.</li>
<li>Claude's own messages are not signed, only tool calls and results.</li>
<li>A signed record shows what your app asked for and got back. It does not show that the result was true.</li>
<li>Python and TypeScript only.</li>
</ul>
<p>Also useful: <a href="/claude-opentelemetry.html#claude-api">link these records to Claude's traces</a> and Anthropic's <a href="${DOCS}/overview">Managed Agents docs</a>.</p>
<p class="next"><a href="/receipts.html">Next: open a signed record in the viewer →</a></p>`,
};

// Waits for its date in posts-scheduled.mjs.
export const MANAGED_AGENTS_POSTS = SITE.managedAgents ? [
{
  slug: "claude-managed-agents-limits-approvals-signed-records",
  title: "Claude Managed Agents: what you can hold back, and what you can only record",
  seoTitle: "How to add spending limits, approvals and an audit trail to Claude Managed Agents | VERNOT",
  description: "Anthropic runs the agent, but your app still runs your tools. That is where a limit works. What we found when we ran VERNOT against real Managed Agents sessions.",
  summary: "Where a limit works in Claude Managed Agents, where it cannot, and what we found in real sessions.",
  date: "2027-01-01",
  tldr: `<p>In Claude Managed Agents, Anthropic runs the agent loop. Your own tools still run in your app, so VERNOT can check a call before it runs: a limit, a Stop, a person's yes. Tools that Anthropic runs, such as cloud bash, web search and connectors, can only be recorded afterwards. VERNOT signs both kinds into one record and marks which is which.</p>`,
  faq: [
    ["Can VERNOT stop a managed agent from paying too much?", "Yes, if the payment is a custom tool that your app runs. A call over the limit does not run, and Claude is told. If the payment goes through an MCP connector that Anthropic calls, use Anthropic's permission policies instead."],
    ["Can it block bash in Anthropic's cloud?", "No. That command has run before your app hears of it. VERNOT can sign what the session reported. In a sandbox you host, it can refuse the command."],
    ["Where is the signing key?", "In your app, on your machine. Anthropic and VERNOT Cloud never get it."],
    ["What happens if a person takes ten minutes to approve?", "Use your own event loop. Anthropic's tool runner allows about five minutes for each call. In our test, a call in its own loop finished after a wait of 340 seconds."],
    ["Does it need VERNOT Cloud?", "Signing, limits and checks work without it. Receipts and Stop need it."],
  ],
  body: `
<h2>Who runs the tool decides what you can do</h2>
<p>With Managed Agents you no longer run the agent loop. It is easy to think that you have lost every place to put a control. You have not. When Claude wants one of your own tools, the session stops and asks your app to run it. Nothing happens until your app answers.</p>
${TABLE}

<h2>One wrapper around your tools</h2>
${pre(SETUP_TS)}
<p>Claude asks for a payment of 500. The limit is 100. The tool does not run, the refusal is signed, and Claude gets an error it can explain to the user.</p>

<h2>For the rest, an honest record</h2>
<p>A command in Anthropic's cloud has run before your app hears of it. So we do not call this a control. The recorder signs what the session reported, and each record says that it was reported.</p>
${pre(RECORD_TS)}

<h2>What we found in real sessions</h2>
${TESTED}
<p>Reading Anthropic's docs next to our code also turned up two faults in our own package. In an app with its own event loop, our helper could run a call that Anthropic's permission policy had denied or was still asking about. And a call cancelled while it was being signed could still run its tool. Both are fixed in version 0.7.9, in TypeScript and Python. If you use <code>runClaudeToolUse</code> or <code>run_claude_tool_use</code> with Managed Agents, please update.</p>

<h2>Not tested live yet</h2>
${NOT_TESTED}
<p>Setup in TypeScript and Python: <a href="/managed-agents.html">VERNOT with Claude Managed Agents</a>.</p>`,
},
] : [];
