// What's new: the latest release on top, then each earlier one, down to every 0.2.0 feature, for people and crawlers.
// Built only with SITE.v020 (VERNOT_V020=1, set with the 0.2.0 release and its translation round).
// Each item also needs its source on main; Cloud items carry their own flags. Facts from the code, not plans.
import { existsSync } from "node:fs";
import { SITE } from "./site.mjs";
import { ASK_FIRST, ASK_NEWS, ASK_VERSION } from "./ask-first.mjs";
import { AGREEMENTS, AGREEMENTS_NEWS } from "./agreements.mjs";
import { POSTS } from "./posts.mjs";
import { ANALYTICS_NEWS } from "./posts-analytics.mjs";
import { RECOVERY_NEWS } from "./posts-recovery.mjs";
import { API_KEYS_NEWS } from "./posts-api-keys.mjs";
import { AGENTS_NEWS } from "./posts-unlimited-agents.mjs";
import { CHAT_SETUP_ON, DATE } from "./chat-setup.mjs";

const has = f => existsSync(new URL(`../../${f}`, import.meta.url));
const repo = p => (SITE.repo ? `${SITE.repo}/tree/main/${p}` : "");
const more = (href, label) => (href ? ` <a href="${href}">${label} →</a>` : "");

// Blog post per item, linked only when that post is built (its own source and flag gates apply).
const BUILT = new Set(POSTS.map(p => p.slug));
const post = slug => (BUILT.has(slug) ? ` <a href="/blog/${slug}.html">Read the post →</a>` : "");

// [heading, text, link] per item; false items are dropped.
export const OPEN_ITEMS = [
  has("kit/create-vernot-app/index.mjs") && ["A working agent in one command",
    "<code>npx create-vernot-app my-agent</code> (add <code>--python</code> for Python) writes a starter that signs a tool call, its result and a closing record, checks the trail offline and shows a changed copy refused. No account, no API key.",
    more("/quickstart.html", "Quickstart") + post("create-vernot-app-signed-agent-in-two-minutes")],
  has("src/vernot/approval.ts") && ["Signed human approvals",
    "A person's yes or no on one agent action, signed with their own key or an app key that holds their approve grant, and linked into the agent's trail. A trail check refuses a tool that needed approval and ran without one, ran after a no, or ran after the approval expired.",
    more("/receipts.html", "See one in the receipt viewer") + post("human-approval-receipts-ai-agent-actions")],
  has("src/vernot/provenance.ts") && ["Signed model provenance",
    "Each message can carry which provider, model and version produced it, plus SHA-256 hashes of the prompt and system prompt, never the text. A check refuses a message from a model you did not expect.",
    post("model-provenance-which-model-signed-ai-agent-messages")],
  has("site/content/receipts.mjs") && ["Receipt viewer",
    "Open a trail, an approval or one signed message and see who did what, when, who approved it and which model ran. Checked in your browser; nothing is uploaded.",
    more("/receipts.html", "Open the viewer") + post("receipt-viewer-see-what-an-ai-agent-did")],
  has("kit/vernot-py/vernot/crewai.py") && ["Framework wrappers",
    "Sign and check every tool call in Google ADK, CrewAI, LlamaIndex and AutoGen from Python, and in the Vercel AI SDK with <code>vernotTools</code>. LangChain and the OpenAI Agents SDK were already covered. Python now matches TypeScript for MCP, A2A and x402.",
    more("/sdks.html", "SDKs") + post("python-agent-frameworks-signed-trails")],
  has("test-vectors/vernot-mcp-meta.json") && ["Signed MCP metadata",
    "VERNOT's own <code>_meta</code> members on an MCP tool call are signed too, so they cannot be swapped on the way.",
    ""],
  SITE.conformanceCli && ["Conformance test in one command",
    "<code>npx @vernotprotocol/conformance test</code>, then your program or URL. It tests a VERNOT implementation in any language, with nothing to clone.",
    more("/test-vectors.html#run", "Run it") + post("test-your-vernot-implementation-one-command")],
  has("conformance/run.mjs") && ["Conformance suite",
    "One case format and one runner for any language. Write a small adapter, run the suite, and get a result anyone can reproduce: which areas pass and which fail, each failure named by its spec code.",
    more(repo("conformance"), "Conformance suite") + post("vernot-conformance-suite-test-your-implementation")],
  has("src/vernot/receipts/witness.ts") && ["Witness cosigning",
    "Receipt log checkpoints can carry cosignatures from witnesses, with Ed25519 or ML-DSA keys, and a verifier can list the witnesses it trusts.",
    post("receipt-log-outside-witnesses-cosign-checkpoints")],
].filter(Boolean);

