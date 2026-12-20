// Twilio voice agents guide (draft, 13 Dec 2026). Built only with TWILIO_PAGE=1: set it once
// @vernotprotocol/twilio (kit/vernot-twilio). Code mirrors kit/vernot-twilio/README.md.
// Not yet run on a live Twilio call: say only what the wrapper does. No latency numbers.
import { SITE } from "./site.mjs";

const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

const RELAY = `import { createIdentity } from "@vernotprotocol/sdk";
import { VernotLine, cloudStamper, isRelaySetup } from "@vernotprotocol/twilio";

const agent = await createIdentity(), approver = await createIdentity();
const { stamper } = await cloudStamper(agent, "my-voice-agent"); // reads VERNOT_API_KEY; none = signed, not stamped
const line = new VernotLine({ agent, approver, stamper });

// In your ConversationRelay WebSocket handler:
let call, transfer, lookup;
ws.on("message", async (raw) => {
  const m = JSON.parse(raw.toString());
  if (isRelaySetup(m)) {
    call = line.call(m); // the phone number becomes a one-way label
    transfer = call.tool("transfer_funds", doTransfer, { approval: true });
    lookup = call.tool("lookup_balance", doLookup);
  }
  // Your LLM loop calls transfer(args) or lookup(args).
  // When the caller clearly says yes: await call.confirm();
});
ws.on("close", async () => {
  const { report, shareable, keys } = await call.close(); // sealed and checked
  // Serve { records: shareable, keys } as the record page. report.ok says whether it checks out.
});`;

const TAC = `import { defineTool } from "twilio-agent-connect";
import { withCall, vernotTool, vernotConfirmTool } from "@vernotprotocol/twilio";

const transfer = vernotTool(defineTool("transfer_funds", "Move money", schema, doTransfer), { approval: true });
const confirm = vernotConfirmTool(defineTool); // the model calls it after the caller says yes

tac.onMessageReady(({ conversationId }) =>
  withCall(callFor(conversationId), () => runYourLlmLoop()));`;

const PY = `from vernot import create_identity
from vernot.twilio import VernotLine, cloud_stamper, is_relay_setup

agent, approver = create_identity(), create_identity()
stamper, note = cloud_stamper(agent, "my-voice-agent")  # reads VERNOT_API_KEY; none = signed, not stamped
line = VernotLine(agent, approver, stamper=stamper)

# In your ConversationRelay WebSocket handler, on the first ("setup") message:
call = line.call(setup)  # the phone number becomes a one-way label
transfer = call.tool("transfer_funds", do_transfer, approval=True)  # sync or async function
lookup = call.tool("lookup_balance", do_lookup)

# Your LLM loop calls transfer(args) or lookup(args). Each returns an Outcome.
# When the caller clearly says yes: call.confirm()   (async tool: await call.confirm_async())
# At hang-up:
closed = call.close()  # sealed and checked; closed.report.ok says whether it checks out`;

export const twilioGuide = {
  path: "twilio.html", side: true,
  title: "VERNOT for Twilio voice agents: a signed record of every call",
  seoTitle: "Signed call records for Twilio voice agents | VERNOT",
  description: "Wrap the tools of a Twilio ConversationRelay or Agent Connect voice agent. Every tool call, result and caller approval is signed with ML-DSA-44 into one checkable record per phone call.",
  schema: ["org", "techarticle"], crumbs: [["Twilio voice agents"]],
  body: `
<h1>VERNOT for Twilio voice agents</h1>
<p class="lede">When a voice agent moves money, books a visit or changes an account, you want a record of what it did that nobody can quietly edit. Wrap your tools and each call, result and caller approval is signed with the agent's ML-DSA-44 key (NIST FIPS 204) into one hash-chained trail per phone call. Anyone with the public keys can check it offline.</p>
<p class="small">Works with Twilio ConversationRelay and with Twilio Agent Connect (<code>twilio-agent-connect</code> 2.7). Signing needs no account and no API key. Hosted receipts (blind stamping) use a VERNOT Cloud key.</p>
<h2 id="install">Install</h2>
${pre("npm install @vernotprotocol/twilio @vernotprotocol/sdk")}
<h2 id="relay">ConversationRelay</h2>
${pre(RELAY)}
<p>A tool marked <code>approval: true</code> is recorded and then waits. It runs only after <code>call.confirm()</code> signs an approval that names that one call. A trail where it ran without one fails the check.</p>
<h2 id="python">Python</h2>
${pre("pip install vernot")}
${pre(PY)}
<p>Same wire format and same names (snake_case) as the TypeScript package, so a record made in one language checks in the other. The Twilio Agent Connect adapter is TypeScript only for now; in Python, <code>with_call(call)</code> and <code>active_call()</code> find the active call from inside a tool loop.</p>
<h2 id="tac">Twilio Agent Connect</h2>
${pre(TAC)}
<p>Agent Connect runs a tool as <code>implementation(args)</code> and gives it no conversation id, so the active call is found through <code>withCall</code>. This covers LLM loops your own code runs. Tools that the model provider runs itself (GPT Live, OpenAI Realtime) are not covered yet.</p>
<h2 id="leaves">What leaves your server</h2>
<ul>
<li>The signed messages hold salted SHA-256 digests of arguments and results, not the values.</li>
<li>A blind stamp sends VERNOT Cloud only the signing key id, a hash of the signed bytes and the signature.</li>
<li>The caller's phone number is never signed or stored. Only a short one-way label is.</li>
<li>The shareable copy has no values and no salts and still verifies.</li>
</ul>
<h2 id="limits">Good to know</h2>
<ul>
<li>The approval is signed by a key your server holds. It proves your agent recorded a confirmation, not who the caller was. For that, use a passkey or a one-time code as the approver.</li>
<li>A trail proves who signed each step and in what order. It does not prove a tool's result is true.</li>
<li>Seal the trail at hang-up (<code>close()</code> does). Without a seal, steps cut from the end are not caught.</li>
</ul>
<p class="next"><a href="/quickstart.html">Next: Quickstart →</a></p>`,
};
