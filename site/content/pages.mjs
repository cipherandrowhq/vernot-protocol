import { existsSync } from "node:fs";
import { readFileSync } from "node:fs";
import { SITE, PRICE, esc } from "./site.mjs";
import { checker } from "./checker.mjs";
import { receipts } from "./receipts.mjs";
import { playground } from "./playground.mjs";
import { FAQ } from "./faq.mjs";
import { press } from "./press.mjs";
import { extensions } from "./extensions.mjs";
import { keysPage } from "./keys.mjs";
import { community } from "./community.mjs";
import { compare } from "./compare.mjs";
import { howToUse } from "./howto.mjs";
import { usecases } from "./posts-usecases.mjs";
import { webhooks } from "./webhooks.mjs";
import { errorsPage } from "./errors.mjs";
import { highVolume } from "./high-volume.mjs";
import { benchmarks } from "./benchmarks.mjs";
import { robots } from "./robots.mjs";
import { droneFlightLog } from "./drone-flight-log.mjs";
import { grokPage } from "./grok.mjs";
import { quickstartsHub, quickstartMcp, quickstartVoice, quickstartDrone } from "./quickstarts.mjs";
import { fieldSystems } from "./field-systems.mjs";
import { explorer } from "./explorer.mjs";
import { fold, dotMatrix } from "./fold.mjs";
import { levels, HV } from "./levels.mjs";
import { industries } from "./industries.mjs";
import { handoffs } from "./handoffs.mjs";
import { gateway } from "./gateway.mjs";
import { agentSetup } from "./agent-setup.mjs";
import { whatsNew } from "./whats-new.mjs";
import { standards } from "./standards.mjs";
import { vercelAiSdk } from "./vercel-ai-sdk.mjs";
import { langchainPage } from "./langchain.mjs";
import { crewaiPage } from "./crewai.mjs";
import { llamaindexPage } from "./llamaindex.mjs";
import { claudeOtel } from "./claude-otel.mjs";
import { claudePage } from "./claude.mjs";
import { twilioGuide } from "./twilio.mjs";
import { recordsGuide, RECORDS_ON } from "./records.mjs";
import { emailGuide, EMAIL_ON } from "./email.mjs";
import { pipecatPage, PIPECAT_ON } from "./pipecat.mjs";
import { realtimePage, REALTIME_ON } from "./openai-realtime.mjs";
// The receipt link page (/r/): on unless RECEIPT_LINKS=0 (content/receipt-link.mjs).
const receiptLinkPage = existsSync(new URL("./receipt-link.mjs", import.meta.url)) ? (await import("./receipt-link.mjs")).receiptLinkPage : null;
import { byos } from "./byos.mjs";
import { help } from "./help.mjs";
import { integrations } from "./integrations.mjs";
import { capabilities } from "./capabilities.mjs";
import { delegationGuide } from "./delegation.mjs";

const n = x => x.toLocaleString("en-US");

// Collapsed list (Hosted) or open, anchored sections (FAQ page).
export const faqBlock = (items, { open = false } = {}) => open
  ? items.map(f => `<section class="qa" id="${f.id}"><h3><a href="#${f.id}">${f.q}</a></h3><div class="a">${f.a}</div></section>`).join("")
  : `<div class="faq">${items.map(f => `<details id="${f.id}"><summary>${f.q}</summary><div class="a">${f.a}</div></details>`).join("")}</div>`;

// In the launch build the launch kit is out, so "At launch" becomes "Available".
const soon = SITE.launch ? `<span class="tag live">Available</span>` : `<span class="tag soon">At launch</span>`;
const planned = `<span class="tag">Planned</span>`;
const live = `<span class="tag live">Available</span>`;
const next = (href, label) => `<p class="next"><a href="${href}">Next: ${label} →</a></p>`;

const WORKS = [
  ["MCP", "Signed tool calls and results", "/blog/ai-coding-agents-signed-mcp-tool-calls.html"],
  ["A2A", "Signed messages and artifacts", "/blog/sign-a2a-agent-messages.html"],
  ["x402", "Signed paid requests", "/blog/x402-signed-agent-requests.html"],
  ["AP2", "Receipts for mandates", "/blog/ap2-mandate-receipts.html"],
  ["UCP", "Quantum safe checkout", "/blog/ucp-quantum-safe-checkout.html"],
  ["ACP", "Checkout evidence", "/blog/acp-agentic-checkout-evidence.html"],
];

// Home comparison: what each protocol gives one message on its own. Sources and date are in the note under the table.
const CMP_COLS = ["What it is", "Signs each message", "Proof outlives delivery", "Post-quantum signatures", "Refuses replays", "Carries who allowed it"];
const CMP = [
  ["Protobuf", "Serialization format", "no:No", "no:No", "no:No", "no:No", "no:No"],
  ["JWS / JOSE", "General signing format", "yes:Yes", "yes:Yes", "part:Optional (RFC 9964)", "no:You build it", "no:You build it"],
  ["mTLS", "Secure connection", "no:No, the connection", "no:Ends with the session", "part:Key exchange often; certificates rarely", "part:Within a session", "no:No"],
  ["MCP", "Agent to tool protocol", "no:No, OAuth on the transport", "no:No", "no:No", "no:No", "part:OAuth, on the transport"],
  ["A2A", "Agent to agent protocol", "part:Agent Cards only", "part:Agent Cards only", "no:No", "no:No", "no:No"],
  ["VERNOT", "Signed messages for agents", "yes:Yes", "yes:Yes, verifies offline", "yes:Yes, ML-DSA-44 by default", "yes:Yes, built in", "yes:Yes, signed grant chains"],
];
const cmpTable = () => `<div class="cmp-wrap"><table class="cmp">
<thead><tr><th></th>${CMP_COLS.map(c => `<th>${c}</th>`).join("")}</tr></thead>
<tbody>${CMP.map(([name, ...cells]) => `<tr${name === "VERNOT" ? ' class="hl"' : ""}><th scope="row">${name}<span class="cmp-what"> · ${cells[0]}</span></th>${cells.map((c, i) => {
  const [k, t] = c.includes(":") && /^(yes|no|part):/.test(c) ? [c.slice(0, c.indexOf(":")), c.slice(c.indexOf(":") + 1)] : ["", c];
  return `<td data-l="${CMP_COLS[i]}"${k ? ` class="${k}"` : ""}>${t}</td>`;
}).join("")}</tr>`).join("\n")}</tbody></table></div>`;


// Phones: the byte panel and the format detail fold behind one tap (assets/paper.js closes
// [data-fold] below 900px and keeps them open on wider screens), so the page reads as headlines first.
const foldAt = (h, at, label) => { const i = h.indexOf(at), j = h.lastIndexOf("</div></section>"); if (i < 0 || j < i) throw new Error("foldAt: " + at); return h.slice(0, i) + fold(label, h.slice(i, j)) + h.slice(j); };
const foldExplorer = h => foldAt(h, '<div class="mx-pick"', "Show the bytes");
const foldLevels = h => foldAt(h, '<p class="note">', "The default, and modes for high volume");
// Phones: the comparison as a yes / partly / no grid, one row per protocol. The full table folds below it.
const cmpMatrix = () => dotMatrix(CMP_COLS.slice(1), CMP.map(([name, , ...cells]) => [name, cells.map(c => c.slice(0, c.indexOf(":"))), name === "VERNOT"]));

const TABS = [
  ["ts", "TypeScript", `<pre><code>npm install @vernotprotocol/sdk</code></pre><p class="small">${SITE.launch ? "" : '<span class="tag soon">At launch</span> '}Node 20.19 and later. Sign, verify, encrypt, plus one line wrappers for MCP and A2A.</p>`],
  ["py", "Python", `<pre><code>pip install vernot</code></pre><p class="small">${SITE.launch ? "" : '<span class="tag soon">At launch</span> '}Python 3.10 and later. Same wire as TypeScript, so the two verify each other. Same MCP and A2A wrappers.</p>`],
  ["mcp", "MCP server", `<pre><code>claude mcp add vernot -- npx -y @vernotprotocol/mcp</code></pre><p class="small">${SITE.launch ? "" : '<span class="tag soon">At launch</span> '}Four tools for any MCP client: <code>vernot_sign</code>, <code>vernot_verify</code>, <code>vernot_encrypt</code>, <code>vernot_check</code>.</p>`],
  // Until the SDK is on npm: plain ML-DSA-44 with an open library. The launch build drops it.
  ...(SITE.launch ? [] : [["nosdk", "Before the SDK", `<pre><code>npm install @noble/post-quantum@0.6.1</code></pre><p class="small"><span class="tag live">Available</span> Until the SDK is out, sign and verify ML-DSA-44 yourself with an open library: <a href="/blog/sign-ai-agent-messages-ml-dsa.html">tutorial</a>.</p>`]]),
  ["any", "Any language", `<pre><code>FIPS 204 (ML-DSA-44) + the spec + test vectors</code></pre><p class="small">Any FIPS 204 library can verify signed messages. <a href="/test-vectors.html">Prove it with the test vectors</a>.</p>`],
];

// Home: plain words first. Hero, a three panel tamper demo anyone gets in five seconds, three outcomes,
// three steps, real signed examples by industry, the developer path, then the byte level panel for
// engineers (lower down, still on the home page), open and hosted. Full width, no docs menu.
const HOME_IND = [
  ["finance", "Finance", "Payments only move on a real approval.", "An accounts payable agent approves an invoice and a payments agent releases it. Amount, payee and account are exactly what was approved; change one byte and it is refused."],
  ["freight", "Freight", "A booked rate stays the booked rate.", "A shipper's agent sends a rate offer to a carrier's dispatch agent. Nobody in the middle can turn $2.41 into $2.14."],
  ["healthcare", "Healthcare", "Handoffs you can trace.", "A prior authorization agent hands a finished packet to the review queue. The queue knows which agent built it and that the status was not altered."],
  ["robotics", "Robotics", "Robots run only signed commands.", "A robot refuses a replayed command, an unknown key or a tampered order, and every command it ran traces back to who sent it."],
];
const IND_EX = JSON.parse(readFileSync(new URL("./data/industry-examples.json", import.meta.url), "utf8")).examples;
const indMsg = k => IND_EX.find(e => e.key === k).message;