export const CLOUD_ITEMS = [
  SITE.features && ["Blind stamping (patent pending)",
    "Only the key id, a 64 byte ML-DSA digest and the signature leave your network. The stamp still shows which key signed, that it was valid then, and when we first saw it.",
    more("/blog/blind-stamping-only-a-fingerprint-leaves.html", "How it works")],
  has("src/vernot/portal/auditPack.ts") && ["Compliance audit pack",
    "One click turns a date range of receipts into a pack an auditor checks offline, mapped to EU AI Act, DORA and SOC 2 controls. Evidence, not a certification.",
    post("ai-agent-audit-pack-eu-ai-act-dora-soc-2-evidence")],
  SITE.agentControls && ["Agent controls",
    "Guardrails, an intent firewall for tool calls, a kill switch and a short undo hold. They run in your own gateway and act on the calls that go through it. Every decision is signed and on the record.",
    more(`${SITE.cloud}/agent-controls/index.html`, "Agent controls") + post("agent-controls-guardrails-kill-switch-undo-firewall")],
  SITE.agentControls && has("src/vernot/portal/controlsAlerts.ts") && ["Alerts for limits, blocked calls and stops",
    "Your team hears when an agent has used 80% or 95% of a limit, when a call is blocked and when an agent is stopped. By email, Slack or a signed webhook. Many blocked calls come as one total an hour.",
    more(`${SITE.cloud}/agent-controls/alerts.html`, "How alerts work")],
  ["No storage ceiling on the receipt log",
    "Older entries move to object storage, and older index rows to archives encrypted with a key per company. Erasing an account drops its key.",
    post("vernot-cloud-receipt-log-no-storage-limit")],
  ["Hourly outside anchoring",
    "The log is anchored every hour to outside timestamp services, so a stamp's time does not rest on our clock alone.",
    post("receipt-log-anchored-hourly-outside-timestamps")],
].filter(Boolean).filter(([h]) => h !== "Hourly outside anchoring" || SITE.anchoring);

const list = items => items.map(([h, p, l]) => `<h3>${h}</h3>\n<p>${p}${l}</p>`).join("\n");

