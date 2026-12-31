// Posts of 17 Dec 2026. Each claim follows the code it names:
//   Claude SDK       src/vernot/wrap/anthropic.ts, kit/vernot-py/vernot/anthropic.py and their tests (real SDK tool runners, mocked API)
//   OTel link        src/vernot/otel.ts, kit/vernot-py/vernot/otel.py, src/vernot/pro/gateway.ts (approval hold span), content/claude-otel.mjs
//   Custody modes    site/cipherandrow/content/custody.mjs and the files it links (receipts/blind.ts, stampQueue.ts, bqeSuite3.ts)
//   Receipt log      src/vernot/receipts/{merkle,checkpoint,log,anchor,witness}.ts, docs/vernot/VERIFY-WITHOUT-CLOUD.md, docs/launch/LIVE-TODAY.md
//   Test vectors     test-vectors/vernot-blind.json, vernot-blind-negative.json, from-spec/README.md, content/pages.mjs (vectors page)
//   Snapshot         kit/vernot-sdk/bin/snapshot.ts, src/vernot/receipts/offlineVerify.ts, kit/vernot-py/vernot/offline_verify.py, spec 12.4.1
//   Control map      site/cipherandrow/content/controlmap.mjs and test/control-map.nodetest.mjs there
//   Gateway pilot    kit/vernot-gateway/PILOT.md, README.md (Limits, single file build); shared state and rollback routes are the agent controls build
// The code blocks were run against the source on 17 Dec 2026.
import { SITE, PRICE, esc } from "./site.mjs";

const d = SITE.postDate;
const pre = s => `<pre><code>${esc(s)}</code></pre>`;
const post = (slug, label) => `<a href="/blog/${slug}.html">${label}</a>`;
// Agent controls (paid gateway build): its sentences follow the same switches as the guide page.
const CONTROLS = SITE.agentControls && SITE.features;
const n = x => x.toLocaleString("en-US");

// The design partner call to action every post ends with. Pilot terms follow cipherandrow.com/integration-review.html#pilots.
const PILOT = `<h2>Work with us</h2>
<p>Building agents in payments, freight or healthcare? We are taking a few design partners. The pilot integration review is free for our first ${PRICE.pilots} design partners (usually $${n(PRICE.review)}), in return for feedback and a short quote. <a href="${SITE.cloud}/integration-review.html#pilots">Apply for a pilot</a>.</p>`;

const IN_040 = `<p class="note">These helpers are in the TypeScript and Python SDKs on npm and PyPI since 0.4.0.</p>`;
const IN_040_PY = `<p class="note">This is in the Python package on PyPI since 0.4.0, and the TypeScript SDK has it too.</p>`;

// ---------- 1. Observability traces vs signed receipts ----------

const OTEL_TS = `import { trace } from "@opentelemetry/api";
import {
  loadOrCreateIdentity, publicRecord, vernot, newMessage,
  Stamper, readTraceContext, traceMetadata, stampTraced,
} from "@vernotprotocol/sdk";

const me = await loadOrCreateIdentity();
const v = vernot({ identity: me, peers: [publicRecord(me)] });
const stamper = new Stamper({
  apiUrl: "https://api.vernot.dev",
  apiKey: process.env.VERNOT_API_KEY!,
  signerPublicKey: me.publicKey, // blind stamps, the default
});

await trace.getTracer("billing-agent").startActiveSpan("refund", async (span) => {
  const t = await readTraceContext(); // this span, else TRACEPARENT
  const msg = newMessage("tool_call", JSON.stringify({ tool: "refund", id: "A-1182" }), {
    metadata: traceMetadata(t), // vernot.trace_id and vernot.span_id, inside the signature
  });
  const env = await v.sign(msg, me.keyId);
  await stampTraced(stamper, env, { trace: t, decision: "allowed" }); // vernot.receipt_id lands on the span
  span.end();
});`;

const OTEL_PY = `import json, os
from vernot import Vernot, Stamper, load_or_create_identity, new_message, public_record
from vernot.otel import read_trace_context, trace_metadata, stamp_traced

me = load_or_create_identity()
v = Vernot(me, [public_record(me)])
stamper = Stamper("https://api.vernot.dev", os.environ["VERNOT_API_KEY"],
                  signer_public_key=me.public_key)  # blind stamps (default)

t = read_trace_context()  # the current span, else TRACEPARENT
msg = new_message("tool_call", json.dumps({"tool": "refund", "order": "A-1182"}),
                  metadata=trace_metadata(t))
env = v.sign(msg, me.key_id)
out = stamp_traced(stamper, env, trace=t, decision="allowed")`;

const OTEL_ROWS = [
  ["Who writes it", "Your own services and the Claude Code exporter, sent to your collector", "The agent's ML-DSA-44 key signs each message; VERNOT Cloud countersigns the stamp"],
  ["Can the other company check it alone?", "No. They see an export and must trust it", "Yes, offline, with public keys and the files you send"],
  ["If someone edits or deletes a record", "Nothing in a span shows it", "A changed message fails its signature, and its receipt stays in a log with signed checkpoints"],
  ["Time", "Your hosts' clocks", `The time VERNOT Cloud first saw the message${SITE.anchoring ? ", with hourly outside anchors" : ""}`],
  ["Tool arguments", "Left out of Claude Code spans unless <code>OTEL_LOG_TOOL_DETAILS=1</code>", "A blind stamp sends a key id, a 64 byte digest and the signature, never the arguments"],
];

