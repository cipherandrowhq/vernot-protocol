// What's new: 0.4.0 on top, then 0.3.0, then every 0.2.0 feature, for people and crawlers.
// Built only with SITE.v020 (VERNOT_V020=1, set with the 0.2.0 release and its translation round).
// Each item also needs its source on main; Cloud items carry their own flags. Facts from the code, not plans.
import { existsSync } from "node:fs";
import { SITE } from "./site.mjs";
import { POSTS } from "./posts.mjs";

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
  ["No storage ceiling on the receipt log",
    "Older entries move to object storage, and older index rows to archives encrypted with a key per company. Erasing an account drops its key.",
    post("vernot-cloud-receipt-log-no-storage-limit")],
  ["Hourly outside anchoring",
    "The log is anchored every hour to outside timestamp services, so a stamp's time does not rest on our clock alone.",
    post("receipt-log-anchored-hourly-outside-timestamps")],
].filter(Boolean).filter(([h]) => h !== "Hourly outside anchoring" || SITE.anchoring);

const list = items => items.map(([h, p, l]) => `<h3>${h}</h3>\n<p>${p}${l}</p>`).join("\n");

export const whatsNew = {
  path: "whats-new.html",
  title: SITE.v070 ? "What's new in VERNOT: 0.7.0, 0.6.0 and earlier releases" : "What's new in VERNOT: 0.6.0, 0.5.0 and earlier releases",
  description: "VERNOT 0.6.0 added signing for calls, files and more. 0.5.0 added grant revocation, use limits and signed acceptance. 0.4.0 added record stamping, OpenTelemetry links, coding agent trails and receipt links. Earlier: batch stamping and witnesses in 0.3.0, approvals and provenance in 0.2.0.",
  schema: ["org", "techarticle"],
  crumbs: [["What's new"]],
  body: `<section class="band"><div class="wrap read">
__CRUMBS__
<h1>What's new in VERNOT</h1>
<p class="lede">The latest release is ${SITE.v070 ? "0.7.0. Below it are 0.6.0, 0.5.0," : "0.6.0. Below it are 0.5.0,"} 0.4.0, 0.3.0 and the 0.2.0 features: proof of who approved an action and which model took it, a viewer anyone can read, and wrappers for the frameworks you already use.</p>
${SITE.v070 ? `<h2>Latest: 0.7.0</h2>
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
` : ""}<h2>${SITE.v070 ? "Previous release" : "Latest"}: 0.6.0 (21 December 2026)</h2>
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
