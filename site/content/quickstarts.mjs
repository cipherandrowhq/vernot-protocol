// Three 60-second quickstarts, one per workflow with the most immediate liability: a customer-facing voice agent,
// a Claude or other MCP agent, and a drone or ROS 2 fleet. Facts follow kit/vernot-voice/README.md, kit/vernot-mcp
// (WRAP-ANY-SERVER.md) and kit/vernot-mavlink/README.md. The voice (0.2.0) and drone (0.1.0) kits are packages of their own; the MCP one
// uses the published @vernotprotocol/mcp. Wording: "tamper-evident"; "evidence for ... reviews", never "satisfies" or
// "compliant"; the voice kit has run once on each live platform; nothing here was run on a real aircraft.
import { SITE } from "./site.mjs";
import { existsSync } from "node:fs";

// The Signing kits hub comes from its own PR; link it only when it is in the build.
const hasKits = existsSync(new URL("./kits.mjs", import.meta.url));

const crumbs = (label) => [["Quickstarts", "quickstarts.html"], [label]];

const done = (items) => `<h2>Not covered</h2>\n<ul>\n${items.map(i => `<li>${i}</li>`).join("\n")}\n</ul>`;

export const quickstartVoice = {
  path: "quickstart-voice.html", side: true,
  title: "Quickstart: signed records for a customer-facing voice agent",
  seoTitle: "Voice agent quickstart: prove what your agent said and did | VERNOT",
  description: "Sign each tool call, result and spoken turn of a Vapi voice agent into one tamper-evident trail per call, and open a record you can hand to a customer or auditor. Four steps.",
  schema: ["org", "techarticle"], crumbs: crumbs("Voice and chat agents"),
  body: `
<h1>Quickstart: a voice agent with a record you can hand over</h1>
<p class="lede">A customer says your agent promised a refund. Your own log is your own word. This signs what the agent did on each call, so you can show the customer, a bank partner or an auditor a record that was not edited afterwards. Written for Vapi; Retell, Deepgram and ElevenLabs take the same four steps.</p>
<p class="note">Status: version 0.2.0, on npm. For Python, Twilio, LiveKit and Pipecat come with <code>pip install vernot</code> (<a href="/blog/livekit-agents-signed-tool-calls.html">LiveKit guide</a>). Tested on simulated calls, and with one live agent session each on Vapi, Retell, Deepgram and ElevenLabs (December 2026). It records; it does not block anything. Holds and approvals are a VERNOT Cloud gateway feature.</p>

<h2>1. Install</h2>
<pre><code>npm install @vernotprotocol/sdk @vernotprotocol/voice</code></pre>

<h2>2. Wrap your tools and answer Vapi</h2>
<pre><code>import { createIdentity } from "@vernotprotocol/sdk";
import { VoiceHub, vapiHandler } from "@vernotprotocol/voice";

const hub = new VoiceHub({
  agent: await createIdentity(),   // loadOrCreateIdentity() keeps the key between runs
  tools: { lookup_balance: { run: ({ acct }) => ({ balance: 120 }) } },
  publicUrl: "https://voice.example.com",
  // your own database: the full record, kept private
  onClosed: (id, call) =&gt; save(id, { records: call.records, keys: call.keys }),
});
const vapi = vapiHandler(hub, { verify: (h) =&gt; h["x-vapi-secret"] === process.env.VAPI_SECRET });
// POST /vapi  -&gt;  const r = await vapi(req.body, req.headers); res.status(r.status).json(r.body)</code></pre>
<p><code>verify</code> is required, so a forgotten check cannot leave the endpoint open. Each tool call and result is signed, with a salted digest of the arguments and result rather than the values.</p>

<h2>3. Take a call</h2>
<p>When Vapi sends its end-of-call report, the call's trail is sealed and stored, and the record link is <code>https://voice.example.com/r/&lt;id&gt;</code>. Add <code>stamp: { scope: "conversation" }</code> to also sign both sides' turns and the transcript.</p>

<h2>4. Hand the record over</h2>
<p>The record page checks every signature in the visitor's browser. The shareable copy holds no argument values and still verifies, so you can send it without sending customer data. Change one character in the stored trail and the check fails. Anyone can also paste a message on the <a href="/verify.html">Verify page</a>.</p>
<p>The copy you saved in <code>onClosed</code> holds the arguments and results in full. Keep it private. You need it to prove a detail later, such as an amount.</p>

<p>Retell: <code>retellFunction</code> and <code>retellWebhook</code>. Deepgram Voice Agent: <code>deepgramSession</code>. ElevenLabs Agents: <code>elevenLabsClientTools</code> or <code>elevenLabsWebhookTool</code>.</p>

${done([
  "It proves the text and audio hash are unchanged since signing. It does not prove the transcription is accurate or that the agent was right.",
  "Recordings are hashed as they download and never kept. Keep your own copy of the audio.",
  "A signature says who signed. If the server holding the key is compromised, it can sign false records. Keep the key off machines you do not control.",
])}
<p class="small">Next: <a href="/blog/signed-voice-agent-calls-vapi-retell-deepgram-elevenlabs.html">the full post</a>, <a href="/quickstart.html">the general quickstart</a>, <a href="/quickstarts.html">the other quickstarts</a>.</p>
`,
};

