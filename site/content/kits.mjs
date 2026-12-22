// Signing kits hub: one page for every place an agent acts that the 0.6.0 kits cover. Ships with SDK 0.6.0 (SITE.v060).
// Facts follow release/vernot-open/template/CHANGELOG.md (0.6.0) and each kit's README. Said plainly: which kits are in the
// SDK, which are still in the source tree and unpublished, what is only tested in simulation, and what none of them does.
// Wording: "tamper-evident", never certified or notarized. No claim of a live test with a provider unless it was run.
import { SITE } from "./site.mjs";
import { POSTS } from "./posts.mjs";
import { EMAIL_ON } from "./email.mjs";
import { RECORDS_ON } from "./records.mjs";

// Looked up at render time: posts.mjs and this file import each other through pages.mjs.
const blog = (slug, label) => (POSTS.some(p => p.slug === slug) ? `<a href="/blog/${slug}.html">${label}</a>` : "");
const links = (...l) => l.filter(Boolean).join(" · ");

// [id, name, what it signs, how to get it, status, where to read more]
const kits = () => [
  ["voice", "Voice calls",
    "Both sides of a call: each spoken turn, the transcript and a hash of the recording. Twilio, Vapi, Retell, Deepgram Voice Agent, ElevenLabs Agents, LiveKit and Pipecat. Each turn carries a random salt, so a short answer cannot be guessed from its hash. Recordings are hashed and never kept.",
    "Python: <code>pip install vernot</code> (<code>vernot.twilio</code>, <code>vernot.livekit</code>, <code>vernot.pipecat</code>). The TypeScript kits, <code>@vernotprotocol/voice</code> for Vapi, Retell, Deepgram and ElevenLabs and <code>@vernotprotocol/twilio</code>, are not on npm yet.",
    "Twilio, LiveKit and Pipecat are in the Python SDK 0.6.0. The TypeScript kits are source tree only, unpublished. Run against recorded events and test servers. Not yet run against a live phone call on each provider.",
    links(blog("signed-voice-agent-calls-vapi-retell-deepgram-elevenlabs", "Vapi, Retell, Deepgram, ElevenLabs"), blog("signed-call-records-twilio-voice-agents", "Twilio"), blog("livekit-agents-signed-tool-calls", "LiveKit"), blog("sign-voice-agent-transcripts-and-recordings", "Transcripts and recordings"), blog("passkey-or-code-approve-voice-agent-actions", "Approvals by passkey or code"))],
  ["files", "Any file or record",
    "A recording, a transcript, a PDF, a CRM note: its name, kind and SHA-256 in one signed bundle. The file stays where you keep it. Files are hashed as a stream, and the command refuses devices and files that change while being hashed.",
    "<code>vernot stamp call.wav call.txt</code> (also in the TypeScript and Python SDKs)",
    "In SDK 0.6.0. The command infers a file's kind from its extension; <code>--kind</code> overrides it.",
    links(RECORDS_ON ? `<a href="/records.html">Stamp any record</a>` : "", blog("prove-what-was-said-stamp-any-record", "Prove what was said"))],
  ["browser", "Browser and computer-use agents",
    "Each navigate, click, typed value and form submit, the reason the agent gave, and a hash of the screen before and after, in one hash-chained trail. Passwords, one-time codes and card numbers are never recorded. Playwright, Stagehand, Browserbase and computer-use loops.",
    "<code>@vernotprotocol/browser</code>. Not on npm yet. Today <code>vernot-mcp run -- &lt;browser MCP server&gt;</code> signs a browser MCP server's calls with no code change.",
    "Source tree only, unpublished. Not yet run against a live site or a vendor's computer-use model.",
    links(blog("signed-browser-agent-actions-playwright-computer-use", "Browser agent actions"))],
  ["chat", "Chat and support agents",
    "What the model was given before it answered (the customer's message, the system prompt's hash, retrieved documents with source and hash, tool results), and what it said. Redactable: share a copy with no text that still verifies, or show one turn and hide the rest.",
    "<code>@vernotprotocol/chat</code>. Not on npm yet.",
    "Source tree only, unpublished. Tested with the Vercel AI SDK and help desk webhooks; not yet run on a live help desk.",
    links(blog("signed-chat-agent-conversations-customer-support", "Chat agent conversations"))],
  ["email", "Email, Slack and Teams agents",
    "Three signed steps in one trail: what the AI drafted (hashes only), who approved or edited it, and what was sent. Adapters for the Gmail API and SMTP, plus Slack and Teams webhook checks. It shows when a send had no approval.",
    "<code>@vernotprotocol/email</code>. Not on npm yet.",
    "Source tree only, unpublished. It records and shows; a hold or block is a VERNOT Cloud agent control.",
    links(EMAIL_ON ? `<a href="/email.html">Email agents</a>` : "", blog("sign-what-your-email-agent-drafts-and-sends", "Sign what your email agent drafts and sends"))],
  ["drones", "Drones (MAVLink)",
    "A proxy between the ground station and the autopilot records each order (arm, take off, change mode, upload a mission or geofence, set a parameter) and every telemetry message, and writes a standard .tlog beside the signed log so QGroundControl and Mission Planner still open it.",
    "<code>vernot-mavlink</code>. Not published yet.",
    "Tested in simulation only (ArduPilot ArduCopter and PX4). Real airframes are not tested.",
    links(`<a href="/drone-flight-log.html">Signed drone flight log</a>`, blog("signed-flight-log-mavlink-drones-ardupilot-px4", "The post"))],
  ["robots", "Robots and vehicles (ROS 2, MCAP)",
    "The operator signs each command for one robot, and the robot runs only commands that verify, come from an allowed key, are fresh and have not been seen. A separate evidence log records every sensor chunk and decision, with a signed checkpoint about once a second.",
    "The ROS 2 command gate and the evidence log. Not published yet.",
    "Tested in simulation only (Webots and a simulated quadcopter). Not run on a real robot or vehicle.",
    links(`<a href="/robots.html">Robots</a>`, `<a href="/field-systems.html">Robots, drones and field systems</a>`, blog("signed-sensor-and-decision-evidence-robots-self-driving", "Sensor and decision evidence"))],
];

