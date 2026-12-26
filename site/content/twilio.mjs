// Twilio voice agents guide (draft, 13 Dec 2026). Left out with TWILIO_PAGE=0. Package:
// @vernotprotocol/twilio (kit/vernot-twilio). Code mirrors kit/vernot-twilio/README.md.
// One live Twilio call passed (22 Dec 2026): say only what the wrapper does. No latency numbers.
import { SITE } from "./site.mjs";

const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

const RELAY = `import { createIdentity } from "@vernotprotocol/sdk";
import { VernotLine, cloudStamper, isRelaySetup } from "@vernotprotocol/twilio";

const agent = await createIdentity(), approver = await createIdentity();
const agentId = "my-voice-agent-" + agent.keyId.slice(0, 8);
const { stamper } = await cloudStamper(agent, agentId); // reads VERNOT_API_KEY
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

const PROOF = `import { OneTimeCode, PasskeyProof, MemoryPasskeyStore, twilioSms } from "@vernotprotocol/twilio";

const sms = twilioSms({ accountSid, authToken, from: "+15005550006" });
// Either a code texted to the number on file...
const proof = new OneTimeCode({ deliver: (code, ctx) => sms(numberOnFile(ctx.principal), \`Your approval code: \${code}\`) });
// ...or a passkey tapped on their phone (serve proof.route(...) from your web server):
// const proof = new PasskeyProof({ rpId: "voice.example.com", origin: "https://voice.example.com", store: new MemoryPasskeyStore(),
//   deliver: (url, ctx) => sms(numberOnFile(ctx.principal), \`Approve on your phone: \${url}\`) });

const line = new VernotLine({ agent, approver, proof });
const held = await transfer({ amount: 900 });          // needs_confirmation, with what to tell the caller
const done = await call.confirm("one two three four five six"); // code checked, approval signed, tool runs`;

const TAC = `import { defineTool } from "twilio-agent-connect";
import { withCall, vernotTool, vernotConfirmTool } from "@vernotprotocol/twilio";

const transfer = vernotTool(defineTool("transfer_funds", "Move money", schema, doTransfer), { approval: true });
const confirm = vernotConfirmTool(defineTool); // the model calls it after the caller says yes

tac.onMessageReady(({ conversationId }) =>
  withCall(callFor(conversationId), () => runYourLlmLoop()));`;

const PY = `from vernot import create_identity
from vernot.twilio import VernotLine, cloud_stamper, is_relay_setup

agent, approver = create_identity(), create_identity()
agent_id = f"my-voice-agent-{agent.key_id[:8]}"
stamper, note = cloud_stamper(agent, agent_id)  # reads VERNOT_API_KEY
line = VernotLine(agent, approver, stamper=stamper)

# In your ConversationRelay WebSocket handler, on the first ("setup") message:
call = line.call(setup)  # the phone number becomes a one-way label
transfer = call.tool("transfer_funds", do_transfer, approval=True)  # sync or async function
lookup = call.tool("lookup_balance", do_lookup)

# Your LLM loop calls transfer(args) or lookup(args). Each returns an Outcome.
# When the caller clearly says yes: call.confirm()   (async tool: await call.confirm_async())
# At hang-up:
closed = call.close()  # sealed and checked; closed.report.ok says whether it checks out`;

const SAY = `const line = new VernotLine({ agent, approver, stamper, stamp: { scope: "conversation" } }); // default "tools"

// In the WebSocket handler: pass every ConversationRelay message, and report the agent's words yourself.
call.relay(m);                     // a final caller prompt is kept as a caller turn
call.say("agent", replyText);      // ConversationRelay only sees the agent's words as streamed tokens
call.transcript(finalTranscript);  // optional: your speech-to-text transcript; else the turns joined

// At hang-up, one bundle for the spoken turns and the transcript:
const { report, record } = await call.close(); // record.bundle + record.files: save them together

// scope "everything": Twilio's recording status callback arrives after hang-up
const rec = await line.recording(req.body, { accountSid, authToken, twilioSignature: { url: callbackUrl, signature: req.headers["x-twilio-signature"] } }); // checked against X-Twilio-Signature; its own bundle`;

const SAY_PY = `line = VernotLine(agent, approver, stamper=stamper, stamp_scope="conversation")  # default "tools"
call.relay(m)                      # a final caller prompt is kept as a caller turn
call.say("agent", reply_text)
closed = call.close()              # closed.record.bundle + closed.record.files: save them together
rec = line.recording(request_form, account_sid, auth_token, callback_url=callback_url, signature=request.headers.get("X-Twilio-Signature"))  # scope "everything": the recording, its own bundle`;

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
<h2 id="proof">Check who approved: one-time code or passkey</h2>
<p>By default <code>call.confirm()</code> signs whenever your code calls it. Give the line a <code>proof</code> and the approval depends on the person on the call:</p>
<ul>
<li><b>One-time code.</b> A 6-digit code is texted to a number you already have on file. The caller reads it back; three wrong tries, or five minutes, and the call is denied. Spoken digits ("one two three") work.</li>
<li><b>Passkey.</b> A link goes to the caller's phone. They approve with Face ID, a fingerprint or their screen lock. The held call's hash is the passkey challenge, so one tap approves one action, and it cannot be moved to another call.</li>
</ul>
${pre(PROOF)}
<p>The signed approval records the method. For a passkey it also carries the SHA-256 of the assertion; you keep the assertion, and an auditor can check the passkey signature offline. A denied or timed-out approval is recorded as a signed denial and the tool never runs. Python has the same classes in <code>vernot.twilio_proof</code>.</p>
<p class="small">Not an identity check: it shows someone who controls that phone, or that passkey, approved. A code can be phished in real time; a passkey cannot. Checked against a software authenticator, not yet a real phone. Texting needs a Twilio number approved to send.</p>
<h2 id="words">Sign what was said, and the recording</h2>
<p>By default a call stamps its tool trail only. Choose more with the stamp scope. <code>"conversation"</code> adds every finished spoken turn and the transcript; <code>"everything"</code> also adds Twilio's recording. Each item is hashed, one signed message lists every name and hash, and that one message is what gets stamped.</p>
${pre(SAY)}
${pre(SAY_PY)}
<ul>
<li>Turns carry the speaker, the text and a timestamp. Turn names include the call id, so each file is tied to one call.</li>
<li>The bundle holds names and SHA-256 hashes, never the words. Keep <code>record.files</code> (the exact text that was hashed) with the bundle: a check later re-hashes it. Edit one word and the check fails.</li>
<li>The recording callback is checked against Twilio's <code>X-Twilio-Signature</code> before anything is downloaded or stamped. Without the callback URL and signature the call throws, and a wrong signature is refused.</li>
<li>Twilio sends the recording status callback after hang-up, so the recording is its own bundle and a recorded call costs two receipts. The audio is hashed as it downloads and is not kept: keep the recording in Twilio or your own storage, or a later check has nothing to hash.</li>
</ul>
<p class="small">What this proves: this text and this audio existed, signed by your agent's key, at the stamp's time, and are unchanged since. It does not prove the transcript matches the audio, or that speech-to-text heard the caller correctly. Stamping an old file later proves only that it existed then. One live test call passed in December 2026.</p>
<h2 id="leaves">What leaves your server</h2>
<ul>
<li>The signed messages hold salted SHA-256 digests of arguments and results, not the values. A stamped transcript bundle holds hashes of the text, not the text.</li>
<li>A blind stamp sends VERNOT Cloud only the signing key id, a hash of the signed bytes and the signature.</li>
<li>The caller's phone number is never signed or stored. Only a short one-way label is.</li>
<li>The shareable copy has no values and no salts and still verifies.</li>
</ul>
<h2 id="limits">Good to know</h2>
<ul>
<li>The approval is signed by a key your server holds. It proves your agent recorded a confirmation, not who the caller was. For that, give the line a passkey or one-time-code proof (see below).</li>
<li>A trail proves who signed each step and in what order. It does not prove a tool's result is true.</li>
<li>Seal the trail at hang-up (<code>close()</code> does). Without a seal, steps cut from the end are not caught.</li>
</ul>
<p class="next"><a href="/quickstart.html">Next: Quickstart →</a></p>`,
};