export const quickstartMcp = {
  path: "quickstart-mcp.html", side: true,
  title: "Quickstart: a signed audit trail for Claude and MCP tool calls",
  seoTitle: "Claude MCP audit trail quickstart: sign every tool call | VERNOT",
  description: "Put one command in front of any MCP server and get a signed, hash-chained trail of every tool call on your machine. Evidence for SOC 2 and EU AI Act Article 12 reviews. No code changes.",
  schema: ["org", "techarticle"], crumbs: crumbs("Claude and MCP agents"),
  body: `
<h1>Quickstart: an audit trail for Claude's MCP tool calls</h1>
<p class="lede">Your agent reads files, calls APIs and writes records through MCP servers, and later someone asks what it did. This adds a signed, tamper-evident trail of every tool call with no code change. The trail is evidence you can show in a SOC 2 or an EU AI Act Article 12 (record-keeping) review. It does not make a system compliant.</p>

<h2>1. See it catch an attack (30 seconds)</h2>
<pre><code>npx @vernotprotocol/mcp demo</code></pre>
<p>Two agents and an attacker. A changed argument, a replay, a forged reply and a stripped signature are refused, and an edit to the trail is caught.</p>

<h2>2. Wrap your server</h2>
<p>Put <code>npx -y @vernotprotocol/mcp run --</code> in front of the command that starts any MCP server. For Claude Code:</p>
<pre><code>claude mcp add files -- npx -y @vernotprotocol/mcp run -- \\
  npx -y @modelcontextprotocol/server-filesystem ~/Documents</code></pre>
<p>For Claude Desktop, Cursor and others, change the <code>command</code> and <code>args</code> in the JSON config the same way. Your agent works as before. Your signing key is made on first use in <code>~/.vernot</code>.</p>

<h2>3. Look at the trail</h2>
<pre><code>npx @vernotprotocol/mcp trail</code></pre>
<p>Opens a page on your own machine (127.0.0.1 only) listing every call and result, with each signature and the chain checked.</p>

<h2>4. Hand it to a reviewer</h2>
<pre><code>npx @vernotprotocol/mcp export                       # values removed
npx @vernotprotocol/mcp verify &lt;the file it wrote&gt; --key-id &lt;your key id&gt;</code></pre>
<p>The export prints this second command with the names filled in. It keeps tool names, order, errors and timing, and hides argument and output values behind salted digests. The reviewer can check it without seeing your data.</p>

${done([
  "Observe mode records and passes traffic through. Refusing unsigned calls is a separate switch (<code>--enforce</code>).",
  "The trail file holds tool arguments and outputs in full on your machine. Treat it like a log with data in it.",
  "It shows what the tools were asked and what they returned. It does not show the model's reasoning.",
])}
<p class="small">Next: <a href="/claude.html">Claude and MCP guide</a>, <a href="/quickstarts.html">the other quickstarts</a>.</p>
`,
};