export const kitsPage = {
  path: "kits.html", side: true,
  title: "VERNOT signing kits: voice, files, browser, chat, email, drones and robots",
  seoTitle: "VERNOT signing kits: signed records for voice, browser, chat, email, drone and robot agents",
  description: "One signed, hash-chained record for each place an AI agent acts: calls, files, browser actions, chats, email, drones and robots. What each kit signs, how to get it, and what is only tested in simulation.",
  schema: ["org", "techarticle"], crumbs: [["Signing kits"]],
  get body() {
    return `
<h1>Signing kits</h1>
<p class="lede">Agents now take calls, click through websites, answer customers, send email and fly. The seven kits below sign what they did as it happens, so anyone can later check who acted, what they were given and that nothing was changed. No kit changes the wire format: everything signed with an earlier version still verifies.</p>

<h2 id="same">What every kit does</h2>
<ul>
<li>Signs each step with ML-DSA-44 into one hash-chained trail per call, page session, conversation, email or flight.</li>
<li>Optionally gets a VERNOT Cloud stamp. A stamp is blind: only a fingerprint leaves your machine, and it shows the trail existed at that time.</li>
<li>Keeps salted digests rather than the values where it holds personal data, so a copy with the text removed still verifies.</li>
<li>Is checked by anyone, offline, with <code>vernot verify</code> or the <a href="/verify.html">Verify page</a>. No account.</li>
</ul>
<p><b>What no kit does:</b> hold, approve or block an action. It signs and records. Holds, approvals, kill and rollback are <a href="${SITE.cloud}/agent-controls/">agent controls</a> in VERNOT Cloud. A signature shows who signed and what; it does not show the agent was right.</p>

<h2 id="kits">The kits</h2>
<div class="scroll"><table class="kit-t">
<thead><tr><th scope="col">Kit</th><th scope="col">What it signs</th><th scope="col">Get it</th><th scope="col">Status</th><th scope="col">Read more</th></tr></thead>
<tbody>
${kits().map(([id, name, what, get, status, more]) => `<tr id="${id}"><th scope="row">${name}</th><td>${what}</td><td>${get}</td><td>${status}</td><td>${more}</td></tr>`).join("\n")}
</tbody></table></div>
<p class="small">The kits marked "source tree only" are written and tested, and are not on npm or PyPI. They move to the open repository with their release. Until then this page is the only place that lists them. Check <a href="/whats-new.html">What's new</a> for what is published.</p>

<h2 id="fit">Which kit do I need?</h2>
<ul>
<li><b>An agent that talks to people:</b> voice for phone, chat for support, email for the inbox.</li>
<li><b>An agent that uses a computer:</b> browser, or <code>vernot-mcp run -- &lt;server&gt;</code> in front of any MCP server.</li>
<li><b>Anything else that makes a file:</b> stamp the file.</li>
<li><b>A machine in the field:</b> drones for a MAVLink flight log, robots for ROS 2 orders and sensor evidence.</li>
<li><b>A framework you already use:</b> see <a href="/integrations.html">Integrations</a> (LangChain, LiveKit, CrewAI, Vercel AI SDK, the OpenAI and Claude agent SDKs and more).</li>
</ul>

<h2 id="cloud">Where VERNOT Cloud comes in</h2>
<p>The kits are open and work offline. <a href="${SITE.cloud}/vernot-cloud.html">VERNOT Cloud</a> adds the stamp from our clock, a receipt log kept for 7 years, the dashboard and the agent controls. Pick a plan on <a href="${SITE.cloud}/pricing.html">pricing</a>; a free sandbox needs no card.</p>`;
  },
};