export const home = {
  path: "index.html",
  title: "VERNOT: signed proof of what AI agents say, and who let them",
  description: "VERNOT signs every message an AI agent sends, with who allowed it and within what limits, so anyone can check it, today or years later. Open, free, quantum safe (NIST ML-DSA). Works with MCP, A2A, x402, AP2, UCP and ACP.",
  schema: ["org", "site", "software"],
  scripts: ["/assets/checker.js", "/assets/bkhome.js", "/assets/explorer.js", "/assets/paper.js"],
  styles: ["/assets/home.css", "/assets/paper.css"],
  blocks: true,
  body: `
<section class="hm-hero bk-hero"><div class="wrap">
<div class="bk-hero-txt">
<h1>Signed proof of what AI agents say, and who let them.</h1>
<p class="hm-tag">Sign what your AI agents send, quantum safe, with who allowed it and how far. One changed byte and anyone can tell, offline, for years.</p>
<div class="actions"><a class="btn" href="/quickstart.html">Sign your first message</a><a class="btn ghost" href="/spec.html">Read the spec</a></div>
</div>
<figure class="bk-v" data-bkv data-state="busy" aria-label="A real message signed in your browser. Each block of the V is one of its signed bytes.">
<div class="bk-grid" data-grid aria-hidden="true"></div>
<p class="bk-msg" data-text>Refund $48.20 to order 7731.</p>
<div class="bk-cap mono"><span>refund-agent <span aria-hidden="true">&#8594;</span> payments-agent</span><span data-size>signing</span></div>
<div class="bk-row"><p class="bk-out" data-out>Signing in this tab.</p><button type="button" class="btn ghost" data-edit disabled>Change one character</button><button type="button" class="btn ghost" data-reset hidden>Sign it again</button></div>
<div class="sr" role="status" aria-live="polite"></div>
<p class="bk-say" hidden><span data-say="ok">Each block is one signed byte. Checked in {ms} ms.</span><span data-say="bad">One byte changed. Refused in {ms} ms.</span><span data-say="fail">This browser blocked the in-page signing, so the V can't be drawn here.</span></p>
<noscript><p class="small">The V signs and checks a real message on your device, so it needs JavaScript.</p></noscript>
</figure>
</div></section>

<section class="bk-ruler" id="bytes"><div class="wrap">
<h2>What you just signed, byte for byte.</h2>
<div class="bk-bar" data-bar aria-hidden="true"><span class="h">header</span><span class="m">message</span><span class="s">ML-DSA-44 signature</span></div>
<div class="bk-legend">
<div><b data-l="h">&nbsp;</b><p>Who sent it, to whom, when, and a nonce so it can't be replayed.</p></div>
<div><b data-l="m">&nbsp;</b><p>Your agent's words, exactly. Nothing trimmed or hashed away.</p></div>
<div><b>2,420 B</b><p>A NIST post-quantum signature (FIPS 204) over every byte before it.</p></div>
</div>
</div></section>

<section class="bk-wait" id="wait"><div class="wrap">
<div>
<h2>A message can only be signed as it's sent.</h2>
<p class="bk-big">Anything your agents send unsigned stays your word against someone else's. Forever.</p>
<div class="bk-rate" role="group" aria-label="Messages your agents send a day"><button type="button" data-r="1000" aria-pressed="false">1k a day</button><button type="button" data-r="10000" aria-pressed="false">10k a day</button><button type="button" data-r="100000" aria-pressed="true">100k a day</button><button type="button" data-r="1000000" aria-pressed="false">1M a day</button></div>
</div>
<div><p class="bk-count" data-count>0</p><p class="bk-cnote">unsigned messages your agents have sent since you opened this page, at that rate</p></div>
</div></section>

<section class="bk-build" id="build"><div class="wrap">
<div>
<h2>Two calls. Sign, then check.</h2>
<p class="soft">No account, no API key, no call to us. Keys are made on your machine.</p>
<div class="tabs" role="tablist" aria-label="Install">${TABS.map(([id, l], i) => `<button type="button" role="tab" id="tab-${id}" aria-controls="tp-${id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${l}</button>`).join("")}</div>
${TABS.map(([id, , body], i) => `<div class="tabpanel" role="tabpanel" id="tp-${id}" aria-labelledby="tab-${id}"${i ? " hidden" : ""}>${body}</div>`).join("")}
<div class="actions"><a class="btn ghost" href="/agent-setup.html">Set up with your agent</a><a class="btn ghost" href="/how-to-use.html">How to use it</a></div>
</div>
<ol class="bk-lines">
<li><code><span class="k">const</span> me = <span class="k">await</span> createIdentity();</code><span>A key pair, made on this machine.</span></li>
<li><code><span class="k">const</span> v = vernot({ identity: me, peers });</code><span>The agents you talk to.</span></li>
<li><code><span class="k">await</span> v.sign(message, to.key_id);</code><span>Before it leaves.</span></li>
<li><code><span class="k">const</span> r = <span class="k">await</span> v.verify(incoming, { from });</code><span>Before you act on it.</span></li>
</ol>
</div></section>

<section class="bk-hand bk-deleg" id="delegation"><div class="wrap">
<div>
<h2>Carry who allowed it, across company lines.</h2>
<p class="soft">A person signs a grant that lets an agent act, with limits: an amount, a recipient, an end time. Each agent it hands work to gets the same limits or narrower. The chain rides inside the signed message, so another company checks it offline, with no shared login.</p>
<div class="actions"><a class="btn ghost" href="/delegation.html">How delegation works</a></div>
</div>
<ol class="bk-chain" aria-hidden="true">
<li><b class="mono">jane@acme</b><span>up to $50,000, Globex only</span><i>&#10003;</i></li>
<li><b class="mono">procurement-agent</b><span>up to $10,000</span><i>&#10003;</i></li>
<li class="x"><b class="mono">invoice-bot</b><small>asks for $12,400, refused</small><i>&#10005;</i></li>
</ol>
</div></section>

<section class="bk-hand" id="handoffs"><div class="wrap">
<div>
<h2>Proof of every handoff, not just a log of it.</h2>
<p class="soft">When agents hand work on, each step is signed and chained to the last. A changed, missing or reordered step is caught, and nobody can deny what they signed.</p>
<div class="actions"><a class="btn ghost" href="/handoff-chains.html">Signed handoff chains</a></div>
</div>
<ol class="bk-chain" aria-hidden="true">
<li><b class="mono">orders-agent</b><i>&#10003;</i></li>
<li><b class="mono">planner-agent</b><i>&#10003;</i></li>
<li class="x"><b class="mono">pay-agent</b><i>&#10005;</i><small>changed, refused</small></li>
</ol>
</div></section>

<section class="bk-hand" id="controls"><div class="wrap">
<div>
<h2>Hold, refuse or undo what an agent does.</h2>
<p class="soft">With agent controls, the VERNOT gateway next to your agents holds a risky call until a person approves it, refuses a call the agent was not started to make, undoes writes in tools like Slack, GitHub and Postgres, and stops a key at once. Each decision goes into a signed log, so an edit shows.</p>
<div class="actions"><a class="btn ghost" href="/capabilities.html">Everything VERNOT does</a><a class="btn ghost" href="/gateway.html">The gateway</a></div>
</div>
<ol class="bk-chain" aria-hidden="true">
<li><b class="mono">refund $40</b><span>allowed</span><i>&#10003;</i></li>
<li><b class="mono">refund $4,000</b><span>held for a person</span><i>&#8230;</i></li>
<li class="x"><b class="mono">delete repo</b><small>not its job, refused</small><i>&#10005;</i></li>
</ol>
</div></section>

<section class="bk-ind" id="industries"><div class="wrap">
<h2>Wherever agents act for you.</h2>
<div class="hm-tabs" role="tablist" aria-label="Industry">${HOME_IND.map(([k, l], i) => `<button type="button" role="tab" id="ht-${k}" aria-controls="hp-${k}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${l}</button>`).join("")}</div>
${HOME_IND.map(([k, , t, d], i) => `<div class="hm-ind" role="tabpanel" id="hp-${k}" aria-labelledby="ht-${k}"${i ? " hidden" : ""}>
<div><h3>${t}</h3><p>${d}</p><p><a href="/industries.html#${k}">The full ${k} example →</a></p></div>
<figure class="hm-msg"><figcaption class="mono">${esc(indMsg(k).type)}</figcaption><p>${esc(indMsg(k).content)}</p><span class="hm-sig">Signed and checked on arrival</span></figure>
</div>`).join("\n")}
</div></section>

<div class="hm-eng bk-eng">
${foldExplorer(explorer)}
</div>

${foldLevels(levels({ cloud: SITE.cloud + "/", band: "hm-band bk-levels" }))}

<section class="bk-fit" id="fit"><div class="wrap narrowish">
<h2>Where VERNOT fits</h2>
<p class="soft">VERNOT rides inside MCP and A2A rather than replacing them. What each gives a message on its own:</p>
${cmpMatrix()}
${fold("Show the full table", cmpTable())}
<p class="small">From each project's current spec: MCP 2026-07-28, A2A 1.0, JWS (RFC 7515, ML-DSA in RFC 9964), TLS 1.3. Read December 2026. Sizes next to Protobuf, CBOR and MessagePack: <a href="/format-comparison.html">format comparison</a>.</p>
</div></section>

<section class="bk-grow" id="open"><div class="wrap">
<h2>Free while you build. A witness when it matters.</h2>
<ol class="bk-stacks">
<li><span class="bk-tower" aria-hidden="true"><i></i></span><h3>Sign and check</h3><p>SDKs, spec, checker and test vectors. Apache 2.0, no cap.</p><b>Free, always</b></li>
<li><span class="bk-tower" aria-hidden="true"><i></i><i></i></span><h3>Your own registry</h3><p>Publish keys and keep receipts on your own servers. Conformance is passing the <a href="/test-vectors.html">test vectors</a>.</p><b>Free, on your servers</b></li>
<li class="w"><span class="bk-tower" aria-hidden="true"><i></i><i></i><i class="g"></i></span><h3>An outside witness</h3><p><a href="${SITE.cloud}/">VERNOT Cloud</a> stamps when it first saw each message and keeps receipts 7 years.</p><b>Optional, hosted</b></li>
</ol>
<p class="small">Works with ${WORKS.map(([nm, , h]) => `<a href="${h}">${nm}</a>`).join(", ")}. <a href="/extensions.html">Status of each</a>.${SITE.repo ? ` Source on <a href="${SITE.repo}">GitHub</a>.` : ""}</p>
<details class="fold hm-ocf" data-fold><summary class="hm-oc-h">What is open, and what is VERNOT Cloud</summary>
<div class="scroll"><table>
<thead><tr><th></th><th>Open, Apache 2.0</th><th>VERNOT Cloud (Cipher &amp; Row, hosted)</th></tr></thead>
<tbody>
<tr><th scope="row">What it is</th><td>The spec, TypeScript and Python SDKs, MCP server, test vectors and checker. Signing, checking, batches and streams.</td><td>A key registry, stamps with the time VERNOT Cloud first saw each message, a receipt log kept 7 years, and optional message scoring.</td></tr>
<tr><th scope="row">Where it runs</th><td>On your machines. No account, no network call to us, no cap.</td><td>On ours.</td></tr>
<tr><th scope="row">Do you need it to check a message?</th><td>Yes, and it is all you need. A stamp or receipt can also be checked offline.</td><td>No. It adds a third party for when someone else will need proof.</td></tr>
<tr><th scope="row">Run your own instead?</th><td colspan="2">Yes. Anyone can run a key registry or a receipt log, and conformance is passing the test vectors. Cloud is one option, not part of the protocol.</td></tr>
</tbody></table></div>
</details>
</div></section>

`,
};

/** One click links to the starter in the open repo (kit/create-vernot-app). */
export function starterLinks(repo) {
  const slug = repo.replace(/^https:\/\/github\.com\//, "");
  return {
    stackblitz: `https://stackblitz.com/github/${slug}/tree/main/kit/create-vernot-app/templates/ts?file=agent.ts`,
    codespaces: `https://codespaces.new/${slug}?quickstart=1&amp;devcontainer_path=.devcontainer%2Fquickstart%2Fdevcontainer.json`,
  };
}