export const quickstartDrone = {
  path: "quickstart-drone.html", side: true,
  title: "Quickstart: a tamper-evident flight log for a MAVLink drone",
  seoTitle: "Drone flight log quickstart: sign MAVLink orders and telemetry | VERNOT",
  description: "A MAVLink proxy that records each order and all telemetry into a signed, hash-chained log with an ordinary .tlog beside it. Tested on the ArduPilot and PX4 simulators. Four steps.",
  schema: ["org", "techarticle"], crumbs: crumbs("Drones and ROS 2"),
  body: `
<h1>Quickstart: a tamper-evident flight log for a drone</h1>
<p class="lede">After an incident the questions are who ordered it to take off, what it reported just before, and whether the log was changed. This sits between the ground station and the autopilot, records both, and lets anyone check the log later.</p>
<p class="note">Status: version 0.1.0, on PyPI. Tested on the ArduPilot ArduCopter and PX4 simulators only. Not tested on a real aircraft. VERNOT does not make a flight safe: keep your own safety controller, geofence and stop logic.</p>

<h2>1. Install</h2>
<pre><code>pip install vernot-mavlink</code></pre>

<h2>2. Record, with the proxy between ground station and drone</h2>
<pre><code>vernot-mavlink record --ground udpin:127.0.0.1:14551 \\
  --vehicle tcp:127.0.0.1:5760 --vehicle-id drone-1 --out flight --run "$CHALLENGE"</code></pre>
<p>Point QGroundControl or Mission Planner at the proxy's port instead of the drone. Every byte passes through unchanged. <code>$CHALLENGE</code> is any value you choose, so an old flight cannot be passed off as a new one.</p>

<h2>3. Check the flight</h2>
<pre><code>vernot-mavlink verify flight --peers keys.json --run "$CHALLENGE"   # exit 0 only for a complete, unedited flight
vernot-mavlink show   flight --peers keys.json                      # orders and the drone's answers</code></pre>

<p><code>record</code> writes its public key to <code>keys.json</code> beside the flight. Give that file to whoever checks before the flight, not with it: a key that arrives with the log proves only that the two match.</p>

<h2>4. Open it like any log</h2>
<p><code>flight.tlog</code> is written beside the signed log, so QGroundControl and Mission Planner open it as usual. To see the check fail, change one byte of <code>flight.jsonl</code> and run <code>verify</code> again.</p>

<p>For a ROS 2 robot, the same idea applies to commands and sensor evidence: see <a href="/robots.html">Robots</a> and <a href="/field-systems.html">Robots, drones and field systems</a>.</p>

${done([
  "If the recorder fails, telemetry and the link stay up; high-risk orders such as arming, take-off and mission writes are held until they can be recorded. Safety actions (disarm, land, return to launch) are never held by default.",
  "The signing key is a file on the machine running the proxy. A signature proves who signed it and that nothing changed since. It does not prove the drone did what it was told.",
  "Optional VERNOT Cloud stamps (blind, about 2.5 KB) add a third-party time. Offline signing and checking need no account.",
])}
<p class="small">Next: <a href="/drone-flight-log.html">the full flight log page</a>, <a href="/blog/signed-flight-log-mavlink-drones-ardupilot-px4.html">the post</a>, <a href="/quickstarts.html">the other quickstarts</a>.</p>
`,
};

const card = (p, who, line) => `<li><a href="/${p.path}"><strong>${who}</strong> <span>${line}</span></a></li>`;

export const quickstartsHub = {
  path: "quickstarts.html", side: true,
  title: "60-second quickstarts: voice agents, Claude and MCP, drones",
  seoTitle: "VERNOT quickstarts: voice agents, Claude MCP agents and drones",
  description: "Short quickstarts for the agents with the most to lose from a disputed record: customer-facing voice agents, Claude and MCP agents, and drones.",
  schema: ["org", "webpage"], crumbs: [["Quickstarts"]],
  body: `
<h1>Quickstarts</h1>
<p class="lede">Pick the agent you run. Each page is a few short steps and ends with a record that someone who does not trust you can check.</p>
<ul class="qs-list">
${card(quickstartMcp, "Claude and MCP agents", "Wrap any MCP server in one command and get a signed trail of every tool call. Available now.")}
${SITE.v060 ? card(quickstartVoice, "Customer-facing voice agents", "Signed records of each call for Vapi, Retell, Deepgram and ElevenLabs, so a refund dispute has evidence.") : ""}
${SITE.v060 ? card(quickstartDrone, "Drones and ROS 2", "A tamper-evident MAVLink flight log, tested on the ArduPilot and PX4 simulators.") : ""}
</ul>
<p>Not sure which fits? <code>npx create-vernot-app my-agent</code> makes a small signed agent in about a minute. See the <a href="/quickstart.html">general quickstart</a> ${hasKits ? `or all <a href="/kits.html">signing kits</a>` : ""}. Anyone can <a href="/verify.html">check a signed message</a> free in the browser.</p>
`,
};