/** 0.8.0, 2 January 2027. */
const NEWS_080 = `<h2>Latest: 0.8.0 (2 January 2027)</h2>
<p>0.8.0 changes no wire format. Messages signed by 0.7 and 0.8 check out with each other.</p>
<ul>
<li><b>Cancelled delegations are noticed by default.</b> If your code checks delegation grants, it now asks VERNOT Cloud whether each one was cancelled. It needs no account or key, and <code>grantStatus: "off"</code> (<code>grant_status="off"</code> in Python) turns it off. <a href="/delegation.html">How it works</a></li>
<li><b>Records that survive an outage.</b> With <code>connect()</code>, what an agent tried without a connection is signed and kept, and receipts that could not be sent go out on the next run.</li>
<li><b>Who asked.</b> <code>askedBy</code> (<code>asked_by</code>) puts the person whose request the agent works on in the record and the readable report.</li>
<li><b>Personal details can be taken out later.</b> Switch on <code>redactable</code> in <code>connect()</code>, and the rest of the record still checks out after you remove them. It is off unless you set it.</li>
</ul>
<p><b>Before you update a gateway:</b> it no longer follows a redirect to another address, so check routes whose service redirects, for example to <code>www.</code>. It also limits the size and time of answers. In a container, put the file named by <code>VERNOT_GATEWAY_AHEAD_FILE</code> on a volume: with it, a restarted gateway also refuses repeats from a sender whose clock runs ahead.</p>
<p>Fixed: odd or very deeply nested input gets a quick, clean refusal in more places, in Node and Python. <a href="https://github.com/cipherandrowhq/vernot-protocol/blob/main/UPGRADING.md">What to check when you update</a></p>
`;
/** 0.7.12, 1 January 2027. */
const NEWS_0712 = `<h2>Previous release: 0.7.12 (1 January 2027)</h2>
<p><b>Please update if you run the gateway, or read signed JSON or agent cards from others, with the Node package.</b> One very long number in a JSON message could keep the process busy for seconds or minutes, before the signature was checked. 0.7.12 reads it at once. <code>npm install @vernotprotocol/sdk@latest</code></p>
<p>Changed: Node now refuses an encrypted message whose metadata holds a whole number beyond 2<sup>53</sup> - 1, also one sealed by an older version. Python already did. Send such a number as a string.</p>
<p>Fixed: broken input that raised an error in Node or Python is now refused like any other bad message, and both packages give the same answer. We send the same random and broken input to both on every change to the public code.</p>
<p>The file that <code>npx @vernotprotocol/mcp setup</code> writes for your agent now saves a readable record of each run in <code>trails/</code>, on your computer. A project that already has the file gets this when you add setup's code again.</p>
`;
/** 0.7.11, 1 January 2027. */
const NEWS_0711 = `<h2>0.7.11 (1 January 2027)</h2>
<p>0.7.11 changes no wire format of a signed message. It adds:</p>
<ul>
${AGREEMENTS ? `<li><b>Agreements in more tools.</b> The <a href="https://www.npmjs.com/package/@vernotprotocol/piece-vernot">Activepieces piece</a> has five actions to work on a signed agreement. The <a href="https://github.com/cipherandrowhq/vernot-protocol/releases/tag/v0.7.11">Claude Desktop file</a> now has settings for Agreements. In Python, <code>vernot.agreement_witness</code> lets a camera, a lock or an inspector sign that it saw a step.</li>
` : ""}<li><b>Stamp as the agent you choose.</b> <code>vernot stamp --agent &lt;name&gt;</code> signs as an agent you set up on this computer.</li>
</ul>
<p>Fixed: <code>vernot stamp</code> works right after <code>npx @vernotprotocol/mcp setup</code>. With several agents it asks which one, and never guesses. The MCP server asks the chat to name the account, and Live or Test, when it tells you about a receipt.</p>
`;
/** 0.7.10, 31 December 2026. */
const NEWS_0710 = `<h2>0.7.10 (31 December 2026)</h2>
<p>0.7.10 changes no wire format of a signed message. It adds:</p>
<ul>
<li><b>Waiting receipts survive a restart.</b> In TypeScript, <code>new Stamper({ store: fileStampStore("./stamps") })</code> keeps receipts that could not be sent yet in a folder. Python has had <code>JsonFileStampStore</code>.${SITE.droppedConnections ? ` <a href="/dropped-connections.html">What happens when the connection drops</a>.` : ""}</li>
<li><b>The package says when the connection drops.</b> You get one line when stamp calls stop getting an answer and one when they work again. <code>onConnection</code> (Python <code>on_connection</code>) sends both to your code instead.</li>
<li><b>Less for an agent to read.</b> <code>vernot_sign</code> and <code>vernot_encrypt</code> in the <a href="/sdks.html#mcp">MCP server</a> can send back one copy of the message instead of two.</li>
</ul>
<p>Changed: an outage costs an agent one timeout, not one for each receipt. When the service answers again, everything that waited is sent at once.</p>
<p>Fixed: on Node 26 and Deno, retries no longer wait on a connection that went silent. Queued receipts are sent from Cloudflare Workers too. A 403, 404 or 407 page from a company proxy no longer ends a receipt. A "never allow" rule also stops a call whose value it can't read for certain.</p>
`;
/** 0.7.9: shown with ASK_FIRST, like the blocks below it. */
const NEWS_079 = `<h2>0.7.9 (${new Date(DATE).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })})</h2>
<p>0.7.9 changes no wire format. It adds:</p>
<ul>
<li><b>Stamp a file from the chat.</b> With the <a href="/sdks.html#mcp">MCP server</a> connected to VERNOT Cloud, say "stamp this file". Your computer signs the file's name and fingerprint and gets one receipt for it. The file stays on your computer.</li>
<li><b>An agent and a receipt from the first approval.</b> Connecting VERNOT Cloud from a chat also adds that chat as an agent and makes its first receipt. The approval page says so before you press Approve, and lets you pick Live or Test.${CHAT_SETUP_ON ? ` <a href="/connect-from-a-chat.html">Connect VERNOT Cloud from a chat</a> has every step.` : ""}</li>
<li><b>Move an agent back to Test.</b> <code>npx @vernotprotocol/mcp test --agent &lt;name&gt;</code> does the reverse of <code>live</code>. The name stays.</li>
<li><b>Clearer gateway setup.</b> It ends by saying that the gateway only watches, what receipts for its calls use, and how to turn protection on, for example only for payments over 500 dollars.</li>
<li><b>See who signed a record.</b> <code>vernot verify record --get-signer</code> reads the signer's key record from VERNOT Cloud when you don't have it. Without it the check stays offline.</li>
</ul>
<p>Changed: signing takes about 0.5 ms in the npm packages, instead of about 4 ms. <code>create-vernot-app --offline</code> now sends nothing to VERNOT Cloud, even with a saved API key; <code>--no-sign-in</code> does what it did before. Setup and receipts say Live or Test, and an agent that is on both is never guessed.</p>
<p>Fixed: <code>vernot stamp</code> uses the API key your browser sign in saved. A gateway shows one name everywhere. With the Anthropic SDK, a person's yes counts when Claude asks for the same call again.</p>
`;
/** 0.7.8: shown with ASK_FIRST, like the 0.7.7 block below it. */
const NEWS_078 = `<h2>0.7.8 (28 December 2026)</h2>
<p>0.7.8 changes no wire format. It adds:</p>
<ul>
<li><b>Signed trails for Codex, GitHub Copilot CLI, OpenCode and OpenClaw</b>, next to Claude Code and Cursor. Start <code>vernot hooks serve</code>, then run <code>vernot hooks install</code> with the name of your tool. It records and never blocks a call. Python. <a href="coding-agent-trails.html">How to set it up</a>.</li>
<li><b>A call leads to its own receipts.</b> <code>connect()</code> tells VERNOT Cloud which two receipts belong to a call, so the dashboard opens them from the call. Only their digests are sent.</li>
</ul>
<p>Changed: signing in from a terminal or a chat no longer asks you to type the code. The page shows it: check that it is the same code, then press Approve. <code>setup</code> also sends hashes of the VERNOT API keys saved on your computer, so the page knows whether you need a new one. The keys themselves are not sent.</p>
`;
const EARLIER = " 0.7.4, 0.7.3, 0.7.2, 0.7.1, 0.7.0, 0.6.1, 0.6.0, 0.5.0,";
export const whatsNew = {
  path: "whats-new.html",
  title: ASK_FIRST ? `What's new in VERNOT: 0.7.12, 0.7.11 and earlier releases` : SITE.v070 ? "What's new in VERNOT: 0.7.6, 0.7.5 and earlier releases" : "What's new in VERNOT: 0.6.1, 0.6.0 and earlier releases",
  description: (ASK_FIRST ? `VERNOT 0.7.12 fixes a slow read of very long numbers: please update. 0.7.11 stamps files as the agent you choose${AGREEMENTS ? " and brings Agreements to Activepieces and Python" : ""}. 0.7.10 keeps waiting receipts through a restart and recovers faster when the network drops. 0.7.9 stamps files from a chat and signs faster. 0.7.8 records Codex, GitHub Copilot CLI, OpenCode and OpenClaw. ${ASK_VERSION} lets your agent ask you first, by rules you set in the dashboard. ` : "") + "VERNOT 0.7.6 adds one command setup and lets you see and stop agents from a chat. 0.7.5 added Stop from the dashboard. 0.7.4 added a free spending limit. 0.7 added proof packages and file timestamps. 0.6.0 added signing for calls, files and more. 0.5.0 added grant revocation, use limits and signed acceptance. 0.4.0 added record stamping, OpenTelemetry links, coding agent trails and receipt links. Earlier: batch stamping and witnesses in 0.3.0, approvals and provenance in 0.2.0.",
  schema: ["org", "techarticle"],
  crumbs: [["What's new"]],
  body: `<section class="band"><div class="wrap read">
__CRUMBS__
<h1>What's new in VERNOT</h1>
<p class="lede">The latest release is ${ASK_FIRST ? `0.8.0. Below it are 0.7.12, 0.7.11, 0.7.10, 0.7.9, 0.7.8, ${ASK_VERSION}, 0.7.6, 0.7.5,${EARLIER}` : SITE.v070 ? "0.7.6. Below it are 0.7.5, 0.7.4, 0.7.3, 0.7.2, 0.7.1, 0.7.0, 0.6.1, 0.6.0, 0.5.0," : "0.6.1. Below it are 0.6.0, 0.5.0,"} 0.4.0, 0.3.0 and the 0.2.0 features: proof of who approved an action and which model the agent says took it, a viewer anyone can read, and wrappers for the frameworks you already use.</p>
${AGREEMENTS_NEWS}${RECOVERY_NEWS}${ANALYTICS_NEWS}${API_KEYS_NEWS}${AGENTS_NEWS}${ASK_FIRST ? NEWS_080 + NEWS_0712 + NEWS_0711 + NEWS_0710 + NEWS_079 + NEWS_078 : ""}${ASK_NEWS}${SITE.v070 ? `<h2>${ASK_FIRST ? "Previous release" : "Latest"}: 0.7.6 (26 December 2026)</h2>
<p>0.7.6 changes no wire format. It adds:</p>
<ul>
<li><b>Set up your own agent with one command.</b> Run <code>npx -y @vernotprotocol/mcp@latest setup --add</code> in your agent's project, or ask your coding agent to. It shows a link and a code. You approve in the browser, run it again, and it adds VERNOT to the project. TypeScript and Python.</li>
<li><b>See and stop your agents from a chat.</b> With the <a href="/sdks.html#mcp">MCP server</a>, say "show my agents", "what is waiting for me?", "why was that blocked?" or "stop the refund agent". It can also lower your monthly limit. These tools can't start an agent again, raise a limit or approve a held call: a person does that.</li>
<li><b>Connect VERNOT Cloud from the chat.</b> Say "connect VERNOT Cloud", open the link and approve. There is no setting to edit and no key to copy.</li>
</ul>
<p>Changed: the MCP server now lists three VERNOT Cloud tools from the start: connect, sign up and prices. Nothing is sent until one is used. <code>VERNOT_CLOUD=0</code> hides them. An API key that can register signing keys can now also stop agents and lower the monthly limit.</p>
<p>Fixed, in Python: a LiteLLM logger can be used for one run and then removed, and a smolagents agent that runs again with a new <code>Trail</code> signs only to the new one.</p>
<h2>${ASK_FIRST ? "" : "Previous release: "}0.7.5 (25 December 2026)</h2>
<p>0.7.5 changes no wire format. It adds:</p>
<ul>
<li><b>Stop an agent from the VERNOT Cloud dashboard</b>, with no gateway. Press Stop, and the agent's next tool call is refused before the tool runs, until you press Start. It can take about a minute. It runs inside the agent's own program, so it does not hold an agent that can change its own code.</li>
<li><b>Readable summaries, if you turn them on.</b> A receipt can carry one short line you write, such as "Paid Northside Supply $120 for invoice 1042", for your team to read in the dashboard. It is off unless you set it.</li>
<li><b>Voice kit 0.2.0:</b> you get the full record of each call, so you can prove one detail later.</li>
</ul>
<p>Changed: a tool call on a <code>Trail</code> with a <code>Stamper</code> now waits up to 2 seconds for its receipt, so a stop is noticed before the tool runs. If Cloud can't be reached, the tool runs. <code>stopCheck: false</code> (Python <code>stop_check=False</code>) turns the wait off.</p>
<p>Fixed: a signed record could be missing from the saved file when the program was killed while its stamp was on its way. In Python there is nothing to change. In TypeScript, save with <code>TrailFile</code>.</p>
<h2>0.7.4 (25 December 2026)</h2>
<ul>
<li><b>A spending limit you set in the package</b>, free and with no account. Cap what an agent can spend per call, per day and per month: <a href="/sdks.html#spending-limit">set a spending limit</a>.</li>
<li><b>Your own order number or job name on a receipt</b>, so you can search for it in the VERNOT Cloud dashboard. Pass <code>reference</code> to a <code>Trail</code> or to one stamp. It is sent only if you set it.</li>
</ul>
<h2>Previous release: 0.7.3 (24 December 2026)</h2>
<p>Fixes. Upgrade if you stamp in the background from short scripts: a script could end before its last stamps were sent. Signed records were never lost; stamp them again to get their receipts. Errors no longer print part of a damaged key, and the Grok starter in Python installs cleanly again.</p>
<h2>Previous release: 0.7.2 (24 December 2026)</h2>
<ul>
<li><b>Eight more frameworks:</b> Haystack, smolagents, DSPy, Upsonic, Instructor, Letta and Langflow in Python, KaibanJS in TypeScript.</li>
<li><b>Five new kits:</b> Pi, custom actions for Chatbase and Attio, n8n, Flowise and Activepieces.</li>
<li><b>A refused answer says the request may have run</b>, so an agent checks before it tries again.</li>
</ul>
<h2>Previous release: 0.7.1 (22 December 2026)</h2>
<p>Fixes. Upgrade if you use <code>vernot hooks cursor</code> or <code>vernot hooks claude-code</code> (Python, 0.4.0 to 0.7.0) on a computer with a web proxy: those two hooks could send what the agent did to the proxy, and now always connect directly. The <a href="https://github.com/cipherandrowhq/vernot-protocol/blob/main/CHANGELOG.md">changelog</a> says what to do if this was you.</p>
<ul>
<li><b><code>vernot stamp --register</code></b> adds a new signing key to your VERNOT Cloud account, then stamps.</li>
<li><b>A stamp whose answer is cut off is sent again.</b> The retry returns the same receipt and is not billed twice.</li>
</ul>
<h2>Previous release: 0.7.0</h2>
<p>0.7.0 changes no wire format, and everything signed with an earlier version still verifies. It adds:</p>
<ul>
<li><b>Proof packages.</b> Receipts, messages, files and keys in one zip the other side can check: <a href="/proof-package.html">proof packages</a>.</li>
<li><b>Scheduled audit exports</b> to a place your auditor controls (Enterprise): <a href="/audit-exports.html">audit exports</a>.</li>
<li><b>Key custody.</b> A key's record says where the key is held, and whether we checked it: <a href="/key-custody.html">key custody</a>.</li>
<li><b>File timestamps</b> with no account: <a href="/file-timestamps.html">vernot anchor</a>.</li>
<li><b>Several approvers</b> for one action: <a href="/several-approvers.html">require two people</a>.</li>
<li><b>More places to sign:</b> the model's answers in the <a href="/vercel-ai-sdk.html">Vercel AI SDK</a>, <a href="/grok.html">Grok</a> on the xAI API, and <a href="/openai-realtime.html">OpenAI Realtime</a> voice agents.</li>
<li><b>Robot and drone recordings say what was lost</b>, or that they cannot tell: <a href="/field-systems.html">field systems</a>.</li>
</ul>
<p>Release notes: <a href="/blog/whats-new-in-vernot-sdk-0-7-0.html">VERNOT 0.7.0</a>.</p>
` : ""}<h2>${SITE.v070 ? "Previous release" : "Latest"}: 0.6.1 (22 December 2026)</h2>
<p>Fixes. Queued stamps now retry by themselves while your process runs, in both SDKs; call <code>close()</code> before it exits. A receipt callback that throws no longer stops the queue.</p>
<h2>Previous release: 0.6.0 (21 December 2026)</h2>
<p>0.6.0 changes no wire format. It adds file and record stamping that knows what kind of file it has, and signed voice calls with Twilio, LiveKit and Pipecat in the Python SDK. Release notes: <a href="/blog/whats-new-in-vernot-sdk-0-6-0.html">VERNOT 0.6.0</a>.</p>
<h2>Previous release: 0.5.0 (20 December 2026)</h2>
<p>0.5.0 changes no wire format, signing context or error code that existed before, and receipts and grants made with 0.4.x verify unchanged. A 0.4.x receiver refuses the new grant caveats instead of ignoring them. It adds:</p>
<ul>
<li><b>Revoke a delegation grant.</b> The issuer signs a revocation; VERNOT Cloud records it and answers signed status lookups, and a receiver refuses a revoked grant. Another key of the same owner can revoke too. Open and never charged.</li>
<li><b>Use limits on grants.</b> <code>once</code> and <code>budget</code> caveats, judged against a receiver ledger.</li>
<li><b>Signed acceptance.</b> Sign that you accepted or rejected the exact wire you received.</li>
<li><b>Run your own key registry</b> and revocation feed, with a <code>vernot registry</code> command.</li>
<li><b>Per agent tokens</b> in the open gateway.</li>
<li><b><code>create-vernot-app --cloud</code></b> signs in to VERNOT Cloud and saves the API key outside the project, so an agent can set it up.</li>
<li><b>Twilio approvals</b> by passkey or one time code (Python and TypeScript).</li>
</ul>
<p>Every VERNOT Cloud API error now uses the RFC 9457 problem shape. Full list: <a href="https://github.com/cipherandrowhq/vernot-protocol/blob/main/CHANGELOG.md">the changelog</a>.</p>
<h2>Previous release: 0.4.0 (17 December 2026)</h2>
<p>0.4.0 was on npm and PyPI from 17 December. It changes no wire format, signing context or error code, and receipts made with 0.3.x verify unchanged. It adds:</p>
<ul>
<li><b>Stamp any record.</b> One signed bundle of file names, sizes and hashes, stamped blind as one stamp: <a href="/records.html">stamp any record</a>.</li>
<li><b>OpenTelemetry links and Claude API tool runs.</b> Trace ids inside the signed message, receipt ids on the span: <a href="/claude-opentelemetry.html">Claude and OpenTelemetry</a>.</li>
<li><b>Signed trails for coding agents</b> (Python): one trail per Claude Code or Cursor session, plus hooks for the Claude Agent SDK, PydanticAI and LiteLLM: <a href="/blog/signed-trails-claude-agent-sdk-pydanticai-litellm-claude-code-cursor.html">read the post</a>.</li>
<li><b>Optional SLH-DSA-SHAKE-128f keys</b>, a hash-based signature: <a href="/blog/crypto-agility-post-quantum-roadmap.html">crypto agility</a>.</li>
<li><b>Offline verify with a registry snapshot</b> (Python, draft): <a href="/blog/fail-closed-registry-snapshot-max-age.html">fail closed</a>.</li>
<li><b>Receipt links</b> (TypeScript): mail a record and let the reader check and acknowledge it: <a href="/records.html#link">send it to a partner</a>.</li>
<li><b>Gateway pilot checks</b> with no Docker and no account: <a href="/blog/vernot-gateway-pilot-step-by-step.html">the gateway pilot</a>.</li>
</ul>
<p>Two defaults got safer: <code>stampTraced</code> refuses a full stamp that carries trace ids unless you opt in (<code>trace_ids_need_blind</code>), and the Cursor hooks only record. Release notes: <a href="/blog/vernot-0-4-0-release.html">VERNOT 0.4.0</a>.</p>
<h2>Previous release: 0.3.0 (14 December 2026)</h2>
<p>0.3.0 changes no wire format and no existing error code, but three calls refuse input that 0.2.x accepted:</p>
<ul>
<li><b>Blind stamps need a random message id.</b> A message with a guessable 48 bit id is refused with <code>blind_low_entropy_id</code> when you stamp it blind. The SDKs' own ids (128 random bits) are not affected.</li>
<li><b>Integers beyond 2^53 - 1 are refused in TypeScript</b> with <code>not_ijson</code>, instead of being rounded. Send 64 bit counts and ids as decimal strings.</li>
<li><b>Trail problems start with a code</b> (<code>bad_salt</code>, <code>digest_mismatch</code>, <code>not_ijson</code>). Match on the code, not the old wording.</li>
</ul>
<p>It also adds <a href="/blog/stamp-one-message-of-a-batch-or-a-stream.html">batch and stream stamping</a>, a <a href="/blog/catch-a-split-view-of-the-receipt-log-witness-and-monitor.html">checkpoint monitor and witness support</a>, and <code>vernot verify</code> (Python), which checks receipts offline from files you saved: <a href="/blog/verify-vernot-receipts-without-vernot-cloud.html">verify without VERNOT Cloud</a>. Its ML-DSA-44 and ML-KEM-768 code also passes the <a href="/blog/vernot-ml-dsa-ml-kem-pass-nist-acvp-demo-vectors.html">NIST ACVP demo test vectors</a>, an informal check and not a certificate. Release notes: <a href="/blog/vernot-0-3-0-release.html">VERNOT 0.3.0</a>.${SITE.repo ? ` Upgrade steps are in <a href="${SITE.repo}/blob/main/UPGRADING.md">UPGRADING.md</a>.` : ""}</p>
<h2>0.2.0: in the open protocol (free)</h2>
${list(OPEN_ITEMS)}
<h2>0.2.0: in VERNOT Cloud</h2>
${list(CLOUD_ITEMS)}
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.${SITE.repo ? ` Every change is in the <a href="${SITE.repo}/blob/main/CHANGELOG.md">changelog</a>.` : ""}</p>
<div class="actions"><a class="btn hot" href="/quickstart.html">Start building</a><a class="btn ghost" href="${SITE.cloud}/">VERNOT Cloud</a></div>
</div></section>`,
};