export const quickstart = {
  path: "quickstart.html", side: true,
  title: "Quickstart: sign a quantum safe agent message",
  description: "Sign and verify a quantum safe AI agent message with VERNOT and ML-DSA-44 in five steps.",
  schema: ["org", "techarticle"], crumbs: [["Quickstart"]],
  body: `
<h1>Quickstart</h1>
<p class="lede">Sign and check your first quantum safe agent message in five steps, in TypeScript or Python. Every snippet here runs, as written, in our test suite.</p>
<p class="note">Using Claude Code, Cursor, Codex or ChatGPT? <a href="/agent-setup.html">Set up with your agent</a>: copy one prompt and the agent does these steps for you.</p>
<h2 id="one-command">Fastest: one command</h2>
<p>Makes a small agent that signs a tool call, checks the record offline and shows a changed copy refused. It takes about a minute.</p>
<pre><code># TypeScript
npx create-vernot-app my-agent

# Python
npx create-vernot-app my-agent --python</code></pre>
${SITE.repo ? `<p>Or run it in your browser with nothing to install: <a class="btn ghost" href="${starterLinks(SITE.repo).stackblitz}">Open in StackBlitz</a> <a class="btn ghost" href="${starterLinks(SITE.repo).codespaces}">Open in Codespaces</a></p>\n` : ""}<p class="small">Set <code>VERNOT_API_KEY</code> to a sandbox key and it also stamps each record, so you see a hosted receipt. The five steps below do the same by hand.</p>
<p>This uses the default: <b>signed, read as J</b>. Step 5 adds encryption for private messages. <a href="/index.html#formats">Two encodings, three protection levels</a> explains the choices. To try it without installing anything, use the <a href="/playground.html">playground</a>.</p>
<p class="note">${SITE.launch ? `Without the SDK: the` : `The packages open at launch. Runnable today: the`} <a href="/blog/sign-ai-agent-messages-ml-dsa.html">ML-DSA tutorial</a> signs and verifies in about 70 lines with an open source FIPS 204 library.</p>
<h2>1. Install and make a key</h2>
${SITE.repo ? `<p>Source, spec and test vectors: <a href="${SITE.repo}">${SITE.repo.replace(/^https:\/\//, "")}</a> (Apache 2.0).</p>\n` : ""}<pre><code># TypeScript, Node 20.19+
npm install @vernotprotocol/sdk

# Python 3.10+, same wire
pip install vernot</code></pre>
<p class="small">The TypeScript snippets are ES modules with top-level <code>await</code>: put them in a <code>.mjs</code> or <code>.mts</code> file, or add <code>"type": "module"</code> to your <code>package.json</code>. Working from a clone of the repo instead of the registry: run <code>npm ci &amp;&amp; npm run build:npm &amp;&amp; cd npm &amp;&amp; npm pack</code> in the clone, then <code>npm install /path/to/clone/npm/vernotprotocol-sdk-*.tgz</code> in your project. Python: <code>pip install ./kit/vernot-py</code>.</p>
<pre><code>import { loadOrCreateIdentity, createIdentity, publicRecord, keyRecordToJson, keyRecordFromJson, vernot, newMessage } from "@vernotprotocol/sdk";

// ML-DSA-44, made on your machine on first use and
// kept in ~/.vernot/identity.json (mode 0600)
const me = await loadOrCreateIdentity();

// or hybrid, ML-DSA-44 + Ed25519:
// await loadOrCreateIdentity(undefined, { hybrid: true })

// in production: keep a 32 byte seed in your secret store
// and rebuild the same key with createIdentity({ seed })

// give peers publicRecord(me), as JSON (the key is bytes, so
// JSON.stringify(publicRecord(me)) alone writes {"0":227,...}):
const text = JSON.stringify(keyRecordToJson(publicRecord(me)));
// they read it back with keyRecordFromJson(JSON.parse(text))</code></pre>
<p class="small">Python: <code>public_record(me).to_json()</code> and <code>KeyRecord.from_json(d)</code>. To move a key between languages, move its 32 byte seed (<code>createIdentity({ seed })</code>, <code>create_identity(seed=...)</code>), not the secret key: the TypeScript secret key is the full 2,560 byte ML-DSA-44 key, the Python one is the seed.</p>
<h2>2. Say who you trust</h2>
<pre><code>// dockAgent and dispatchAgent: the public records of the two
// agents (keyRecordFromJson(...) of what each gave you), or a registry resolver
const v = vernot({ identity: me, peers: [dockAgent, dispatchAgent] });</code></pre>
<p class="small">Steps 2 to 4 use two agents, so they name each one's record (<code>dockAgent</code>, <code>dispatchAgent</code>) and key id (<code>key_id</code> on a record, <code>keyId</code> on your own identity). The one-file version below makes both agents so you can run it as is.</p>
<p class="small">A signature proves which key signed. Trust comes from where you got the key: a pinned record, a registry, or a domain you checked.</p>
<h2>3. Sign</h2>
<pre><code>const message = newMessage("task_request",
  "Move shipment ACME-42 to Dock 7 at 14:00.");
// fills id, timestamp and the empty signature;
// structured data: JSON.stringify(data) as content

const envelope = await v.sign(message, dockAgent.key_id);
// the recipient is inside the signature
// { vernot: 1, format: "NQ2", key_id, wire }</code></pre>
<p class="small">The type must be one of <code>MESSAGE_TYPES</code>, such as <code>agent_message</code>, <code>tool_call</code>, <code>task_request</code> or <code>approval_request</code> (<a href="/spec.html">spec</a> Section 5.1). Python: <code>new_message("task_request", "...")</code>.</p>
<p>Send it the way you already do. Over MCP and A2A the wrappers below carry it for you; otherwise put it in a webhook or HTTP body.</p>
<h2>4. Verify</h2>
<pre><code>// on the dock agent, with a vernot() set up the same way;
// from: the key_id of the agent you expect it from
const r = await v.verify(envelope, { from: dispatchAgent.key_id });
if (!r.actionable) throw new Error(r.rejectReason);
// "sender_mismatch", "replay", "bad_signature",
// "recipient_mismatch", "stale", …

handle(r.msg); // plain JSON again</code></pre>
<p class="small">The replay check is in memory by default. Across several machines, pass one shared <code>replayGuard</code>. A restart empties it, so a message accepted just before could pass again inside its 5 minute window. For a long running service, create the guard with <code>new ReplayGuard({ notBeforeMs: Date.now() })</code> (exported from the SDK), which refuses anything signed before the process started. The Python guard is in memory only and has no such floor yet.</p>
<h3>Steps 1 to 4 in one file</h3>
<p>The snippets above run on two machines. To see it work on one, paste this into a file and run it. It makes both agents, signs on one and checks on the other.</p>
<pre><code>// try-vernot.mjs: two agents on one machine
import { createIdentity, publicRecord, vernot, newMessage } from "@vernotprotocol/sdk";

const dispatch = await createIdentity();
const dock = await createIdentity();
const tx = vernot({ identity: dispatch, peers: [publicRecord(dock)] });
const rx = vernot({ identity: dock, peers: [publicRecord(dispatch)] });

const envelope = await tx.sign(
  newMessage("task_request", "Move shipment ACME-42 to Dock 7 at 14:00."),
  dock.keyId);
const r = await rx.verify(envelope, { from: dispatch.keyId });
console.log(r.verified, r.actionable, r.msg.content);
// true true Move shipment ACME-42 to Dock 7 at 14:00.</code></pre>
<pre><code># try_vernot.py: two agents on one machine
from vernot import create_identity, public_record, Vernot, new_message

dispatch = create_identity()
dock = create_identity()
tx = Vernot(identity=dispatch, peers=[public_record(dock)])
rx = Vernot(identity=dock, peers=[public_record(dispatch)])

envelope = tx.sign(
    new_message("task_request", "Move shipment ACME-42 to Dock 7 at 14:00."),
    dock.key_id)
r = rx.verify(envelope, from_=dispatch.key_id)
print(r.verified, r.actionable, r.msg["content"])
# True True Move shipment ACME-42 to Dock 7 at 14:00.</code></pre>
<p class="small">Name the sender you expect with <code>from</code> (<code>from_</code> in Python). Without it <code>verify</code> refuses the message (<code>rejectReason: "sender_mismatch"</code>) and does not use up its replay slot, so you can check the same envelope again with <code>from</code>. A relay that cannot know the sender ahead can pass <code>anySender: true</code> (<code>any_sender=True</code> in Python): the result can be <code>verified</code>, but <code>actionable</code> stays false.</p>
<p class="small">Two agents on different machines: send the public key as JSON with <code>keyRecordToJson(publicRecord(identity))</code> and read it on the other side with <code>keyRecordFromJson</code>, then pass the result as <code>peers</code>.</p>
<h2>5. Encrypt, if private</h2>
<pre><code>import { generateBQERecipientKeyPair } from "@vernotprotocol/sdk";
// receiver: an X-Wing key; publish xw.publicKey
const xw = generateBQERecipientKeyPair();

// sender: signed, then encrypted (BQE)
const sealed = await v.encrypt(message, dockXwingKey);

// receiver
const rx = vernot({ identity, peers, xwingSecretKey: xw.secretKey });
const r2 = await rx.verify(sealed, { from: dispatch.keyId });</code></pre>
<p class="small">X-Wing (X25519 + ML-KEM-768), HKDF-SHA256 and AES-256-GCM: recorded traffic stays secret unless both halves fall.</p>
<h2>Or wrap MCP and A2A in one line</h2>
<pre><code>import { withVernot, vernotFetch, withVernotA2A } from "@vernotprotocol/sdk";

// MCP client: replies must be signed by server
await client.connect(withVernot(transport, {
  identity: me, peers: [server], to: server.key_id }));

// MCP server: tool code does not change
await mcpServer.connect(withVernot(transport, {
  identity: serverKey, peers: [client] }));

// A2A client and server
const a2a = new A2AClient(url, { fetchImpl: vernotFetch({
  identity: me, peers: [agent], to: agent.key_id }) });
export default { fetch: withVernotA2A(handler, {
  identity: agentKey, peers: [client] }) };</code></pre>
<p class="small">A changed argument in transit is refused with JSON-RPC error <code>-32050</code> before your tool runs. The Python SDK has the same wrappers: <a href="/sdks.html#python">see SDKs</a>.</p>
<h2>Want a stamp too?</h2>
<p>A stamp is optional and hosted: VERNOT Cloud countersigns the message, times it and logs it. Register each agent's public key once, then stamp the envelope. A stamp for an unregistered key is refused with <code>key_unknown</code>. Three steps with code: <a href="${SITE.cloud}/stamping.html">Stamp a message</a>.</p>
<h2>Sending thousands of messages?</h2>
<p>Logs and audit records can go out in a batch, up to 65,536 messages under one signature, each still verifiable on its own. Telemetry and teleoperation can stream, with a signed checkpoint about every second. Both are in the SDK, off by default, and never used for actions such as tool calls or approvals: <a href="/high-volume.html">High volume</a>.</p>
${next("/how-it-works.html", "How it works")}`,
};

export const how = {
  path: "how-it-works.html", side: true,
  title: "How VERNOT works: quantum safe sign, send, verify",
  description: "How VERNOT makes AI agent messages quantum safe: ML-DSA signatures, X-Wing hybrid encryption, replay protection and archive verification.",
  schema: ["org", "techarticle"], crumbs: [["How it works"]],
  body: `
<h1>How it works</h1>
<p class="lede">The life of one message. The sending agent publishes its public keys, signs what it sends and encrypts it if it is private. The receiving agent checks it before acting on it, and anyone can check it again years later.</p>
<p class="small">Every signature is quantum safe (ML-DSA). Every key exchange mixes a classic and a quantum safe algorithm, so both would have to break.</p>
<ol class="flow">
<li><h3>Publish your keys</h3><p>Each agent publishes a key document: its signing and encryption keys, key ids and expiry. Over MCP it is the resource <code>vernot://keys/public</code>; over A2A, an Agent Card extension <code>urn:vernot:ext:keys:v1</code>. Discovery is a hint, not trust: a key counts only when your resolver confirms it from a trusted registry, a pinned key, or a signed Agent Card you already trust.</p>
<pre><code>{ "vernot": 1,
  "keys": [
    { "use": "sign",    "alg": "ML-DSA-44", "key_id": "9f2c…", "public_key": "…", "expires_at": "2027-12-01T00:00:00Z" },
    { "use": "encrypt", "alg": "X-Wing",    "key_id": "41d7…", "public_key": "…", "expires_at": "2027-12-01T00:00:00Z" } ] }</code></pre></li>
<li><h3>Sign</h3><p>The agent signs with its own ML-DSA-44 key (NIST FIPS 204)__TIP:mldsa__. The signature covers the whole message, its id, timestamp, recipient and signer key_id. Keys are made locally; only public keys are shared.</p><pre><code>const envelope = await v.sign(message, peer.key_id);</code></pre></li>
<li><h3>Encrypt, if private</h3><p>VERNOT-BQE is hybrid post-quantum encryption. Each message gets a fresh X-Wing (X25519 + ML-KEM-768, FIPS 203) encapsulation; HKDF-SHA256 turns the shared secret into an AES-256-GCM key bound to both key_ids and the message nonce. The header carries both key_ids and is authenticated, then ML-DSA signs everything. Signing again with another key breaks decryption. To read it, an attacker has to break both the classical and the post-quantum half.</p></li>
<li><h3>Verify on arrival</h3><p>Resolve the key by <code>key_id</code> and check its status, the signature and the recipient, then refuse anything older than 5 minutes, more than 30 seconds in the future, or already seen.</p><pre><code>const r = await v.verify(envelope, { from: peer.key_id }); // name the sender you expect
// r.actionable, r.rejectReason</code></pre></li>
<li><h3>Verify years later</h3><p>Archive checks skip the freshness window and prove who signed, never that the message may be acted on now. A retired or revoked key's messages count only if a trusted time (an attestation in a receipt log, or your own record) shows they came before the key's cutoff. After a leak, set that cutoff to the suspected compromise time. The signer's own timestamp never counts. Offline verifiers learn revocations from a signed, append only revocation feed.__TIP:registry__</p></li>
</ol>
<h2 id="ai-native">Built for agent messages</h2>
<p>VERNOT was designed around how agents talk, not adapted from email or web signing.</p>
<ul>
<li><b>Agent message fields.</b> Every message has a type from an agent vocabulary (<code>tool_call</code>, <code>handoff</code>, <code>approval_request</code> and more), a confidence, metadata and an <code>in_reply_to</code> link.</li>
<li><b>MCP.</b> Tool calls and results are signed in <code>_meta</code>, and the server runs only the arguments that were signed.</li>
<li><b>A2A.</b> Role, context and task ids are inside the signature, so a message cannot be moved into another conversation.</li>
<li><b>x402.</b> A draft extension signs the paid request and what the server delivered, bound to the payment.</li>
<li><b>Reply checks.</b> The recipient is inside the signature, and replies are tied to the message they answer.</li>
<li><b>Receipts.</b> A third party logs the message hash, so the sender cannot backdate it.__TIP:receipt__</li>
<li><b>Model friendly.</b> Models read the plain JSON message; signatures stay out of the prompt. See <a href="/how-to-use.html">How to use VERNOT</a>.</li>
</ul>

<h2 id="drift-proof">Drift proof by design</h2>
<p>An agent message should mean the same thing after every hop. VERNOT fixes one layout for every field, so a message that goes from JSON to binary and back comes out the same, byte for byte.</p>
<ul>
<li><b>1,000 round trips, zero drift.</b> We encoded a deal message to VERNOT-N, decoded it and encoded it again, 1,000 times over. Every pass matched the first, byte for byte.</li>
<li><b>Format tests pass.</b> All 312 tests in the release candidate's eight format suites (J, N, NQ, BQE, cross format, strict decoding and edge cases) pass.</li>
<li><b>Two limits to know.</b> Confidence is rounded to 4 decimal places on the first encode (0.912345 becomes 0.9123), then stays fixed. Attachments are not carried in the binary formats; send them by reference or use VERNOT-J.</li>
</ul>
<p>How it compares on size with Protobuf, CBOR and MessagePack: <a href="/format-comparison.html">format comparison</a>.</p>
<p class="small">Canonical encodings are not new: RFC 8785 (JSON) and deterministic CBOR do this for general data. VERNOT applies the idea to agent messages and signs the result.</p>

<h2>What a signature proves</h2>
<p>Which key signed, and that nothing changed. It does not prove which checks ran or that the content is true. For a third party record of checks and time, the spec defines an optional attestation. A third party signs a statement of the message hash, the checks and the time with ML-DSA. The statement goes into a Merkle receipt log (RFC 9162) with signed checkpoints__TIP:checkpoint__, so it can't be backdated later.</p>
${next("/spec.html", "Specification")}`,
};

export const spec = {
  path: "spec.html", side: true,
  title: "VERNOT specification (v0.1): quantum safe agent messages",
  description: "The VERNOT protocol at a glance: message model, encodings, ML-DSA-44 and X-Wing cryptography, freshness, revocation, receipt log and error codes.",
  schema: ["org", "techarticle"], crumbs: [["Specification"]],
  body: `
<h1>Specification</h1>
<p class="lede">The rules every VERNOT implementation follows: what a message contains, how it is signed and encrypted, and how the receiver checks it.</p>
<p class="small">Version 0.1 (draft-cipherandrow-vernot), 3 December 2026. Signatures are ML-DSA-44; encryption is X-Wing (X25519 + ML-KEM-768). ${SITE.launch ? `This page is the summary; the full text is in the spec repository.` : `This page is the summary; the full text publishes at launch.`}</p>
<h2 id="glance">In one minute</h2>
<ul class="takeaways">
<li><b>A message</b> is a small JSON object: id, type, content, confidence, metadata and time.</li>
<li><b>The sender signs</b> the exact bytes with ML-DSA-44 and names one recipient inside the signature.</li>
<li><b>Private messages</b> are also encrypted for that recipient with X-Wing.</li>
<li><b>The receiver checks</b> the sender's key from a source it trusts, the signature, that the message is for it, under 5 minutes old and not seen before. Anything else is refused.</li>
<li><b>Optionally</b>, a receipt log countersigns the message hash with its own timestamp, independent of the sender's clock.</li>
</ul>
<p class="small">Published as an individual IETF Internet-Draft, <a href="${SITE.ietf}"><code>draft-cipherandrow-vernot</code></a>, on 10 December 2026. An individual draft is not an IETF standard, an RFC or an endorsement. Editor: John Nowlan, Cipher &amp; Row, which keeps change control. ${SITE.launch ? `Changes are discussed in public issues in the spec repository, with a dated changelog.` : `At launch the spec repository opens, and changes are discussed in public issues with a dated changelog.`} VERNOT will also be proposed to the A2A and MCP communities as an extension.</p>
<h2>Message</h2>
<div class="scroll"><table>
<thead><tr><th>Field</th><th>Rule</th></tr></thead>
<tbody>
<tr><td><code>id</code></td><td>Unique per signer key, for example <code>call_7d1e0b44a2c9</code></td></tr>
<tr><td><code>type</code></td><td>From an open registry (string names; binary encodings carry each as a 1 byte code, listed in the full spec). Core agent types every implementation supports: <code>agent_message</code>, <code>agent_output</code>, <code>tool_call</code>, <code>tool_result</code>, <code>task_request</code>, <code>task_update</code>, <code>task_result</code>, <code>handoff</code>, <code>approval_request</code>, <code>approval_granted</code>, <code>approval_denied</code>, <code>error</code>, <code>reasoning</code>, <code>fallback_response</code>. Commerce, contracting and document types are optional codebooks; codes 0xF0 to 0xFE are for private use</td></tr>
<tr><td><code>content</code></td><td>Nonempty UTF-8 text, up to 65,535 bytes (for an MCP <code>tool_call</code>, the JCS form of <code>{name, arguments}</code>; a larger signed MCP body is signed by its SHA-256 digest)</td></tr>
<tr><td><code>confidence</code></td><td><code>null</code> or 0.0 to 1.0, to 4 decimal places</td></tr>
<tr><td><code>metadata</code></td><td>Object, no arrays. Keys are literal strings or registry codes; a code the decoder doesn't know fails as <code>unknown_metadata_key</code> or <code>unknown_metadata_value</code>. Attachments are bound by hash: <code>metadata.attachments</code> is an object keyed by file name, each entry with SHA-256, size and media type; the receiver hashes and compares</td></tr>
<tr><td><code>timestamp</code></td><td>UTC, <code>YYYY-MM-DDTHH:MM:SS.sssZ</code></td></tr>
</tbody></table></div>
<h2>Encodings</h2>
<p>For builders this is two encodings, J and N, at three protection levels: signed (NQ v2), signed and stamped (NQ v2 plus an <a href="#receipts">attestation</a>), and signed and encrypted (BQE suite 0x03). The default is signed. Plain J and N carry a checksum, not a signature, so they stay inside one system.</p>
<div class="scroll"><table class="stack">
<thead><tr><th>Encoding</th><th>Signed</th><th>Encrypted</th><th>Use</th></tr></thead>
<tbody>
<tr><td data-l="Encoding">VERNOT-J</td><td data-l="Signed">No</td><td data-l="Encrypted">No</td><td data-l="Use">JSON for model input, output and logs; carries a <code>digest_v1</code> checksum (SHA-256 of id, type, content and timestamp joined by <code>|</code>), integrity only</td></tr>
<tr><td data-l="Encoding">VERNOT-N</td><td data-l="Signed">No</td><td data-l="Encrypted">No</td><td data-l="Use">Compact binary inside one system</td></tr>
<tr><td data-l="Encoding">VERNOT-NQ v2</td><td data-l="Signed">ML-DSA-44</td><td data-l="Encrypted">No</td><td data-l="Use">Signed messages to a named recipient</td></tr>
<tr><td data-l="Encoding">VERNOT-BQE suite 0x03</td><td data-l="Signed">ML-DSA-44</td><td data-l="Encrypted">X-Wing, HKDF-SHA256, AES-256-GCM</td><td data-l="Use">Signed and encrypted to one recipient</td></tr>
<tr><td data-l="Encoding">NQ v3, BQE suite 0x04</td><td data-l="Signed">HashML-DSA-44 (SHA-256)</td><td data-l="Encrypted">BQE only</td><td data-l="Use">Optional pre-hash for large messages; the key must opt in</td></tr>
</tbody></table></div>
<h2>Cryptography</h2>
<div class="scroll"><table class="stack">
<thead><tr><th>Job</th><th>Algorithm</th><th>Standard</th><th class="num">Size</th></tr></thead>
<tbody>
<tr><td data-l="Job">Signature</td><td data-l="Algorithm">ML-DSA-44 (NIST category 2)</td><td data-l="Standard">FIPS 204</td><td data-l="Size" class="num">2,420 B signature</td></tr>
<tr><td data-l="Job">Signing key</td><td data-l="Algorithm">ML-DSA-44</td><td data-l="Standard">FIPS 204</td><td data-l="Size" class="num">1,312 B public key</td></tr>
<tr><td data-l="Job">Key exchange</td><td data-l="Algorithm">X-Wing (X25519 + ML-KEM-768)</td><td data-l="Standard">FIPS 203, IETF draft</td><td data-l="Size" class="num">1,120 B ciphertext</td></tr>
<tr><td data-l="Job">Key derivation</td><td data-l="Algorithm">HKDF-SHA256, bound to both key ids and the message nonce</td><td data-l="Standard">RFC 5869</td><td data-l="Size" class="num">32 B key</td></tr>
<tr><td data-l="Job">Encryption</td><td data-l="Algorithm">AES-256-GCM, fresh key per message, padded to 256 B buckets</td><td data-l="Standard">FIPS 197, SP 800-38D</td><td data-l="Size" class="num">16 B tag</td></tr>
<tr><td data-l="Job">Key id</td><td data-l="Algorithm">SHA-256 of public key</td><td data-l="Standard">FIPS 180-4</td><td data-l="Size" class="num">32 B</td></tr>
</tbody></table></div>
<p class="small">ML-DSA-44 (NIST category 2) signatures are 2,420 B, against 3,309 B for ML-DSA-65. A signature can be attested again under a new scheme later; a recorded ciphertext cannot be encrypted again, so encryption uses ML-KEM-768 (category 3), the level X-Wing defines. A composite signature suite is in Planned below.</p>
<h2>Signing input</h2>
<div class="scroll"><table class="stack">
<thead><tr><th>Encoding</th><th>What ML-DSA-44 signs</th><th>Context</th></tr></thead>
<tbody>
<tr><td data-l="Encoding">VERNOT-NQ v2 (<code>0x11</code>)</td><td data-l="Signs">P ‖ to ‖ key_id. P is the message fields with version byte <code>0x11</code>; <code>to</code> is the recipient's key_id (all zero means any recipient, refused unless the verifier opts in). Wire = P ‖ to ‖ key_id ‖ sig</td><td data-l="Context"><code>vernot-nq-v2</code></td></tr>
<tr><td data-l="Encoding">VERNOT-BQE suite 0x03</td><td data-l="Signs">Header (sender and recipient key_id, nonce, sent_at), X-Wing ciphertext, key commitment, AES-GCM nonce, ciphertext and tag</td><td data-l="Context"><code>vernot-bqe-v3</code></td></tr>
</tbody></table></div>
<p class="small">Pure ML-DSA by default. Signing is hedged (randomized), so two signatures over one message differ and both verify. The BQE key commitment lets a recipient prove what one message said to a third party by disclosing only that message's key.</p>
<h2>Large messages (optional pre-hash)</h2>
<p>NQ v3 (<code>0x12</code>) and BQE suite <code>0x04</code> hash the message with SHA-256 first and sign the hash with HashML-DSA-44 (FIPS 204). In our benchmark (Node 22) that signs and verifies 20 to 35% faster at 60 KB and up, and is level at 1 KB. Senders use it only above 16 KB, and only when the key's registry record lists <code>NQ3</code> or <code>BQE4</code> in <code>formats</code>; otherwise <code>format_not_allowed</code>. The version byte is signed and FIPS 204 separates the two modes, so a signature can't be moved between them.</p>
<h2>JSON transport</h2>
<p>Signed messages travel in JSON as an envelope. <code>wire</code> carries the signature; the envelope fields are not signed. The verifier checks the envelope's <code>key_id</code> equals the one inside <code>wire</code>, then resolves it itself. Signed messages are hashed as their exact wire bytes, never as JSON serialized again.</p>
<pre><code>{
  "vernot": 1,
  "format": "NQ",
  "key_id": "9f2c…e41a",
  "wire": "EQ…"
}</code></pre>
<p class="small"><code>format</code> is <code>NQ</code> or <code>BQE</code>; <code>wire</code> is base64url. An optional <code>attestation</code> member sits next to it, the only signed JSON, in JCS (RFC 8785) form.</p>
<h2>MCP tool calls</h2>
<p>The envelope goes in <code>params._meta["vernot/envelope"]</code>. The signed message is a <code>tool_call</code> whose content is the JCS form of <code>{name, arguments}</code>. The server puts the plain <code>{name, arguments}</code> in JCS form and checks it matches the signed content byte for byte (<code>binding_mismatch</code> otherwise) and runs the signed ones; with BQE the plain arguments are <code>{}</code>. Results come back as a signed <code>tool_result</code> in <code>result._meta</code>, with <code>metadata.in_reply_to</code> set to the call's id.</p>
<h2>A2A messages</h2>
<p>An A2A 1.0 message or artifact carries the envelope in <code>metadata["vernot/envelope"]</code> and lists <code>urn:vernot:ext:sign:v1</code> in <code>extensions</code>. The signed content is the JCS form of <code>parts</code>, the id is the A2A <code>messageId</code>, and role, context, task and reply ids are bound in signed metadata, so signed parts can't be replayed into another task (<code>binding_mismatch</code>). With BQE the plain parts are one fixed placeholder.</p>
<h2>Keys</h2>
<p><code>key_id</code> is the SHA-256 of the raw public key. The algorithm is fixed by the encoding (ML-DSA-44 signers, X-Wing BQE recipients) and checked against the registry record; a new algorithm gets a new version byte or suite. X-Wing key records list the BQE <code>suites</code> they accept (none listed means 0x03); ML-DSA records list optional <code>formats</code>.</p>
<p>Discovery: MCP resource <code>vernot://keys/public</code>; A2A <code>capabilities.extensions</code> entry <code>urn:vernot:ext:keys:v1</code> with the key document as <code>params</code>. Discovery is a hint; a key counts only when the verifier's resolver confirms it (<code>key_unknown</code> otherwise).</p>
<p>Status is pulled, not pushed: the verifier asks its resolver on every verification, caching at most 5 minutes, and fails closed when it can't reach it. A registry answers with an ML-DSA signed record, which is refused if it is over 5 minutes old. It also publishes every revocation in an append only feed (RFC 9162 log, signed checkpoints). Offline and archive verifiers use it to catch up and check that nothing was dropped.</p>
<h2 id="receipts">Attestation and receipt log</h2>
<p>Optional. An attester verifies the message as a third party, without decrypting BQE. It runs a named rule set (base: <code>vernot-core@1</code>, signature and key status). Then it signs a statement with its own ML-DSA-44 key and appends it to a Merkle log (RFC 9162) with ML-DSA signed checkpoints. A receipt verifies offline: attester key at <code>attested_at</code>, signature, wire hash and inclusion proof. Logs hold hashes, key ids, results and times, never message text, and keep them at least 7 years.</p>
<h2>Freshness</h2>
<p>Window 5 minutes, clock skew 30 seconds. The (key, id) check and record must be atomic, shared across machines, and keep each entry at least 5 minutes 30 seconds. If the store is unreachable, refuse. NQ ids and BQE nonces use separate namespaces. For queued delivery, raise the window (at most 24 hours) with a seen-set that survives restarts for the window plus skew, or have the sender sign again on delivery. Switching to archive mode to accept a late message is not allowed: only a verified live result is actionable.</p>
<p class="small">BQE decoders refuse a message whose inner <code>timestamp</code> is more than 24 hours before or 30 seconds after the header <code>sent_at</code> (<code>invalid_message</code>); freshness and replay use <code>sent_at</code>.</p>
<h2 id="versioning">Versions and suites</h2>
<div class="scroll"><table class="stack">
<thead><tr><th>Label</th><th>Status</th><th>What it is</th></tr></thead>
<tbody>
<tr><td data-l="Label">NQ v2, byte <code>0x11</code></td><td data-l="Status">Current</td><td data-l="What it is">Signed recipient, context <code>vernot-nq-v2</code></td></tr>
<tr><td data-l="Label">NQ v1, byte <code>0x0F</code></td><td data-l="Status">Legacy</td><td data-l="What it is">No recipient, empty context. Accepted only by policy (<code>legacy_version</code>)</td></tr>
<tr><td data-l="Label">NQ v3, byte <code>0x12</code></td><td data-l="Status">Optional</td><td data-l="What it is">Pre-hash (HashML-DSA-44, SHA-256), context <code>vernot-nq-v3</code>; key must list <code>NQ3</code></td></tr>
<tr><td data-l="Label">BQE suite <code>0x04</code></td><td data-l="Status">Optional</td><td data-l="What it is">Suite 0x03 with a pre-hash signature; key must list <code>BQE4</code></td></tr>
<tr><td data-l="Label">BQE suite <code>0x03</code></td><td data-l="Status">Current, encoder default</td><td data-l="What it is">HKDF-SHA256, recipient key_id, key commitment, padding</td></tr>
<tr><td data-l="Label">BQE suite <code>0x02</code></td><td data-l="Status">Legacy</td><td data-l="What it is">X-Wing with a SHA-256 key derivation; no recipient key_id or key commitment. Refused (<code>legacy_suite</code>) unless the verifier allows it for named peers during a migration; senders use it only when the recipient's trusted registry record lists no 0x03</td></tr>
<tr><td data-l="Label">BQE suite <code>0x01</code></td><td data-l="Status">Refused</td><td data-l="What it is">ML-KEM-768 alone (<code>legacy_suite</code>)</td></tr>
</tbody></table></div>
<p class="small">Bytes and context labels are never redefined; new versions get new bytes.</p>
<h2>Results</h2>
<p><code>verified</code>, <code>unverified</code> (J and N, which carry no signature), or the first error found:</p>
<div class="scroll"><table class="stack">
<thead><tr><th>Stage</th><th>Errors</th></tr></thead>
<tbody>
<tr><td data-l="Stage">Parse</td><td data-l="Errors"><code>signature_required</code>, <code>bad_digest</code>, <code>unknown_version</code>, <code>legacy_version</code>, <code>unknown_suite</code>, <code>legacy_suite</code>, <code>truncated</code>, <code>invalid_message</code>, <code>unknown_type</code>, <code>unknown_metadata_key</code>, <code>unknown_metadata_value</code></td></tr>
<tr><td data-l="Stage">Key</td><td data-l="Errors"><code>key_unknown</code>, <code>key_mismatch</code>, <code>key_revoked</code>, <code>key_expired</code>, <code>format_not_allowed</code></td></tr>
<tr><td data-l="Stage">Crypto</td><td data-l="Errors"><code>bad_signature</code>, <code>recipient_mismatch</code>, <code>binding_mismatch</code>, <code>decrypt_failed</code></td></tr>
<tr><td data-l="Stage">Freshness</td><td data-l="Errors"><code>bad_timestamp</code>, <code>stale</code>, <code>future</code>, <code>replay</code></td></tr>
</tbody></table></div>
<h2>Conformance</h2>
<p>Free and self declared: pass the test vectors and say "implements VERNOT 0.1". The protocol defines no badge, mark, certification or paid tier.</p>
<h2 id="ipr">Patents and licensing</h2>
<p>Implementers get any Cipher &amp; Row patent rights that cover the spec royalty free: we will not assert them against anyone who makes, uses, sells or runs an implementation of the spec, with no fee or sign-up. The pledge is irrevocable and binds anyone who later owns the patents. The pledge ends only for a party that sues claiming that Cipher &amp; Row infringes a patent by implementing the spec, or that any implementation infringes a patent; a counterclaim in a suit someone else started does not end it. The full terms are in ${SITE.repo ? `<a href="${SITE.repo}/blob/main/PATENTS.md">PATENTS.md</a>` : "<code>PATENTS.md</code>"} in the open repository, and they win if this summary differs. The spec text follows IETF Trust terms once submitted; the code is Apache-2.0.</p>${SITE.patentPending ? `
<p><b>Patent pending.</b> Cipher &amp; Row has filed a US provisional patent application covering parts of VERNOT. The royalty free, irrevocable pledge above applies to it, so a pending patent does not change what you may build.</p>` : ""}
<h2>Planned</h2>
<ul><li>Agent names proven by DNS.</li><li>Composite ML-DSA-65 + Ed25519 signatures.</li><li>Outside witnesses cosigning log checkpoints.</li></ul>
${next("/test-vectors.html", "Test vectors")}`,
};

// Conformance suite summary (cases per area), read from the suite the public repo carries.
// site/vernot/content here, site/content in the public repo.
const SUITE_URL = ["../../../conformance/suite.json", "../../conformance/suite.json"].map((p) => new URL(p, import.meta.url)).find((u) => existsSync(u));
const SUITE = JSON.parse(readFileSync(SUITE_URL, "utf8"));
const VREPO = SITE.repo || "https://github.com/cipherandrowhq/vernot-protocol";
const vfile = (f) => `<a href="${VREPO}/blob/main/test-vectors/${f}"><code>${f}</code></a>`;
const AREA_NAMES = { verify: "Verify", "merkle.inclusion": "Merkle inclusion", "merkle.consistency": "Merkle consistency", "checkpoint.verify": "Signed checkpoints", "receipt_header.parse": "Receipt header", "trail.verify": "Agent trails" };
const AREA_WHAT = {
  verify: "NQ v2, SJ1 and BQE suite 0x03 in live mode: replay, key status, recipient, freshness, tampering, framing",
  "merkle.inclusion": "RFC 9162 inclusion proofs, with wrong roots and short proofs",
  "merkle.consistency": "RFC 9162 consistency proofs, including shrinking trees",
  "checkpoint.verify": "C2SP signed notes under ML-DSA-44: right key, right origin, no edits",
  "receipt_header.parse": "The <code>Vernot-Receipt</code> HTTP header (spec 10.4.2)",
  "trail.verify": "Signed, hash chained trails: dropped, swapped, edited and cut records",
};
const SUITE_CASES = SUITE.files.reduce((n, f) => n + f.cases, 0);

export const vectors = {
  path: "test-vectors.html", side: true,
  title: "VERNOT test vectors and conformance suite",
  seoTitle: "VERNOT test vectors, must reject vectors and conformance suite",
  description: `Open VERNOT test vectors, must reject vectors and a ${SUITE_CASES} case conformance suite for ML-DSA-44 agent message signing, receipts and trails. Run it in any language.`,
  schema: ["org", "techarticle"], crumbs: [["Test vectors"]],
  body: `
<h1>Test vectors and conformance</h1>
<p class="lede">Fixed inputs with known right answers. Pass them and your code signs, checks and refuses VERNOT messages the same way every other implementation does.</p>
<p>Everything here is open source in <a href="${VREPO}">cipherandrowhq/vernot-protocol</a> (Apache 2.0). Conformance is self declared and free: there is no fee and no certification mark.</p>
<h2 id="run">Run the conformance suite</h2>
<p>One case format, one runner, any language. The suite checks behaviour: given these bytes and these settings, what a verifier decides. Your adapter reads one JSON request per line and answers one per line.</p>
<pre><code>git clone ${VREPO}
cd vernot-protocol &amp;&amp; npm ci

npm run conformance            # TypeScript reference
pip install -e kit/vernot-py
npm run conformance:py         # Python SDK

node conformance/run.mjs -- &lt;command that starts your adapter&gt;
node conformance/run.mjs --json report.json -- &lt;command&gt;</code></pre>
<p class="small">The runner needs Node 20 or newer; the adapter can be in any language. How to write one: <a href="${VREPO}/blob/main/conformance/README.md">conformance/README.md</a> and <a href="/blog/vernot-conformance-suite-test-your-implementation.html">the conformance suite post</a>.</p>
<div class="scroll"><table>
<thead><tr><th>Area</th><th>Cases</th><th>What a case checks</th></tr></thead>
<tbody>
${SUITE.files.map((f) => `<tr><td><a href="${VREPO}/blob/main/conformance/vectors/${f.file}">${AREA_NAMES[f.op] ?? f.op}</a><br><span class="small">${f.level}</span></td><td>${f.cases}</td><td>${AREA_WHAT[f.op] ?? ""}</td></tr>`).join("\n")}
</tbody></table></div>
<p>A conformance claim for a version means every required area passes; recommended areas may answer <code>unsupported</code>. These cases were made for protocol ${SUITE.protocol_version}, and every expected failure is a spec Section 14 <a href="/errors.html">error code</a>. <code>suite.json</code> pins each file's SHA-256, so a changed case is caught.</p>
<h2 id="files">Wire format vectors</h2>
<p>The byte level reference: messages from published seeds, the keys to check them, and the result each must give.</p>
<div class="scroll"><table>
<thead><tr><th>File</th><th>What it checks</th></tr></thead>
<tbody>
<tr><td>${vfile("vernot-core.json")}</td><td>VERNOT-N bytes and VERNOT-J <code>digest_v1</code> checksums, NQ v2 and BQE suite 0x03 messages, and tampered copies</td></tr>
<tr><td>${vfile("vernot-sj-nq4.json")}</td><td>Canonical J, SJ1 (readable signed JSON) and NQ4 (hybrid ML-DSA-44 + Ed25519)</td></tr>
<tr><td>${vfile("xwing-kem-11.json")}</td><td>X-Wing (X25519 + ML-KEM-768) draft 11 vectors</td></tr>
<tr><td>${vfile("vernot-prehash.json")}</td><td>HashML-DSA-44 known answer, NQ v3 and suite 0x04; only if you offer pre-hash</td></tr>
<tr><td>${vfile("vernot-mcp-meta.json")}</td><td>Signed <code>_meta</code> on an MCP <code>tools/call</code> (spec 6.4)</td></tr>
<tr><td>${vfile("vernot-batch-stream.json")}</td><td>Signed batches and streams (spec 8.6, 8.7)</td></tr>
<tr><td>${vfile("vernot-gaps.json")}</td><td>Points a build from the spec had to guess: JSON canonical numbers and objects, decode error precedence, envelope wire</td></tr>
<tr><td>${vfile("vernot-blind.json")}</td><td>Blind stamp requests (spec 10.4.1, draft)</td></tr>
<tr><td>${vfile("vernot-stream-stamp.json")}</td><td>Stamping one message of a batch or stream (spec 10.4.4, draft)</td></tr>
</tbody></table></div>
<h2 id="must-reject">Must reject vectors</h2>
<p>Every rule that says a verifier refuses something has a vector that breaks it. The answer must be the listed error code, not just "invalid".</p>
<div class="scroll"><table>
<thead><tr><th>File</th><th>What must be refused</th></tr></thead>
<tbody>
<tr><td>${vfile("vernot-negative.json")}</td><td>Framing, version and suite dispatch, unknown types and metadata, key status (unknown, revoked, expired), bad signatures, wrong recipient, stale and future times, replays; plus boundary cases that must pass</td></tr>
<tr><td>${vfile("vernot-blind-negative.json")}</td><td>Blind stamp requests and wires that must fail the stamp check, salted digests, receipt key rotation</td></tr>
<tr><td>${vfile("composite-small-order.json")}</td><td>A hybrid signature whose Ed25519 key is small order: <code>bad_signature</code></td></tr>
</tbody></table></div>
<h2 id="rules">How to run a vector</h2>
<ul>
<li>Set the verifier clock to the time the vector gives and start with an empty replay store.</li>
<li>Signing is hedged, so signatures are checked by verifying, not by matching bytes. J checksums and N byte strings must match exactly.</li>
<li>Each signing seed is its ASCII label, zero padded to the 32 byte FIPS 204 seed. Seeds are public: never use vector keys for anything real.</li>
</ul>
<pre><code>// excerpt from vernot-core.json
{ "keys": {
    "signer_seed_ascii": "vernot test signer key 1",
    "signer_public_key_b64": "89x1tWMHgphH6bq1mmEF…" } }</code></pre>
${next("/sdks.html", "SDKs and MCP")}`,
};

export const sdks = {
  path: "sdks.html", side: true,
  title: "SDKs and MCP server · VERNOT",
  seoTitle: "VERNOT SDKs and MCP server: post quantum signatures for AI agents",
  description: "VERNOT SDKs for TypeScript and Python and the MCP server: post quantum signatures for AI agents, signed MCP tool calls and A2A message signing, plus encryption.",
  schema: ["org", "webpage"], crumbs: [["SDKs and MCP"]],
  body: `
<h1>SDKs and MCP</h1>
<p class="lede">Two SDKs, TypeScript and Python, with the same features and the same wire: a Python agent and a TypeScript agent verify each other. Plus an MCP server for any MCP client. ${SITE.launch ? `All three are open source.` : `All three open at launch.`}</p>
<nav class="toc" aria-label="On this page"><a href="#typescript">TypeScript</a><a href="#python">Python</a><a href="#mcp">MCP server</a><a href="#features">What each includes</a><a href="#claude-agents">Claude Managed Agents</a></nav>
<h2 id="typescript">TypeScript ${soon}</h2>
<pre><code>npm install @vernotprotocol/sdk</code></pre><p class="small">Node 20.19 and later.</p>
<pre><code>import { createIdentity, publicRecord, vernot } from "@vernotprotocol/sdk";

// or createIdentity({ hybrid: true })
const me = await createIdentity();
const v = vernot({ identity: me, peers: [dockAgent] });

const envelope = await v.sign(message, dockAgent.key_id);
const r = await v.verify(incoming, { from: dockAgent.key_id });
// r.verified, r.rejectReason</code></pre>
<p>Step by step: <a href="/quickstart.html">Quickstart</a>.</p>
<h2 id="python">Python ${soon}</h2>
<pre><code>pip install vernot
pip install "vernot[mcp]"   # MCP wrapper
pip install "vernot[a2a]"   # A2A wrapper</code></pre><p class="small">Python 3.10 and later.</p>
<pre><code>from vernot import Vernot, create_identity, public_record

me = create_identity()  # or hybrid=True
v = Vernot(me, [dock_agent])

envelope = v.sign(message, dock_agent.key_id)
r = v.verify(incoming, from_=dock_agent.key_id)
# r.verified, r.reject_reason</code></pre>
<h2 id="mcp">MCP server ${soon}</h2>
<pre><code>claude mcp add vernot -- npx -y @vernotprotocol/mcp</code></pre>
<div class="scroll"><table>
<thead><tr><th>Tool</th><th>What it does</th></tr></thead>
<tbody>
<tr><td><code>vernot_check</code></td><td>Checks a message against the spec's rules before signing.</td></tr>
<tr><td><code>vernot_sign</code></td><td>Signs for one recipient with ML-DSA-44 (NQ v2). Returns the wire and your public key.</td></tr>
<tr><td><code>vernot_encrypt</code></td><td>Signs, then encrypts to one recipient (X-Wing and AES-256-GCM).</td></tr>
<tr><td><code>vernot_verify</code></td><td>Verifies and decrypts. Refuses tampered, stale or replayed messages and returns nothing from them.</td></tr>
</tbody></table></div>
<p>Your public keys are the resource <code>vernot://keys/public</code>. Keys are made on first use in <code>~/.vernot/keys.json</code> and never leave the machine; no tool makes a network call. Today <code>vernot_verify</code> trusts the sender key you pass it, so get that key from a source you trust.</p>
<p class="small">This server lets an assistant sign and check messages. To sign every call between your own MCP client and server, use <code>withVernot</code> from an SDK instead.</p>
<h2 id="features">What each includes</h2>
<div class="scroll"><table>
<thead><tr><th>Feature</th><th>TypeScript</th><th>Python</th></tr></thead>
<tbody>
<tr><td>Sign and verify (ML-DSA-44, or hybrid ML-DSA-44 + Ed25519)</td><td>Yes</td><td>Yes</td></tr>
<tr><td>Encrypt to one recipient (BQE, X-Wing)</td><td>Yes</td><td>Yes</td></tr>
<tr><td>Readable signed JSON for logs and debugging (<code>format: "json"</code>)</td><td>Yes</td><td>Yes</td></tr>
<tr><td>MCP client and server wrapper, one line</td><td><code>withVernot</code></td><td><code>with_vernot</code></td></tr>
<tr><td>A2A client and server wrapper, streaming signed event by event</td><td><code>vernotFetch</code>, <code>withVernotA2A</code></td><td><code>VernotA2ATransport</code>, <code>VernotA2AMiddleware</code></td></tr>
<tr><td>Stamp client that queues during an outage and retries</td><td><code>Stamper</code></td><td><code>Stamper</code></td></tr>
<tr><td>SPIFFE check: the mTLS workload and the signing key must match</td><td><code>checkSpiffeCaller</code></td><td><code>check_spiffe_caller</code></td></tr>
<tr><td>Verified owners: a domain lists its keys at <code>/.well-known/vernot-keys.json</code></td><td><code>OwnerDomainChecker</code></td><td><code>OwnerDomainChecker</code></td></tr>
</tbody></table></div>
<h2 id="more">More tools</h2>
<div class="scroll"><table>
<thead><tr><th>Tool</th><th>Status</th></tr></thead>
<tbody>
<tr><td>Web <a href="/verify.html">verifier</a>: verify a signed message or receipt in your browser</td><td>${live}</td></tr>
<tr><td><a href="/blog/sign-ai-agent-messages-ml-dsa.html">ML-DSA tutorial</a> with <code>@noble/post-quantum</code></td><td>${live}</td></tr>
<tr><td><a href="/signed-webhooks.html">Signed webhook</a> senders and verifiers for Node, Python and Go</td><td>${live}</td></tr>
<tr><td>x402 <code>request-receipt</code> extension (draft): the agent signs the request it pays for, the server signs what it delivered</td><td>${planned}</td></tr>
<tr><td>A <a href="/blog/vernot-conformance-suite-test-your-implementation.html">conformance suite</a> you run against your own implementation</td><td>${live}</td></tr>
</tbody></table></div>
<h2 id="claude-agents">Claude Managed Agents</h2>
<p>Give the agent a custom tool, and have your own code call the MCP server through <code>withVernot</code>. The agent then sees only results that verified. Pointing the agent's MCP server setting straight at a URL works, but nothing on that path is signed or checked.</p>
<h2>For AI coding assistants</h2>
<p><a href="/llms.txt">llms.txt</a> summarizes the protocol and <a href="/llms-full.txt">llms-full.txt</a> holds every page as plain text.</p>
${next("/security.html", "Security")}`,
};

export const security = {
  path: "security.html", side: true,
  title: "VERNOT security: threat model and limits",
  description: "What VERNOT's quantum safe signatures protect against, what they don't (non repudiation covers only what a key signed), its audit status, and how to report a vulnerability.",
  schema: ["org", "techarticle"], crumbs: [["Security"]],
  body: `
<h1>Security</h1>
<p class="lede">What VERNOT protects against, what it does not, and how it has been tested so far. Read “Does not protect against” before you rely on it.</p>
<h2>Protects against</h2>
<ul><li>Forged or altered messages, including by a future quantum computer, as long as ML-DSA-44 holds.</li><li>Replays inside the freshness window; anything older fails as stale.</li><li>Reading encrypted messages later (harvest now, decrypt later), as long as either half of X-Wing holds.</li><li>Signature stripping: a verifier refuses unsigned J and N unless its policy accepts unverified input.</li><li>Forwarding to another receiver: the recipient key_id is signed (NQ v2, BQE 0x03; not BQE 0x02).</li><li>Signer substitution on BQE 0x03: both key_ids are bound into the key derivation, so signing again breaks decryption.</li><li>Suite downgrade: the suite byte is signed, and BQE 0x02 is refused unless a verifier allows it for named peers.</li><li>Cross protocol signature reuse: NQ v2 and BQE sign under their own ML-DSA contexts.</li></ul>
<h2>Does not protect against</h2>
<ul><li>A stolen key. Keep keys in a secret store and revoke on any doubt.</li><li>A false message. A signature proves who, not truth.</li><li>Unlisted attachments. Only files whose SHA-256 is in the signed <code>metadata.attachments</code> are authenticated.</li><li>Side channels: <code>@noble/post-quantum</code> makes no constant time or side channel guarantees in JavaScript.</li><li>A bad key source. Key discovery over MCP or A2A is a hint, not trust; confirm keys from a trusted registry, a pinned key or a signed Agent Card.</li><li>Group delivery. Each signed or encrypted message names one recipient; send one message per recipient.</li><li>Deniability: there is none. Signed messages can be shown to third parties, and a BQE recipient can prove one message's content by disclosing its key.</li><li>Metadata privacy. Over MCP the tool name stays in clear in <code>params</code>. In BQE the type, confidence, both key_ids, size (padded to a multiple of 256 B) and header <code>sent_at</code> (the time freshness checks use) are in clear and signed; id, content, metadata and timestamp are encrypted.</li></ul>
<h2>Receivers must</h2>
<ul><li>Look up keys by <code>key_id</code> from a trusted source, never from the message.</li><li>Fail closed: refuse when the replay store or the registry is unreachable.</li><li>Check the recipient, and hash every attachment they use against the signed entry.</li><li>Act only on a verified live result; an archive result is historical. For queues, raise the window (at most 24 hours) with a durable seen-set, or have senders sign again on delivery.</li></ul>
<h2 id="hybrid">Why isn't the signature hybrid by default?</h2>
<p>By default VERNOT signs with ML-DSA-44 alone to keep messages small, so a break of ML-DSA would leave no fallback signature. For a fallback, choose the optional hybrid, ML-DSA-44 with Ed25519 (spec 8.5): it holds while either one is unbroken, and each signature is 64 bytes larger. Long term proof rests on a trusted receipt time, and attestations (ML-DSA too) must be attested again under a new scheme before any break. Encryption is always hybrid, because a recorded ciphertext must stay secret for years.</p>
<h2 id="crypto-agility">Crypto-agility and post-quantum roadmap</h2>
<p>Every signed VERNOT message names its algorithm in its version byte, and every key record names its key's algorithm, so a new algorithm is added beside the old ones and old messages keep verifying. The identifiers have been frozen since 0.2.0: a later version only adds (spec 18). <a href="/blog/crypto-agility-post-quantum-roadmap.html">The longer version</a>.</p>
<table><thead><tr><th>Today</th><th>Roadmap (not built)</th></tr></thead><tbody>
<tr><td>ML-DSA-44 by default; optional ML-DSA-65 and ML-DSA-87 keys (spec 8.8)</td><td>ML-DSA-65 plus Ed25519 composite (planned in spec 18)</td></tr>
<tr><td>Optional ML-DSA-44 plus Ed25519 pair (spec 8.5)</td><td></td></tr>
<tr><td>Optional SLH-DSA-SHAKE-128f key (FIPS 205, spec 8.9) in the TypeScript and Python SDKs since 0.4.0: a hash-based backup, category 1, 17,088-byte signatures</td><td>SLH-DSA in the hosted registry, receipts and the browser checker; dual-signed log checkpoints</td></tr>
<tr><td>Encryption with X-Wing (X25519 with ML-KEM-768)</td><td>ML-KEM-1024 option</td></tr>
<tr><td>Merkle receipt log with signed checkpoints, anchored hourly to public timestamp services</td><td>Re-attesting old receipts under a new scheme before any break</td></tr>
<tr><td>AWS KMS signing for ML-DSA-44 in the SDK; Cloud's own keys sit in AWS KMS</td><td></td></tr>
<tr><td>Passes NIST ACVP test vectors (demo server)</td><td>A FIPS 140-3 validated module. None today.</td></tr>
</tbody></table>
<p>Roadmap items have no dates; they are added when a customer's policy asks for them. SLH-DSA is a different bet, not a stronger one: if lattice cryptography fell, every ML-DSA level would fall with it and SLH-DSA would not. A signature made before a break counts only with a receipt that fixes when it was made. VERNOT signs the messages your agents send; it does not make a company quantum safe.</p>
<h2>Status</h2>
<p>Not audited by an outside firm. We run internal blind reviews modelled on an outside audit, and one is in progress; they are not an outside audit. The reference code uses <code>@noble/post-quantum</code>, which has not had an independent audit and is not a FIPS 140-3 validated module. VERNOT uses ML-DSA-44 and ML-KEM-768, so it is not CNSA 2.0 compliant.</p>
<h2 id="evidence">Checks you can run yourself</h2>
<p>Everything here points at a public source, so you do not have to take our word for it. None of it is an outside audit.</p>
<table><thead><tr><th>Check</th><th>Where it stands</th><th>See it</th></tr></thead><tbody>
<tr><td>OpenSSF Scorecard</td><td>7.3 out of 10 on 21 December 2026, rerun weekly. The low marks are code review (two maintainers, no required second approver), project age and branch protection, which we are tightening.</td><td><a href="https://scorecard.dev/viewer/?uri=github.com/cipherandrowhq/vernot-protocol">Live score</a></td></tr>
<tr><td>OpenSSF Best Practices badge</td><td>Passing level, earned on 21 December 2026. It is a self-assessment: we answered the questionnaire ourselves and the answers link to public evidence. It is not an outside review.</td><td><a href="https://www.bestpractices.dev/projects/18455">Badge page</a></td></tr>
<tr><td>Code scanning</td><td>CodeQL runs on every pull request and weekly. Alerts were reviewed on 21 December 2026: the real ones are fixed and the rest are dismissed with a written reason.</td><td><a href="https://github.com/cipherandrowhq/vernot-protocol/security/code-scanning">Security tab</a></td></tr>
<tr><td>Signed release files</td><td>From the next release, each GitHub release carries its source archive and a SHA256SUMS file signed with Sigstore (keyless, tied to the release workflow). Check one with <code>cosign verify-blob</code>; the command is in RELEASING.md. Packages on npm already carry build provenance.</td><td><a href="https://github.com/cipherandrowhq/vernot-protocol/blob/main/RELEASING.md">RELEASING.md</a></td></tr>
<tr><td>Threat model and audit scope</td><td>What we defend against, the assumptions, and the scope we would hand an outside auditor. An outside audit has been requested; none has happened.</td><td><a href="https://github.com/cipherandrowhq/vernot-protocol/tree/main/docs/vernot/security">Security pack</a></td></tr>
<tr><td>NIST test vectors</td><td>Passes NIST ACVP test vectors (demo server). Informal; not a CAVP certificate or a FIPS 140-3 module.</td><td><a href="#testing">How we test it</a></td></tr>
<tr><td>Reporting</td><td>Private reporting on GitHub or by email, a reply within 3 working days, a fix within 90. No cash bounty at present; reporters are credited if they wish.</td><td><a href="/.well-known/security.txt">security.txt</a></td></tr>
</tbody></table>
<h2 id="testing">How we test it</h2>
<ul><li>NIST ACVP known answer tests for ML-DSA-44 and ML-KEM-768, from NIST's published vectors. This is not a NIST validation: no CAVP certificate, no FIPS 140-3 module.</li><li>NIST's free ACVP demo server graded our live answers on 8 December 2026: 16 of 16 test sets passed (ML-DSA-44, ML-KEM-768, SHA-256/384/512, HMAC-SHA256, Ed25519, ECDSA P-256/384/521 and AES-GCM, the WebCrypto ones computed in the Workers runtime). Demo results are informal: not a CAVP certificate.</li><li>Wycheproof vectors for ML-KEM-768, ML-DSA-44, X25519, AES-GCM, HKDF-SHA256 and Ed25519.</li><li>The X-Wing draft-11 vectors, and 76 negative vectors for the spec's must-reject rules.</li><li>Tamarin models of replay, downgrade, recipient binding and hybrid secrecy (all lemmas hold; deliberately broken models fail, as they should). Proofs v2 cover NQ v1, v2 and v3 and BQE suites 0x02, 0x03 and 0x04. These are symbolic models, not proofs of the code.</li><li>Fuzzing with fixed seeds (<code>npm run harness:fuzz</code>): decoders on random bytes and the verifier on mutated wires, 500 to 3,000 cases per target by default.</li></ul>
<p>Fixed after our own reviews: small order Ed25519 keys are refused, and a carried BQE sender key must match the resolved key. Revoked API and agent keys stop working at once, and a registry outage refuses messages rather than allowing them.</p>
<h2>Report a vulnerability</h2>
<p><a href="mailto:${SITE.security}">${SITE.security}</a>. Please don't open a public issue.</p>
${next("/faq.html", "FAQ")}`,
};

// Hosted service and pricing moved to the Cipher & Row site (site/cipherandrow), 4 Dec 2026.

const PROTO = FAQ.filter(f => f.group !== "Pricing");
const GROUPS = [...new Set(PROTO.map(f => f.group))];
const gid = g => g.toLowerCase().replace(/\W+/g, "-");
export const faqPage = {
  path: "faq.html", side: true,
  title: "VERNOT FAQ: quantum safe messaging for AI agents",
  description: "Answers about VERNOT: quantum safe signing, ML-DSA, audit trails and non repudiation for AI agents, MCP security, human approvals, the hosted stamp and CNSA 2.0.",
  schema: ["org", "faq"], faq: PROTO, crumbs: [["FAQ"]],
  body: `
<h1>FAQ</h1>
<p class="lede">Short answers, grouped by topic. Each question links to itself so you can share it.</p>
<nav class="toc" aria-label="Sections">${GROUPS.map(g => `<a href="#${gid(g)}">${g}</a>`).join("")}</nav>
${GROUPS.map(g => `<h2 id="${gid(g)}">${g}</h2>${faqBlock(PROTO.filter(f => f.group === g), { open: true })}`).join("")}
<p class="small" style="margin-top:28px">The protocol is free. For the optional hosted stamp and its pricing, see <a href="/hosted.html">Hosted</a>.</p>`,
};

// Docs sidebar, in reading order.
import { kitsPage } from "./kits.mjs";
import { PAGES_070 } from "./sdk-070.mjs";
export const SIDE = [
  ["Get started", [["/index.html", "Overview"], ...(SITE.v020 ? [["/whats-new.html", "What's new"]] : []), ["/quickstart.html", "Quickstart"], ["/agent-setup.html", "Set up with your agent"], ["/bring-your-own-stack.html", "Bring your own stack"], ["/how-to-use.html", "How to use"], ["/how-it-works.html", "How it works"], ["/capabilities.html", "Everything VERNOT does"], ["/handoff-chains.html", "Signed handoff chains"], ["/delegation.html", "Delegation"]]],
  ["Protocol", [["/spec.html", "Specification"], ["/keys.html", "How keys are found"], ...(SITE.v070 ? [["/key-custody.html", "Key custody"], ["/cnsa-2-0.html", "CNSA 2.0"]] : []), ["/test-vectors.html", "Test vectors"], ["/format-comparison.html", "Format comparison"], ["/standards.html", "Built on standards"], ["/security.html", "Security"]]],
  ["Tools", [["/playground.html", "Playground"], ["/verify.html", "Verify"], ["/receipts.html", "Receipt viewer"], ["/sdks.html", "SDKs and MCP"], ["/vercel-ai-sdk.html", "Vercel AI SDK"], ["/langchain.html", "LangChain and LangGraph"], ["/crewai.html", "CrewAI"], ["/llamaindex.html", "LlamaIndex"], ["/claude-opentelemetry.html", "Claude and OpenTelemetry"], ["/integrations.html", "Integrations"], ...(SITE.v060 ? [["/kits.html", "Signing kits"]] : []), ...(process.env.TWILIO_PAGE === "1" ? [["/twilio.html", "Twilio voice agents"]] : []), ...(RECORDS_ON ? [["/records.html", "Stamp any record"]] : []), ...(SITE.v070 ? [["/proof-package.html", "Proof packages"], ["/audit-exports.html", "Audit exports"], ["/file-timestamps.html", "File timestamps"], ["/several-approvers.html", "Several approvers"]] : []), ...(EMAIL_ON ? [["/email.html", "Email agents"]] : []), ...(PIPECAT_ON ? [["/pipecat.html", "Pipecat voice agents"]] : []), ...(REALTIME_ON ? [["/openai-realtime.html", "OpenAI Realtime voice agents"]] : []), ["/high-volume.html", "High volume"], ["/benchmarks.html", "Benchmarks"], ["/signed-webhooks.html", "Signed webhooks"], ["/errors.html", "Error codes"], ...(SITE.features ? [["/gateway.html", "Self-hosted gateway"]] : [])]],
  ["Learn", [["/quickstarts.html", "60-second quickstarts"], ...(SITE.v070Grok ? [["/grok.html", "Grok (xAI API)"]] : []), ["/industries.html", "Examples by industry"], ["/use-cases.html", "Use cases"], ["/robots.html", "Robots"], ...(SITE.v060 ? [["/field-systems.html", "Robots, drones and field systems"]] : []), ...(SITE.v060 ? [["/drone-flight-log.html", "Signed drone flight log"]] : []), [`${SITE.cloud}/how-vernot-compares.html`, "How VERNOT compares"], ["/help.html", "Help center"], ["/faq.html", "FAQ"], ["/blog/index.html", "Blog"]]],
  ["Ecosystem", [["/extensions.html", "Extensions"], ["/community.html", "Community"], ["/press.html", "Press"], ...(SITE.repo ? [[SITE.repo, "Source on GitHub"]] : []), [SITE.cloud + "/", "VERNOT Cloud (hosted)"], ...(SITE.status ? [[SITE.status + "/", "System status"]] : [])]],
];

export const PAGES = [home, quickstart, quickstartsHub, quickstartMcp, ...(SITE.v060 ? [quickstartVoice, quickstartDrone] : []), agentSetup, byos, howToUse, how, capabilities, delegationGuide, spec, vectors, keysPage, compare, standards, sdks, vercelAiSdk, langchainPage, crewaiPage, llamaindexPage, claudePage, claudeOtel, integrations, ...(SITE.v060 ? [kitsPage] : []), ...(process.env.TWILIO_PAGE === "1" ? [twilioGuide] : []), ...(RECORDS_ON ? [recordsGuide] : []), ...(EMAIL_ON ? [emailGuide] : []), ...(PIPECAT_ON ? [pipecatPage] : []), ...(REALTIME_ON ? [realtimePage] : []), security, faqPage, help, usecases, industries, handoffs, checker, playground, highVolume, benchmarks, robots, ...(SITE.v060 ? [droneFlightLog] : []), ...(SITE.v060 ? [fieldSystems] : []), ...(SITE.v070Grok ? [grokPage] : []), ...PAGES_070, webhooks, errorsPage, extensions, community, press, receipts, ...(receiptLinkPage ? [receiptLinkPage] : []), ...(SITE.features ? [gateway] : []), ...(SITE.v020 ? [whatsNew] : [])];