const OTEL_POST = {
  slug: "ai-agent-observability-logs-dispute-signed-receipts",
  title: "Why your AI agent's observability logs won't hold up in a dispute",
  seoTitle: "AI agent observability vs signed receipts for disputes",
  description: "Traces help you debug. In a dispute the other company needs a record it can check. How signed VERNOT receipts sit beside Claude OpenTelemetry traces.",
  summary: "A trace is your own record. In a dispute the other company needs something it can check without trusting you.",
  date: d,
  tldr: `<p>Observability tools such as LangSmith, Langfuse and Datadog are built for debugging. They hold traces in a store one company runs, and nothing in a span lets an outsider tell whether it was edited or dropped. In a dispute that is your word against theirs. VERNOT signs each agent message with the agent's ML-DSA-44 key and can stamp it into a Merkle log with signed checkpoints. New SDK helpers put the trace id inside the signed message and the receipt id back on the span, so you keep your tracing tools and gain a record the other company can check.</p>
<div class="scroll"><table>
<thead><tr><th></th><th>Claude + OpenTelemetry</th><th>VERNOT</th></tr></thead>
<tbody>
${OTEL_ROWS.map(([a, b, c]) => `<tr><th scope="row">${a}</th><td>${b}</td><td>${c}</td></tr>`).join("\n")}
</tbody></table></div>`,
  faq: [
    ["Do I have to replace LangSmith, Langfuse or Datadog?", "No. Keep them for debugging. VERNOT adds a signed record next to the trace, and the trace id inside that record links the two."],
    ["Do the trace ids reach VERNOT Cloud?", "Not with blind stamps, the default: only a key id, a 64 byte digest and the signature leave. stampTraced refuses a full stamp of a message that carries trace ids unless you set allowTraceIdsToCloud (Python allow_trace_ids_to_cloud=True)."],
    ["Do Claude Code hooks get TRACEPARENT?", "Claude Code documents TRACEPARENT for Bash and PowerShell commands, not for hooks. The reliable link from a hook is tool_use_id, which is also on Claude's own tool span. The VERNOT hook daemon signs it into each trail record."],
    ["Is a span with vernot.receipt_id proof?", "No. The span only points at the receipt. The receipt, checked against public keys, is the proof."],
    ["Can I use this today?", "Yes. The helpers are in VERNOT 0.4.0 on npm and PyPI."],
  ],
  body: `
<h2>What a trace is good for, and where it stops</h2>
<p>A trace answers "what ran, in what order, and how long did it take". That is the right question while you debug. A dispute asks a different one: "what did your agent send us, and when". Your trace store cannot answer that for the other side, because they have no way to check it. Its admins can delete spans, retention rules drop old ones, and a span carries no signature.</p>
<p>A signed message works the other way round. The agent's key signs it before it leaves. Anyone with the public key can check it later, and any change breaks the signature. A stamp adds the time VERNOT Cloud first saw it and a place in a receipt log whose checkpoints are signed. See ${post("what-a-vernot-stamp-proves-and-what-it-does-not", "what a stamp proves, and what it does not")}.</p>

<h2>Link the two</h2>
<p><code>readTraceContext</code> reads the active OpenTelemetry span, else a <code>traceparent</code> you pass in, else the <code>TRACEPARENT</code> variable. <code>traceMetadata</code> puts <code>vernot.trace_id</code> and <code>vernot.span_id</code> into the message metadata, which the signature covers. <code>stampTraced</code> stamps the message and sets <code>vernot.receipt_id</code>, <code>vernot.stamp_hash</code> and <code>vernot.stamp_status</code> on the span. <code>@opentelemetry/api</code> is optional: without it the helpers fall back to <code>TRACEPARENT</code> and never break signing.</p>
${IN_040}
<h3>TypeScript</h3>
${pre(OTEL_TS)}
<h3>Python</h3>
${pre(OTEL_PY)}

<h2>Claude Code and the Agent SDK</h2>
<ul>
<li>With Claude Code tracing on (beta, off by default), Bash and PowerShell commands get <code>TRACEPARENT</code> for the tool span, so a script that signs with VERNOT links to that tool call.</li>
<li>The Agent SDK passes your active span to the CLI it starts as <code>TRACEPARENT</code>.</li>
<li>Hooks do not get <code>TRACEPARENT</code>. The VERNOT hook daemon (<code>vernot hooks serve</code>) signs each tool call into a trail with <code>vernot.tool_use_id</code> and <code>vernot.prompt_id</code>, which Claude Code documents as matching its own telemetry. Use <code>tool_use_id</code> to go from a trail record to the span.</li>
</ul>
${CONTROLS ? `<h2>Approval holds show in the same trace</h2>
<p>When the agent controls guard in the gateway holds a call for a person to approve, the gateway emits a finished span <code>vernot.approval_hold</code> under the caller's <code>traceparent</code>, with <code>vernot.approval_id</code>, <code>vernot.hold_reason</code>, <code>vernot.payload_sha256</code> and <code>gen_ai.tool.name</code>. It needs <code>@opentelemetry/api</code> and a tracer provider in the gateway's process; without them the hold works the same and no span is made.</p>` : ""}

<h2>Limits</h2>
<ul>
<li>A signature proves which key signed and that nothing changed. It does not prove the agent was right.</li>
<li>VERNOT puts no tool arguments or results on spans. <code>vernot.verify_url</code> is set only when you pass one.</li>
<li>Sending trace data out to a collector is your OpenTelemetry setup. An exporter that sends receipts over OTLP is a design note only, not built yet.</li>
<li>Claude tracing is beta and the OpenTelemetry GenAI conventions are in development, so names may change.</li>
</ul>
<p>Full guide: <a href="/claude-opentelemetry.html">VERNOT with Claude and OpenTelemetry</a>. Earlier post: ${post("opentelemetry-traces-signed-agent-messages", "record verified messages on spans")}. Message format: <a href="/spec.html">the VERNOT spec</a>.</p>
${PILOT}`,
};

// ---------- 2. Custody modes ----------

const CUSTODY_TS = `import { loadOrCreateIdentity, vernot, newMessage, Stamper } from "@vernotprotocol/sdk";

// partnerRecord (their key record) and partnerXwingKey (their X-Wing public key)
// come from the partner, for example from their registry entry.
const me = await loadOrCreateIdentity();
const v = vernot({ identity: me, peers: [partnerRecord] });
const msg = newMessage("task_request", JSON.stringify({ claim: "C-2210", action: "review" }));

const stamper = new Stamper({
  apiUrl: "https://api.vernot.dev",
  apiKey: process.env.VERNOT_API_KEY!,
  signerPublicKey: me.publicKey,
});

// Blind Witness (the default): key id, a 64 byte digest and the signature.
await stamper.stamp(await v.sign(msg, partnerRecord.key_id));

// Encrypted Relay: seal with the partner's X-Wing key, send it to them yourself,
// then stamp the sealed bytes. We check the signature; we cannot open the body.
const sealed = await v.encrypt(msg, partnerXwingKey);
await stamper.stamp(sealed, { blind: false });`;

const CUSTODY_PY = `import json, os
from vernot import Vernot, Stamper, load_or_create_identity, new_message

me = load_or_create_identity()
v = Vernot(me, [partner_record])  # the partner's key record
msg = new_message("task_request", json.dumps({"claim": "C-2210", "action": "review"}))
stamper = Stamper("https://api.vernot.dev", os.environ["VERNOT_API_KEY"],
                  signer_public_key=me.public_key)

stamper.stamp(v.sign(msg, partner_record.key_id))      # Blind Witness
sealed = v.encrypt(msg, partner_xwing_key)
stamper.stamp(sealed, blind=False)                        # Encrypted Relay`;

const BLIND_REQ = `POST /v1/stamp
body, 2,518 bytes:
b1                  blind stamp request
11                  NQ2 (12 = NQ3)
key_id     32 B     SHA-256 of the agent key
mu         64 B     digest of the signed bytes
signature  2,420 B  ML-DSA-44`;

const CUSTODY_POST = {
  slug: "custody-modes-what-vernot-cloud-sees",
  title: "Custody modes: choose exactly what VERNOT Cloud sees",
  seoTitle: "Custody modes: what VERNOT Cloud receives from your agents",
  description: "Blind Witness, full stamps, Encrypted Relay and Gateway Guarded: the exact request VERNOT Cloud receives in each mode, and what never leaves your network.",
  summary: "Healthcare and finance teams want proof of what agents did, without handing customer text to another company. Pick what leaves, byte by byte.",
  date: d,
  tldr: `<p>VERNOT Cloud can be used in ${CONTROLS ? "four" : "three"} ways, and each one sends us something different. Blind Witness, the default, sends a key id, a 64 byte digest and the signature: 2,518 bytes, no message. Full stamps, an opt in, send the whole signed message, which we check and then keep only as a hash. Encrypted Relay stamps a message sealed with X-Wing and AES-256-GCM, which we cannot open.${CONTROLS ? " Gateway Guarded runs guardrails and approvals in your own gateway and, with blind mode on, sends us counts and hashes." : ""} An auditor can then check each receipt against the full message you kept.</p>
<div class="scroll"><table>
<thead><tr><th>Mode</th><th>We receive</th><th>We never receive</th></tr></thead>
<tbody>
<tr><td>Blind Witness (default)</td><td>Key id, 64 byte digest (mu), ML-DSA-44 signature</td><td>The message, prompt or tool call; your private key</td></tr>
<tr><td>Full stamps (opt in)</td><td>The signed message, checked and then kept only as a hash</td><td>Your private key</td></tr>
<tr><td>Encrypted Relay (opt in)</td><td>The sealed message: a clear header with both key ids, type, nonce and time, the encrypted body, the signature</td><td>The X-Wing secret key, so not the text</td></tr>
${CONTROLS ? `<tr><td>Gateway Guarded (in your gateway)</td><td>Blind stamps, and if you link the dashboard a signed report each minute with counts and hashed routes, tools and reasons</td><td>Any payload, amount or recipient</td></tr>` : ""}
</tbody></table></div>`,
  faq: [
    ["Can an auditor check a blind receipt without us sending them anything else?", "They need the signed message you kept and the public keys. The receipt holds SHA-256 of the digest, so they rebuild the digest from your message and compare, offline."],
    ["Does Encrypted Relay route the message through VERNOT Cloud?", "No. You send the sealed message to the other company yourself and stamp the same bytes with us. The account owner must allow full stamps first, because new accounts take blind stamps only."],
    ["Is this a HIPAA or SOC 2 claim?", "No. These modes limit what leaves your network, and that is all they claim. We have no SOC 2 report and no outside audit yet."],
    ["Which signature sizes work blind?", "Blind stamps take ML-DSA-44 messages today. ML-DSA-65 and ML-DSA-87 keys register and stamp too, as full stamps."],
  ],
  body: `
<h2>Why custody matters for audits</h2>
<p>A hospital or a bank often cannot send patient or customer text to an outside service, even one that promises not to keep it. They still want a record of what their agents did that someone other than them dated. Custody modes let you pick how much of a message reaches us, and the request each one sends is fixed by the code, so a security reviewer can read it.</p>

<h2>Blind Witness</h2>
<p>The agent signs on your machine. The SDK's <code>Stamper</code> computes mu, the 64 byte ML-DSA digest of the signed bytes (FIPS 204), and sends this:</p>
${pre(BLIND_REQ)}
<p>We verify the signature against the registered key and countersign with our time. A blind stamp needs a random 128 bit message id, the SDK default, so the digest cannot be guessed from a short message. New accounts accept blind stamps only. See ${post("blind-stamping-only-a-fingerprint-leaves", "blind stamping")}.</p>

<h2>Encrypted Relay</h2>
<p>For messages between two companies. <code>encrypt</code> seals the message to the partner's X-Wing (ML-KEM-768 + X25519) key and signs it with ML-DSA-44. Only the size to the next 256 bytes shows. We check the signature without decrypting. Blind stamps take NQ2 and NQ3 messages only, so a sealed message is stamped whole.</p>

${CONTROLS ? `<h2>Gateway Guarded</h2>
<p>Guardrails, approvals, the undo hold and the intent firewall run in your own gateway and act only on calls routed through it. Its stamps are blind. If you link the gateway to the dashboard, it sends a signed report each minute: counts per agent, and for held, approved and blocked calls the time, outcome, hashed route, tool and reason, and the first 16 hex of the payload hash. The controls are closed source and come with every plan, with unlimited protected agents; the open gateway is public.</p>` : ""}

<h2>The code</h2>
<h3>TypeScript</h3>
${pre(CUSTODY_TS)}
<h3>Python</h3>
${pre(CUSTODY_PY)}

<h2>Limits</h2>
<ul>
<li>We do not keep your ciphertext for you or let you choose the region it sits in.</li>
<li>A blind stamp checks the signature and the key, not the content. Content rules run in your own gateway before you sign.</li>
<li>VERNOT Cloud is open for sign up; the free plan needs no card.</li>
</ul>
<p>Every request in full, with links to the code: <a href="${SITE.cloud}/custody.html">custody and privacy modes</a>. Related: ${post("audit-ai-agents-without-exposing-pii-phi", "audit AI agents without sending out PII or PHI")}. Blind requests are defined in Section 10.4.1 of <a href="/spec.html">the spec</a>.</p>
${PILOT}`,
};

// ---------- 3. Build vs buy: the receipt log ----------

const LOG_TS = `// Run from the root of the open repo: npx tsx log-check.mts
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { verifyCheckpoint, verifyConsistency } from "./src/vernot/index";
import { MerkleTree, MemoryNodeStore, leafHash } from "./src/vernot/receipts/merkle";
import { signCheckpoint } from "./src/vernot/receipts/checkpoint";

// Your log: an RFC 9162 tree and an ML-DSA-44 key that signs its checkpoints.
const log = ml_dsa44.keygen();
const origin = "log.example.com/receipts/v1";
const tree = new MerkleTree(new MemoryNodeStore());
const add = (s: string) => tree.appendLeafHash(leafHash(new TextEncoder().encode(s)));
const checkpoint = () => signCheckpoint(
  { origin, size: tree.size(), root: tree.root(), time: new Date().toISOString() },
  log.secretKey, log.publicKey);

add("receipt 0"); add("receipt 1"); add("receipt 2");
const saved = checkpoint();               // a client kept this one
add("receipt 3"); add("receipt 4");
const latest = checkpoint();              // the log shows this one now
const proof = tree.consistencyProof(3, 5);

// Client side: both notes signed by the pinned key, and the new tree extends the old one.
const a = verifyCheckpoint(saved, log.publicKey, origin);
const b = verifyCheckpoint(latest, log.publicKey, origin);
console.log(!!a && !!b && verifyConsistency(a.size, b.size, a.root, b.root, proof));
// A log that rewrote history fails the same check.
console.log(!!a && !!b && verifyConsistency(a.size, b.size, a.root, new Uint8Array(32), proof));`;

const LOG_ROWS = [
  ["Agent keys and rotation", "ML-DSA-44 keys made on your machines, AWS KMS signing, key records with expiry and revocation", "SDK identity files and the KMS signer (<code>src/vernot/kms/awsKms.ts</code>)", "Hosts the public key registry"],
  ["Registry and revocation feed", "Signed key records, and a revocation log with its own signed checkpoints, paged from any point", "The format (spec 12.4) and the feed client in the offline verifier", "Runs the registry; its server code is closed"],
  ["Merkle log", "RFC 9162 inclusion and consistency proofs, ML-DSA signed checkpoints, storage that keeps growing", "<code>src/vernot/receipts/merkle.ts</code>, <code>checkpoint.ts</code>, <code>log.ts</code>", "Runs the receipt log"],
  ["Split view checks", "A witness that cosigns only consistent checkpoints, and a monitor", "<code>src/vernot/receipts/witness.ts</code> and the monitor", "Runs a free public monitor. Seven outside witnesses cosign the log every hour, on a network that is still in staging."],
  ...(SITE.anchoring ? [["Outside time", "RFC 3161 timestamps, OpenTimestamps and a Sigstore Rekor entry over each checkpoint", "<code>anchor.ts</code>, <code>rfc3161.ts</code>, <code>rekor.ts</code>", "Anchors hourly on production since 13 Dec 2026"]] : []),
  ["Offline verify", "One command that checks a receipt or a folder with only saved files", "<code>vernot verify</code> (Python, from 0.3.0)", "Not needed"],
  ["Retention", "Years of receipts, a locked second copy", "Nothing to install", "Keeps receipts at least 7 years; the locked archive copy is not set up yet"],
];

const LOG_POST = {
  slug: "build-your-own-post-quantum-receipt-log-or-use-vernot",
  title: "Build your own post quantum receipt log, or use VERNOT?",
  seoTitle: "Build vs buy: a post quantum receipt log for AI agents",
  description: "The parts a post quantum receipt log for AI agents needs, which are open source, and what VERNOT Cloud runs for you. A part by part list.",
  summary: "A receipt log is more than an append. Here is every part, which ones are open code you can run, and the one part you cannot be yourself.",
  date: d,
  tldr: `<p>A receipt log for agent messages has six or seven parts: post quantum keys and their rotation, a key registry with a revocation feed, a Merkle log with signed checkpoints and consistency proofs, checks for a log that shows different clients different histories, outside timestamps, an offline verifier, and retention. Most of the code for these is open in the VERNOT repo, and you can run it yourself. What you cannot do yourself is be the outside party: a log you run about your own agents is still your word.</p>
<div class="scroll"><table>
<thead><tr><th>Part</th><th>What it takes</th><th>Open code</th><th>VERNOT Cloud</th></tr></thead>
<tbody>
${LOG_ROWS.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("\n")}
</tbody></table></div>`,
  faq: [
    ["Can I run my own receipt log with the open code?", "Yes. The tree, signed checkpoints, proofs, anchoring and witness code are open, and the spec does not name one central registry or log. The registry server and the hosted log service are VERNOT Cloud and closed source."],
    ["What is a consistency proof for?", "It shows that a newer checkpoint extends an older one, so no entry was removed or changed in between. A client that saved an old checkpoint asks for one each time it sees a new one."],
    ["Why not keep receipts in my own database?", "Inside your company that may be enough. In a dispute the other side has no reason to trust a record you control, for the same reason you cannot notarise your own signature."],
    ["Are the VERNOT Cloud signing keys in a hardware module?", "The registry and revocation log keys are in AWS KMS on production. The stamp and checkpoint keys are not yet: the code is built, and today those keys are Cloudflare encrypted secrets."],
  ],
  body: `
<p>This is about the log. For the message signing side (context strings, replay, byte stable encoding, hybrid keys) see ${post("build-your-own-agent-signing", "why not just stitch JWS, a post quantum library and a log together")}.</p>

<h2>The parts, one by one</h2>
<h3>Keys and rotation</h3>
<p>Each agent needs an ML-DSA-44 key that never leaves your side, and a record others can look up that says when it was valid. Rotation means a verifier five years from now must still judge a message by the key's status at the time it was signed. The log's own key rotates too, so a verifier needs a list of log keys over time, not one.</p>
<h3>Registry and revocation feed</h3>
<p>A list of public keys in a config file is not enough. Records need to be signed by the registry, and revocations need their own append only log, so a verifier that was offline can catch up and prove it saw every entry. VERNOT's feed is paged from any point and each page carries a signed checkpoint.</p>
<h3>The Merkle log</h3>
<p>Appending is the easy part. You also need inclusion proofs for each receipt, consistency proofs between checkpoints, checkpoints signed under their own context, and storage that keeps growing. This runs from the open repo:</p>
${pre(LOG_TS)}
<p>It prints <code>true</code>, then <code>false</code>.</p>
<h3>Split views</h3>
<p>A dishonest log could sign two different checkpoints of the same size and show each to a different client. Catching that needs witnesses or a monitor that compare what clients were shown. See ${post("catch-a-split-view-of-the-receipt-log-witness-and-monitor", "witnesses and the public monitor")}.</p>
${SITE.anchoring ? `<h3>Outside time</h3>
<p>Your log's clock is your claim. Anchors put each checkpoint under timestamps from services you do not run. See ${post("receipt-log-anchored-hourly-outside-timestamps", "hourly anchoring")}.</p>` : ""}
<h3>Offline verify and retention</h3>
<p>Receipts must keep checking if the log goes away. Save the wires, the receipts, the trust keys, the signer records and the revocation feed, then check them with no network:</p>
${pre(`pip install vernot
vernot verify receipt 1234.json --wire 1234.wire --trust trust.json`)}
<p>More: ${post("verify-vernot-receipts-without-vernot-cloud", "verify your receipts without us")} and ${post("vernot-cloud-receipt-log-no-storage-limit", "no storage limit on the receipt log")}.</p>

<h2>When to build, when to use VERNOT Cloud</h2>
<ul>
<li><b>Run the open parts yourself</b> when records stay inside your company. The conformance suite on the <a href="/test-vectors.html">test vectors page</a> checks proofs and checkpoints the same way for any implementation.</li>
<li><b>Use VERNOT Cloud</b> when a partner, insurer or regulator needs a log that neither side runs.</li>
</ul>
<p>Section 10.4 of <a href="/spec.html">the spec</a> defines receipts, checkpoints and proofs. VERNOT has had internal reviews only, no outside audit.</p>
${PILOT}`,
};

// ---------- 5. Test vectors ----------

const VEC_PY = `# From the root of the open repo, with: pip install vernot
import json
from vernot.blind import blind_stamp_request, blind_digest_hex, check_blind_request

v = json.load(open("test-vectors/vernot-blind.json"))
pk = bytes.fromhex(v["public_key"])
for c in v["cases"]:
    req = blind_stamp_request(bytes.fromhex(c["wire"]), pk)
    mu = req[34:98]
    print(c["name"],
          mu.hex() == c["mu"],
          req.hex() == c["request"],
          blind_digest_hex(req) == c["message_sha256"],
          check_blind_request(req, pk))`;

const VEC_TS = `// From the root of the open repo: npx tsx check-vectors.mts
import { readFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { blindStampRequest, checkBlindRequest } from "./src/vernot/index";

const v = JSON.parse(readFileSync("test-vectors/vernot-blind.json", "utf8"));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const pk = Buffer.from(v.public_key, "hex");

for (const c of v.cases) {
  const req = blindStampRequest(Buffer.from(c.wire, "hex"), pk);
  const mu = req.subarray(34, 98);
  console.log(c.name, hex(mu) === c.mu, hex(req) === c.request,
    hex(sha256(mu)) === c.message_sha256, checkBlindRequest(req, pk));
}`;

const VEC_POST = {
  slug: "vernot-test-vectors-check-byte-for-byte",
  title: "Test vectors: check your VERNOT implementation byte for byte",
  seoTitle: "VERNOT test vectors: check your implementation byte for byte",
  description: "Deterministic VERNOT test vectors: message, ML-DSA-44 digest, signature and receipt. Where they live and how to run them in TypeScript or Python.",
  summary: "Fixed inputs, known answers. Which bytes must match exactly, which signatures you check by verifying, and how to run them in Python and TypeScript.",
  date: d,
  tldr: `<p>The VERNOT test vectors are JSON files in the <code>test-vectors</code> folder of the open repo. Keys come from published seeds, so anyone can rebuild them. Some answers must match byte for byte: VERNOT-N bytes, J checksums, the 64 byte ML-DSA-44 digest mu, the 2,518 byte blind stamp request and the SHA-256 a receipt holds. ML-DSA-44 signing is hedged, so signatures are checked by verifying, not by matching bytes. Must reject files give the exact error code each broken input must produce.</p>
<div class="scroll"><table>
<thead><tr><th>Value</th><th>How you check it</th><th>File</th></tr></thead>
<tbody>
<tr><td>VERNOT-N bytes, J checksums</td><td>Exact match</td><td><code>vernot-core.json</code></td></tr>
<tr><td>mu, the ML-DSA-44 digest</td><td>Exact match</td><td><code>vernot-blind.json</code></td></tr>
<tr><td>Blind stamp request</td><td>Exact match, 2,518 bytes</td><td><code>vernot-blind.json</code></td></tr>
<tr><td>Receipt hash (SHA-256 of mu)</td><td>Exact match</td><td><code>vernot-blind.json</code></td></tr>
<tr><td>ML-DSA-44 signature</td><td>Verify it; bytes differ per signing</td><td>every file</td></tr>
<tr><td>Refusals</td><td>The listed error code</td><td><code>vernot-negative.json</code>, <code>vernot-blind-negative.json</code></td></tr>
</tbody></table></div>`,
  faq: [
    ["Why can't I match signature bytes?", "ML-DSA signing in VERNOT is hedged: it mixes in fresh randomness, so two signatures over the same bytes differ. Check them by verifying with the vector's public key. Everything that comes before the signature, such as mu, is fixed."],
    ["Are the vector keys safe to use?", "No. Each seed is its ASCII label padded to 32 bytes and published. Never use them for anything real."],
    ["How are these different from the conformance suite?", "The vectors pin bytes. The conformance suite checks decisions, such as replay, key status and freshness, through an adapter in any language. Use both."],
    ["Has anyone built VERNOT from the spec alone?", "We ran that test once on 4 December 2026: a fresh agent given only the spec and the primitive vectors wrote a Python version that passed 118 of 118 sealed vectors. It is one run, recorded in <code>test-vectors/from-spec/README.md</code>, and it did not cover receipts or the registry."],
  ],
  body: `
<h2>Where they live</h2>
<p>All of them are in the open repo under <code>test-vectors/</code>, with the scripts that made them. The <a href="/test-vectors.html">test vectors page</a> lists each file and what it covers: core messages, signed JSON and hybrid keys, X-Wing, prehash, MCP <code>_meta</code>, batches and streams, blind stamp requests, and stamping one message of a batch.</p>

<h2>Run the blind vectors</h2>
<p>A blind stamp request is the clearest byte for byte check, because it chains a message, its digest, a signature and the hash a receipt will hold. These two scripts rebuild each request from the signed wire and compare every part.</p>
<h3>Python</h3>
${pre(VEC_PY)}
<h3>TypeScript</h3>
${pre(VEC_TS)}
<p>Both print <code>NQ2 True True True ok</code> and <code>NQ3 True True True ok</code> (lowercase <code>true</code> in TypeScript).</p>

<h2>Must reject vectors</h2>
<p>Every rule that says a verifier refuses something has an input that breaks it. <code>vernot-blind-negative.json</code>, for example, flips one bit in mu, in the signature and in the key id, uses another signer's key, and checks a receipt made for a different mu. It also carries a receipt across a rotation of the receipt key. The answer must be the listed code from Section 14 of <a href="/spec.html">the spec</a>, not just "invalid".</p>

<h2>How to run any vector</h2>
<ul>
<li>Set the verifier clock to the time the vector gives, and start with an empty replay store.</li>
<li>Match bytes where the file gives bytes; verify where it gives a signature.</li>
<li>Then run the conformance suite: ${post("vernot-conformance-suite-test-your-implementation", "a public conformance suite for VERNOT")}.</li>
</ul>
<p>The ML-DSA-44 and ML-KEM-768 code underneath also passes the NIST ACVP demo vectors, an informal check and not a certificate: ${post("vernot-ml-dsa-ml-kem-pass-nist-acvp-demo-vectors", "the ACVP post")}.</p>
${PILOT}`,
};

// ---------- 6. Registry snapshot, fail closed ----------

const SNAP_CLI = `# While you can reach the service: save a snapshot of the revocation feed
# and the signed records of the signers you care about.
export VERNOT_API_KEY=...
vernot snapshot pull --trust trust.json --signer <key_id> --out snapshot.json

# Later, on the offline machine: refuse anything older than 24 hours.
vernot verify receipt 1234.json --wire 1234.wire \\
  --trust trust.json --snapshot snapshot.json --max-age 24h`;

const SNAP_PY = `import json
from vernot.offline_verify import load_trust, parse_max_age, TrustError

trust = json.load(open("trust.json"))
snapshot = json.load(open("snapshot.json"))
try:
    t = load_trust(trust, snapshot=snapshot, max_age_ms=parse_max_age("24h"))
    print("revocations known up to", t.feed_checked_at)
except TrustError as e:
    print("refused:", e)  # e.g. snapshot: revocation_feed refused, older than the max age (stale_checkpoint)`;

const SNAP_POST = {
  slug: "fail-closed-registry-snapshot-max-age",
  title: "Fail closed when the registry is out of reach",
  seoTitle: "Offline VERNOT verification with registry snapshots",
  description: "vernot verify --snapshot --max-age checks agent messages against a saved registry snapshot and refuses when the snapshot is too old. Exit codes inside.",
  summary: "An offline verifier can carry key status across a gap. It should also know when that status is too old to trust.",
  date: d,
  tldr: `<p>A verifier with no network cannot ask the registry whether a key was revoked. <code>vernot snapshot pull</code> saves the signed key records and the whole revocation feed while you are online, checked against the keys you pinned. <code>vernot verify --snapshot snapshot.json --max-age 24h</code> then uses it offline and refuses it, with exit code 2, if it is older than the max age, dated in the future, or does not verify. A snapshot without a max age is refused too.</p>
<div class="scroll"><table>
<thead><tr><th>Case</th><th>Exit code</th></tr></thead>
<tbody>
<tr><td>Fresh snapshot, receipt checks out</td><td>0</td></tr>
<tr><td>Snapshot older than <code>--max-age</code>, or dated in the future</td><td>2, refused</td></tr>
<tr><td>A signer record or feed page edited, or signed by a key you did not pin</td><td>2, refused</td></tr>
<tr><td><code>--snapshot</code> without <code>--max-age</code></td><td>2, refused</td></tr>
<tr><td>Key revoked in the feed before the receipt</td><td>1, <code>signer_key_revoked</code></td></tr>
</tbody></table></div>`,
  faq: [
    ["Why must I give a max age?", "Without one, a snapshot from last year would pass. The max age bounds how long a revocation you have not seen can go unnoticed. An undated snapshot cannot fail closed, so the command refuses it."],
    ["What is the snapshot's date?", "The time in its last revocation feed checkpoint, which the revocation log key signed. It is not the file's date on disk."],
    ["Where do the pinned keys come from?", "From trust.json, which you set up out of band. The snapshot never supplies its own registry or revocation log key."],
    ["Is this in the published SDK?", "Yes, in the Python package since 0.4.0: <code>vernot snapshot pull</code>, <code>--snapshot</code>, <code>--max-age</code> and <code>load_trust</code>. The TypeScript SDK has it too."],
  ],
  body: `
<h2>The problem</h2>
<p>Offline and air gapped checks are common in audits and on isolated networks. The signed message and its receipt check offline already. Key status is the hard part: a key revoked last week should not pass today. A copy of the revocation feed solves that only while the copy is recent, and nothing tells you when it stopped being recent unless you set a limit.</p>

<h2>Pull, then verify</h2>
${pre(SNAP_CLI)}
<p><code>snapshot pull</code> fetches every page of the revocation feed and the signed record of each <code>--signer</code>, checks them against the registry and revocation log keys pinned in <code>trust.json</code>, and writes the file only if a fresh check passes. It refuses to overwrite an existing file. <code>--max-age</code> takes a duration such as <code>90m</code>, <code>24h</code> or <code>7d</code>.</p>
<h3>Python</h3>
${pre(SNAP_PY)}
${IN_040_PY}

<h2>What the verifier checks</h2>
<ul>
<li>Every signed key record verifies under the pinned registry key. One bad record refuses the whole snapshot; it is not skipped.</li>
<li>Every feed page passes the feed checks: checkpoint signature and origin, consistency, inclusion and entry encoding.</li>
<li>The last checkpoint is no older than the max age and no more than 5 minutes ahead of the clock.</li>
<li>Every revocation applies to signer and attester keys; the earliest revocation time wins.</li>
</ul>

<h2>What it cannot know</h2>
<ul>
<li>A key revoked after the snapshot's date. The max age is the longest that can go unseen.</li>
<li>Anything about keys you did not save. A signer missing from both trust.json and the snapshot fails as unknown.</li>
</ul>
<p>The format is Section 12.4.1 of <a href="/spec.html">the spec</a>, marked draft. What to save for offline checks: ${post("verify-vernot-receipts-without-vernot-cloud", "verify your receipts without us")}.</p>
${PILOT}`,
};

// ---------- 7. Control map ----------

const CMAP_TEST = `test("no row says live while LIVE-TODAY.md says it is not", () => {
  const bad = rows.filter(r => r.live && r.status === "live" && NOT_LIVE.test(TABLE[r.live])).map(r => r.c);
  assert.deepEqual(bad, []);
});

test("no row says live while its site switch is off", () => {
  for (const r of rows.filter(r => r.flag)) {
    assert.ok(r.flag in FLAGS, \`unknown switch \${r.flag}\`);
    if (!FLAGS[r.flag]) assert.notEqual(r.status, "live", r.c);
  }
});

test("the limits stay limits", () => {
  for (const r of rows.filter(r => r.area === "Limits")) assert.equal(r.status, "none", r.c);
});`;

const CMAP_POST = {
  slug: "security-control-map-every-claim-linked-to-code",
  title: "Every security claim linked to its code",
  seoTitle: "VERNOT Cloud control map: every claim linked to code",
  description: "Each VERNOT Cloud security control, whether it is live today, and the file behind it. A test fails if the map claims more than the code does.",
  summary: "A security page is easy to write and hard to check. The control map links each claim to code, and a test keeps the statuses honest.",
  date: d,
  tldr: `<p>The <a href="${SITE.cloud}/control-map.html">control map</a> lists each VERNOT Cloud security control with one of three statuses: Live, Draft, or Not yet. Open code links to the public repository; closed modules are named but not linked. A test fails the build if a row says live while our launch status list or a site switch says it is not, and the Limits rows, such as SOC 2, must stay "Not yet".</p>
<div class="scroll"><table>
<thead><tr><th>Control (17 Dec 2026)</th><th>Status</th><th>Code</th></tr></thead>
<tbody>
<tr><td>Key registry signing key in AWS KMS on production</td><td>Live</td><td><code>src/vernot/kms/awsKms.ts</code></td></tr>
<tr><td>Stamp and log checkpoint keys in AWS KMS</td><td>Live</td><td><code>src/vernot/kms/mlDsaSigner.ts</code></td></tr>
<tr><td>Blind stamps: key id, digest and signature only</td><td>Live</td><td><code>src/vernot/receipts/blind.ts</code></td></tr>
<tr><td>Outside witnesses cosigning checkpoints</td><td>Yes, on a staging network</td><td><code>src/vernot/receipts/witness.ts</code></td></tr>
<tr><td>SOC 2 report, outside pen test</td><td>Not yet</td><td>None</td></tr>
</tbody></table></div>`,
  faq: [
    ["What does Live mean on the control map?", "It runs today on production, and the matching row of our launch status list says so."],
    ["Why are some modules not linked?", "VERNOT Cloud's service code is closed source. The map names those modules so you can ask about them, and links only files in the public repository."],
    ["Does Cipher & Row have a SOC 2 report?", "No. The control map lists SOC 2, an outside penetration test and FIPS 140 validation of our own code as not yet. Our tests so far are internal and AI run."],
    ["How do you stop a page from overclaiming?", "The map is one data list. A test reads it beside our launch status list and the site switches, and fails if a row says live while either says it is not."],
  ],
  body: `
<h2>Why a map</h2>
<p>Most security pages are prose. A reviewer reads "keys in a hardware module" and has to ask which keys, since when, and where the code is. The control map answers those in the row itself: the claim, its status and the file.</p>

<h2>What is on it</h2>
<p>Seven areas: access and authentication, encryption, key management, the receipt log, development and supply chain, legal and disclosure, and limits. A few rows, as of 17 December 2026:</p>
<ul>
<li>The key registry signing key has been in AWS KMS on production since 13 December 2026, and the revocation log key since 14 December. Each signature from KMS is checked against the published public key before use.</li>
<li>The stamp and log checkpoint keys also sign through AWS KMS on production.</li>
${SITE.anchoring ? `<li>Hourly anchoring to outside timestamp services has run on production since 13 December 2026.</li>` : ""}
<li>The receipt archive has a 7 year lock and a second copy in AWS S3.</li>
<li>Reviewed merges are not enforced by branch protection.</li>
</ul>

<h2>The test that keeps it honest</h2>
<p>Each row can name the row of our launch status list it rests on, and the site switch that gates it. The test, from the Cipher &amp; Row site's <code>test/control-map.nodetest.mjs</code>:</p>
${pre(CMAP_TEST)}
<p>Another test fails if a code link points at a path not confirmed in the public repository, and the built page is checked for internal hosts.</p>

<h2>Limits</h2>
<ul>
<li>The map says what runs; it is not an audit. Nobody outside Cipher &amp; Row has reviewed it.</li>
<li>Statuses are as of the date on the page.</li>
</ul>
<p>See also <a href="${SITE.cloud}/live-today.html">what is live today</a> and <a href="${SITE.cloud}/custody.html">custody and privacy modes</a>. The open protocol is in <a href="/spec.html">the spec</a>, and its own limits are on the <a href="/security.html">security page</a>.</p>
${PILOT}`,
};

// ---------- 8. Gateway pilot ----------

const GW_RUN = `npm ci
npm run pilot:gateway                 # gateways A, B and C, an echo service, an MCP server, a local stamp service
npm run pilot:gateway -- --calls 300  # calls per latency run (default 300)
npm run build:gateway-sea             # one executable for this machine, about 120 MB
npm run pilot:gateway -- --bin kit/vernot-gateway/dist/vernot-gateway-darwin-arm64`;

const GW_STATE = `{
  "format": "binary",
  "peers": [ { "key_id": "<B key_id>", "public_key": "<B public key>", "owner": "edge-b" } ],
  "routes": [
    { "name": "quote", "kind": "json", "direction": "out", "url": "https://edge-b.example/in/quote", "peer": "<B key_id>" }
  ],
  "state": { "postgres": "postgres://..." }
}`;


const GW_POST = {
  slug: "vernot-gateway-pilot-step-by-step",
  title: CONTROLS ? "Run the VERNOT gateway with shared state and rollback routes" : "Run the VERNOT gateway pilot on your own machine",
  seoTitle: "VERNOT gateway pilot, step by step, on your own machine",
  description: "One command runs two signing gateways, a 10 minute stamp outage, bad traffic and a latency run on one machine, with no Docker and no account.",
  summary: "One command runs the checks a design partner would run first. Here is what it proves, what we measured locally, and what it takes to run more than one replica.",
  date: d,
  tldr: `<p><code>npm run pilot:gateway</code> starts two gateways and a local stand in for the stamp service, then checks key registration, signed JSON and MCP traffic, refusals, a 10 minute stamp outage and the latency the gateways add. It needs Node and the repo, no Docker and no account. The open gateway keeps its replay window in memory, so run one replica.${CONTROLS ? " For more, the agent controls build keeps replay, holds and undo records in shared SQLite or Postgres, and can send tool calls on a local route to rollback adapters." : ""}</p>
<div class="scroll"><table>
<thead><tr><th>Check</th><th>What it proves</th></tr></thead>
<tbody>
<tr><td>Registration</td><td>Each key registers once with proof the gateway holds its secret key; a bad proof is refused</td></tr>
<tr><td>Signed traffic</td><td>JSON and MCP calls go A to B and back; every signed message gets a receipt that checks against its wire</td></tr>
<tr><td>Refusals</td><td>Unsigned (401), tampered (403), replayed (403 <code>replay</code>) and unlisted keys never reach your service</td></tr>
<tr><td>Outage</td><td>Traffic keeps flowing, stamps queue on disk across a restart, then drain with exactly one receipt each</td></tr>
<tr><td><code>required</code> mode</td><td>During an outage nothing that cannot be stamped is sent (502 <code>stamp_failed</code>)</td></tr>
</tbody></table></div>`,
  faq: [
    ["Do I need Docker or a VERNOT Cloud account for the pilot checks?", "No. Part 1 runs everything on one machine with Node and the repo. Part 2 repeats it with Docker and a VERNOT Cloud account."],
    ["Can I run two replicas of the open gateway behind a load balancer?", `Not safely. Its replay window is in memory, so a message one replica accepted would pass the other. The start up line says <code>"replay_state": "memory"</code> and a warning goes to stderr.${CONTROLS ? " The agent controls build with a shared state says <code>\"replay_state\": \"shared\"</code>." : ""}`],
    ["Is the single file build published?", "No. You build it on the machine it will run on with <code>npm run build:gateway-sea</code>. It cannot cross build, and it is about 120 MB because it carries Node."],
    ["Are the latency numbers what I will see?", "No. They are one local run of 300 calls on a shared 4 CPU Linux box, with the stamp service on the same machine. Against VERNOT Cloud, required mode adds your network round trip for each stamp."],
  ],
  body: `
<h2>Run it</h2>
${pre(GW_RUN)}
<p>Every line starts with <code>PASS</code> or <code>FAIL</code>, and the exit code is 0 only if all pass. The run folder keeps the keys, both gateway configs, the receipts and the signed wires. The outage runs on a fast clock (retry delay from 100 ms instead of 15 s), so 10 minutes take seconds; the backoff has the same shape. Leave that setting unset in production.</p>

<h2>What we measured, locally</h2>
<div class="scroll"><table><thead><tr><th scope="col">Mode</th><th scope="col">Direct p50</th><th scope="col">Direct p95</th><th scope="col">Via p50</th><th scope="col">Via p95</th><th scope="col">Added p50</th><th scope="col">Added p95</th></tr></thead><tbody><tr><th scope="row"><code>stamping off</code></th><td>0.58</td><td>1.00</td><td>21.15</td><td>34.51</td><td>20.57</td><td>33.51</td></tr><tr><th scope="row"><code>best_effort blind</code></th><td>0.73</td><td>1.13</td><td>21.25</td><td>32.55</td><td>20.52</td><td>31.42</td></tr><tr><th scope="row"><code>required blind (local stamp service)</code></th><td>0.69</td><td>1.06</td><td>52.77</td><td>70.07</td><td>52.07</td><td>69.02</td></tr></tbody></table></div>
<p>Milliseconds, from <code>kit/vernot-gateway/PILOT.md</code>: one run, 300 calls per mode, a shared 4 CPU Linux box, everything on one machine. <code>added</code> is the cost of the two gateways: ML-DSA-44 signing and checking on both legs, plus two local HTTP hops. <code>best_effort</code> stamps beside the traffic, so it should match stamping off. <code>required</code> waits for each receipt. Read p95, and run it twice; yours will differ.</p>

<h2>More than one replica</h2>
<p>The open gateway's replay window lives in one process. A restart empties it, and two replicas would each accept the same signed message once. Run one replica, or ${CONTROLS ? "use the agent controls build with a shared state:" : "pass one shared replay guard in code (spec 11.2)."}</p>
${CONTROLS ? `${pre(GW_STATE)}
<p>With <code>"state": { "sqlite": "&lt;file&gt;" }</code> (replicas on one host) or <code>{ "postgres": "&lt;url&gt;" }</code>, replay, guard sessions, holds, undo records and spend counters live in that database, and the start up line says <code>"replay_state": "shared"</code>. The stamp retry queue stays per replica: give each its own directory.</p>

<h2>Rollback routes</h2>
<p>In the same build, and off unless configured, a <code>local</code> out route can send a tool call to a rollback adapter (GitHub, Slack, Linear or HubSpot). Rewinding finished writes is an Enterprise extra, $250 a month per system. The gateway checks the guard and the hold, takes a snapshot, writes a signed undo record and then makes the write. An operation the adapter cannot undo is refused before anything is written (422 <code>not_run</code>). Limits stay: only supported writes, a hold of 10 to 60 seconds, and no one click undo. With a shared state, another replica can rewind. The agent controls build is closed source and comes as one archive.</p>` : ""}

<h2>Limits</h2>
<ul>
<li>A 0.x preview built from the repository, not a published image. Pin your build by commit.</li>
<li>MCP request and response only; server to client requests over SSE are not relayed.</li>
<li>Encrypted routes are not supported yet.</li>
<li>Expose only <code>/in/*</code> and <code>/.well-known/vernot-gateway</code>, behind TLS.</li>
<li>Keep the signed wires as long as the receipts: a blind receipt proves something only with its wire.</li>
</ul>
<p>Setup and routes: the <a href="/gateway.html">self hosted gateway</a> page. What the gateway signs is defined in <a href="/spec.html">the spec</a>. Background on stamp modes: ${post("stamp-ai-agent-messages-without-blocking-the-agent", "stamp without blocking your agent")}.</p>
${PILOT}`,
};

// ---------- 8. Claude API and Managed Agents tool spans ----------

const CLAUDE_TS = `import { Trail, Stamper, vernotClaudeTools } from "@vernotprotocol/sdk";

const trail = new Trail(v, { stamper, stamp: "required" });

// Messages API
await client.beta.messages.toolRunner({
  model: "claude-opus-5-5", max_tokens: 1024, messages,
  tools: vernotClaudeTools([getWeather], trail),
});

// Managed Agents: the tools your code runs for a session
const tools = vernotClaudeTools([lookup], trail, {
  sessionId: session.id,
});
for await (const call of client.beta.sessions.events.toolRunner(
  session.id, { tools },
)) {}`;

const CLAUDE_ROWS = [
  ["Inside each signed call and result", "<code>vernot.trace_id</code>, <code>vernot.span_id</code> (Claude's tool span), <code>vernot.tool_use_id</code>, and <code>vernot.claude_session_id</code> when you pass it"],
  ["On Claude's tool span", "<code>vernot.trail_id</code>, <code>vernot.call_sha256</code>, <code>vernot.result_sha256</code>, <code>vernot.receipt_id</code>, <code>vernot.result_receipt_id</code>"],
  ["Best effort stamping", "From 0.7.5 the tool waits up to 2 seconds for its receipt; a receipt that comes later arrives as a finished <code>vernot.receipt</code> span under the tool span"],
  ["Sent to VERNOT Cloud", "A blind stamp: key id, a 64 byte digest and the signature. No trace ids, no tool arguments"],
];

const CLAUDE_POST = {
  slug: "claude-api-managed-agents-opentelemetry-signed-tool-calls",
  title: "Signed receipts for Claude tool calls, linked to Claude's OpenTelemetry traces",
  seoTitle: "Claude API and Managed Agents tracing with signed VERNOT receipts",
  description: "The Anthropic SDK now emits OpenTelemetry spans for each request and tool run. One wrapper signs each Claude tool call with VERNOT and links the receipt and the span both ways.",
  summary: "Claude's tool spans now say what ran. A signed receipt next to each one shows it to someone who cannot read your traces.",
  date: d,
  tldr: `<p>The Anthropic SDK can emit an OpenTelemetry span for every request it sends and every tool its tool runner runs, for the Claude API and for Managed Agents sessions, and send the trace context to the API. <code>vernotClaudeTools</code> (Python <code>vernot_claude_tools</code>) wraps the tools you hand to either tool runner. Each call and result is signed with the agent's key, the tool span's ids go inside the signature, and the receipt ids go back on the tool span. One line per tool runner; no change to your tools.</p>
<div class="scroll"><table>
<thead><tr><th>Where</th><th>What</th></tr></thead>
<tbody>
${CLAUDE_ROWS.map(([a, b]) => `<tr><th scope="row">${a}</th><td>${b}</td></tr>`).join("\n")}
</tbody></table></div>`,
  faq: [
    ["Do I need Claude API tracing turned on in the Console?", "No. The wrapper uses the SDK's own tool span in your process. API tracing, which an organization admin turns on, adds Anthropic's server spans to the same trace."],
    ["Does it sign tools that run in Anthropic's cloud?", "No. It signs tools your own code runs: tool runner tools and Managed Agents custom tools. Built in agent toolset and MCP tools that run in Anthropic's cloud are not run by your code."],
    ["Do the trace ids reach VERNOT Cloud?", "Not with blind stamps, the default. The wrapper refuses a trail whose stamper sends full messages unless you set allowTraceIdsToCloud (Python allow_trace_ids_to_cloud=True)."],
    ["What if I write my own loop?", "runClaudeToolUse (Python run_claude_tool_use) takes one tool_use block or agent.custom_tool_use event, runs your function in an execute_tool span, and returns the result to send back."],
    ["Can I use this today?", "Yes. The helpers are in VERNOT 0.4.0 on npm and PyPI."],
  ],
  body: `
<h2>What Claude's traces now show</h2>
<p>With a tracer provider registered, the Anthropic SDK emits <code>anthropic.messages.create</code> for each request and <code>anthropic.custom_tool_use &lt;name&gt;</code> for each tool its tool runner runs, with the tool use id as <code>gen_ai.tool.call.id</code>. It sends your trace context to the API in a <code>traceparent</code> header, so with API tracing on, Anthropic's own spans for a Managed Agents turn land in the same trace. That tells your engineers what ran. It does not give a customer, a partner or an auditor anything they can check without trusting your trace store.</p>

<h2>One wrapper, both directions</h2>
${IN_040}
${pre(CLAUDE_TS)}
<p>Both tool runners call each tool with their tool span current. The wrapper signs the call into a hash chained trail before the tool runs and the result after it, with the span's trace id, span id and tool use id in the signed metadata. Then it sets the trail id, both records' hashes and the receipt ids on that span. From a span you can find the receipt; from a receipt you can find the span.</p>
<p>With <code>stamp: "required"</code> a call that cannot be stamped does not run, and the runner tells Claude the tool failed. From 0.7.5, a tool call waits up to 2 seconds for its receipt, so Stop in the dashboard can halt the agent before the tool runs. If Cloud can't be reached, the tool runs. <code>stopCheck: false</code> turns the wait off. A receipt that comes later arrives as a small <code>vernot.receipt</code> span under the tool span once Cloud answers.</p>

<h2>Python</h2>
${pre("from vernot.anthropic import vernot_claude_tools, run_claude_tool_use")}
<p>It wraps <code>@beta_tool</code> and <code>@beta_async_tool</code> tools for <code>client.beta.messages.tool_runner</code> and <code>client.beta.sessions.events.tool_runner</code>, and reads the tool use id from the span the SDK makes.</p>

<h2>How we tested it</h2>
<p>The tests run the real SDK tool runners, <code>@anthropic-ai/sdk</code> 1.22.0 and <code>anthropic</code> 2.22.0, with the real OpenTelemetry SDK, against a mocked Claude API and a mocked VERNOT Cloud. No model was called. They check that the trace id in each signed record matches the SDK's tool span, that the receipt ids are on that span, that the next request to Claude carries a <code>traceparent</code> in the same trace, and that the stamps sent to Cloud are blind and hold no trace ids.</p>

<h2>Limits</h2>
<ul>
<li>A span is not proof. The signed record and its receipt are; the span points at them.</li>
<li>Only tools your code runs are signed. Claude's own messages are not signed by this wrapper.</li>
<li>No tool arguments or results go on spans from VERNOT. Anthropic's content mode, if you turn it on, is separate.</li>
<li>In Python the tool use id comes from the recording span, so it needs <code>opentelemetry-sdk</code>; without it the records are still signed, without the ids.</li>
</ul>
<p>Full guide: <a href="/claude-opentelemetry.html#claude-api">VERNOT with Claude and OpenTelemetry</a>. Earlier post: ${post("ai-agent-observability-logs-dispute-signed-receipts", "why observability logs won't hold up in a dispute")}.</p>
${PILOT}`,
};

export const POSTS_1217 = [
  CLAUDE_POST,
  OTEL_POST,
  ...(SITE.features ? [CUSTODY_POST] : []),
  LOG_POST,
  VEC_POST,
  SNAP_POST,
  CMAP_POST,
  ...(SITE.features ? [GW_POST] : []),
];
