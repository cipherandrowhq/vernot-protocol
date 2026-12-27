// Posts for the 0.3.0 release (14 Dec 2026): the release itself, batch and stream stamping, the witness and
// checkpoint monitor, and the NIST ACVP demo result. Facts checked against release/vernot-open/template/CHANGELOG.md,
// docs/spec/VERNOT-SPEC.md 10.4.4 and 10.5.1, docs/launch/MONITOR-ON.md, src/vernot/stampQueue.ts and
// kit/vernot-py/vernot/stamp.py. Nothing here promises a feature that is not in the published 0.3.0 packages.
import { SITE } from "./site.mjs";

const d = SITE.launch ? "2026-12-14" : SITE.postDate;
const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;
const R = SITE.repo;

const STAMP_MANY_TS = `import { streamStampWires } from "@vernotprotocol/sdk";

// records: the stream's frames and checkpoints, in the order you sent them
const wires = streamStampWires(records);   // one stamp wire (0x15 0x04) per frame
const out = await stamper.stampMany(wires); // POST /api/vernot/stamp-many`;

const STAMP_MANY_PY = `from vernot import stream_stamp_wires

wires = stream_stamp_wires(records)   # one stamp wire (0x15 0x04) per frame
out = stamper.stamp_many(wires)       # POST /api/vernot/stamp-many`;

const VERIFY_WITNESS = `vernot verify receipt 1234.json --trust trust.json --wire 1234.wire \\
  --require-witness <witness-vkey> --witness-quorum 1`;

export const POSTS_030 = [
{
  slug: "vernot-0-3-0-release",
  title: "VERNOT 0.3.0: batch and stream stamping, witness checks and a stricter verify",
  seoTitle: "VERNOT 0.3.0 release: batch and stream stamping, witness and monitor, offline verify, four stricter calls",
  description: "VERNOT 0.3.0 is on npm and PyPI. It adds stamping for one message of a batch or stream, opt-in witness and monitor checks for the receipt log, the Python vernot verify command and retry-safe stamps. Four calls now refuse input 0.2.x accepted.",
  summary: "No message or receipt format changed. Four calls got stricter, and the receipt log can now be checked for a split view.",
  date: d,
  tldr: `<p>VERNOT 0.3.0 is published on npm (<code>@vernotprotocol/sdk</code>, <code>@vernotprotocol/mcp</code>, <code>create-vernot-app</code>) and PyPI (<code>vernot</code>). It changes no message or receipt format, and every receipt issued before still verifies. It adds stamping for one message of a batch or stream, opt-in witness and monitor checks for the receipt log, the Python <code>vernot verify</code> command, and an <code>Idempotency-Key</code> so a retried stamp is billed once. Four calls now refuse input that 0.2.x accepted, so read the upgrade notes first.</p>`,
  faq: [
    ["Do I have to upgrade?", "No. Nothing that already verifies stops verifying, and no wire format changed. Upgrade for the new features, or when you want the stricter checks."],
    ["What breaks when I upgrade from 0.2.x?", "Four calls refuse input they used to accept: a blind stamp of a message with a guessable 48 bit id (blind_low_entropy_id), a TypeScript integer beyond 2^53 - 1 (not_ijson), trail problem strings that now start with a code, and verify without a named sender (sender_mismatch). Most code needs no change."],
    ["Is there a TypeScript vernot command?", "No. The vernot verify command is in the Python package. In TypeScript, verifyReceipt checks one receipt."],
    ["Is VERNOT 1.0?", "No. VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet."],
  ],
  body: `
<h2>What is new</h2>
<ul>
<li><b>Batch and stream stamping.</b> Stamp one message of a batch or a stream as its own receipt. See <a href="/blog/stamp-one-message-of-a-batch-or-a-stream.html">stamping one message of a batch or stream</a>.</li>
<li><b>Witness and monitor checks, opt in.</b> A witness cosigns the receipt log's checkpoints only if each extends the last, and a monitor reports two different views of the same log size. See <a href="/blog/catch-a-split-view-of-the-receipt-log-witness-and-monitor.html">catching a split view of the receipt log</a>.</li>
<li><b><code>vernot verify</code> (Python).</b> Checks receipts offline from files you saved. See <a href="/blog/verify-vernot-receipts-without-vernot-cloud.html">verifying without VERNOT Cloud</a>.</li>
<li><b>Retry-safe stamps.</b> A stamp retried after a lost answer, or signed again after a crash, is billed once.</li>
<li><b>Gateway wire log and queue.</b> <code>VERNOT_GATEWAY_WIRE_LOG</code> appends each stamped wire to a file you own, and a stamp that fails because VERNOT Cloud is busy is retried in the background.</li>
</ul>

<h2>What got stricter</h2>
<div class="scroll"><table><thead><tr><th scope="col">Call</th><th scope="col">Now</th></tr></thead><tbody>
<tr><td>Blind stamp of a message with a compact 48 bit id</td><td>Refused with <code>blind_low_entropy_id</code>. A blind digest of a guessable message is guessable. The SDKs' own ids carry 128 random bits</td></tr>
<tr><td>TypeScript integer beyond 2^53 - 1</td><td>Refused with <code>not_ijson</code> instead of rounded. Send 64 bit counts and ids as decimal strings</td></tr>
<tr><td>Trail problem strings</td><td>Start with a code (<code>bad_salt</code>, <code>digest_mismatch</code>, <code>not_ijson</code>). Match on the code</td></tr>
<tr><td><code>verify</code> with no named sender</td><td>Returns <code>verified: false</code> with <code>sender_mismatch</code>. Pass <code>from</code>, or <code>anySender: true</code> for a relay, which is verified but never actionable</td></tr>
</tbody></table></div>
<p>${R ? `The steps are in <a href="${R}/blob/main/UPGRADING.md">UPGRADING.md</a>, and every change is in the <a href="${R}/blob/main/CHANGELOG.md">changelog</a>.` : "The steps are in UPGRADING.md and every change is in the changelog."}</p>

<h2>What did not change</h2>
<p>No NQ, SJ or receipt byte changed, and the frozen format vectors are unchanged. Billing still counts stamp requests, and a stamp's time is when VERNOT Cloud first saw the message, not when the work ran. See <a href="/blog/what-a-vernot-stamp-proves-and-what-it-does-not.html">what a stamp proves</a>.</p>
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
},
{
  slug: "stamp-one-message-of-a-batch-or-a-stream",
  title: "Stamp one message of a batch or a stream",
  seoTitle: "Stamping one message of a VERNOT batch or stream: stamp wires, stampMany and what each message costs",
  description: "VERNOT 0.3.0 can stamp one message of a batch (NB) or a stream (NS) as its own receipt. How a stream frame, which has no signature of its own, is attested, and how stampMany and stamp_many send it.",
  summary: "A batch message already stands alone. A stream frame needs a stamp wire that carries the chain a checkpoint signs.",
  date: d,
  tldr: `<p>A receipt covers one message. A batch message (NB) is one self-contained wire, so it is stamped like any other. A stream frame (NS) has no signature of its own, only the hash chain that a later checkpoint signs, so the sender builds a stream stamp wire (<code>0x15 0x04</code>) that carries the checkpoint, the chain value before the frame, the frame and the hashes of the frames after it. The attester checks the chain against the checkpoint signature. <code>stampMany</code> (TypeScript) and <code>stamp_many</code> (Python) send up to 100 wires per request. Each message logged is one billed stamp.</p>`,
  faq: [
    ["Does a batch get one receipt or one per message?", "One per message. Each message of a batch or stream you stamp is its own receipt, and each message logged is one billed stamp."],
    ["Why does a stream frame need a special wire?", "A frame has no signature of its own. Its authority is the hash chain that a later signed checkpoint covers. The stamp wire carries the checkpoint and the chain so the attester can check the frame without the rest of the stream."],
    ["How many frames can one stamp wire span?", "The frame index to the checkpoint's frame count may differ by at most 256, which is the pending limit of the stream format."],
    ["What if one wire in the request is bad?", "The whole request is checked first. One bad wire, or too little monthly cap left for all of them, refuses the request and nothing is stamped."],
    ["Is stampMany queued in the background?", "No. If VERNOT Cloud is unavailable it reports unavailable, and you send the same wires again."],
  ],
  body: `
<h2>Why a stream frame needs its own wire</h2>
<p>A batch message (NB) carries its header, inclusion path, batch signature and body, so it stands alone and is attested as any wire. A stream frame (NS) does not. It has no signature of its own, only the hash chain that a later checkpoint signs.</p>
<p>To stamp one frame the sender builds a stream stamp wire, <code>0x15 0x04</code>: the signed checkpoint, the index of the frame, the chain value before it, the frame body, and the SHA-256 of each later frame up to the checkpoint's frame count. A frame is covered by the first checkpoint at or after it.</p>

<h2>What the attester checks</h2>
<ol>
<li>The key is ML-DSA-44 and its record lists <code>NS</code> in its formats.</li>
<li>The SHA-256 of the public key equals the checkpoint's key id.</li>
<li>The checkpoint signature verifies.</li>
<li>The chain, recomputed from the chain value before the frame and the later hashes, equals the chain in the checkpoint.</li>
<li>The frame decodes, is not an action type, and its time is not earlier than the stream's start minus 30 seconds.</li>
</ol>
<p>Change the frame, its index, a later frame or the checkpoint and the chain or the signature fails. The receipt records history, not permission to act: it does not run the replay checks or the stream state.</p>

<h2>Send them</h2>
${pre(STAMP_MANY_TS)}
${pre(STAMP_MANY_PY)}
<p>Up to 100 wires go in one request, and more go as several requests in order, stopping at the first that is not stamped. Each new message is one stamp, and a repeat of a message VERNOT Cloud already stamped returns its original receipt.</p>

<h2>Limits</h2>
<ul>
<li><code>stamp-many</code> is a VERNOT Cloud route. The open code builds the wires, and checks nothing about billing. These wires hold the whole message: an owner must first turn on full stamps on the Security page, and the agent's key must be registered with <code>NB</code> or <code>NS</code> in its <code>formats</code>.</li>
<li>Keep the wires you stamp. A receipt holds a hash, and a stream stamp is only checkable with the frame.</li>
<li>Test vectors are in <code>test-vectors/vernot-stream-stamp.json</code>. The spec is Section 10.4.4, which is still a draft.</li>
</ul>
<p>More: <a href="/blog/what-a-vernot-stamp-proves-and-what-it-does-not.html">what a stamp proves</a> · <a href="/blog/stamp-ai-agent-messages-without-blocking-the-agent.html">stamping without blocking the agent</a>.</p>`,
},
{
  slug: "catch-a-split-view-of-the-receipt-log-witness-and-monitor",
  title: "Catch a split view of the receipt log: witnesses and a free public monitor",
  seoTitle: "Catch a split view of a transparency log: VERNOT witness cosigning and the free public checkpoint monitor",
  description: "A log can show two clients two different histories. VERNOT 0.3.0 adds a witness that cosigns only consistent checkpoints, a checkpoint monitor that reports two views of one size, and the client options to use them. What they catch and what they do not.",
  summary: "A signed checkpoint says what the log showed you. A witness and a monitor check that it showed everyone the same thing.",
  date: d,
  tldr: `<p>A receipt log signs checkpoints. A dishonest log could sign two different checkpoints of the same size and show each to a different client. A witness cosigns a checkpoint only as an extension of the last one it cosigned, and refuses a second checkpoint of the same size with a different root. A monitor takes the signed checkpoints that clients were shown, including ones never anchored, and reports <code>equivocation</code> when two views of one size disagree. VERNOT 0.3.0 has both as code, and VERNOT Cloud runs a free public monitor. Nothing changes for you unless you turn the checks on.</p>`,
  faq: [
    ["What is a split view?", "The log shows one client a checkpoint with one root and another client a checkpoint of the same size with a different root. Each client sees a valid signature, so neither notices alone."],
    ["Does VERNOT Cloud run a witness for other people?", "Not yet. The witness server is open code that you or another party can run. VERNOT Cloud runs the free public monitor."],
    ["What does the monitor see?", "Only signed checkpoints that clients choose to hand it. It keeps one per log and size, and keeps both notes as evidence if two disagree. It does not see messages."],
    ["Is this on by default?", "No. Nothing changes unless you turn it on in the gateway, the CLI or the MCP kit."],
    ["Does a clean monitor prove the log is honest?", "No. It proves that no two checkpoints it was given disagree. A view that was never handed to the monitor stays invisible."],
  ],
  body: `
<h2>The problem</h2>
<p>Signed checkpoints and inclusion proofs show that a receipt is in the log you were shown. They do not show that every other client was shown the same log. Hourly anchors help, but a view served to one client and never anchored is invisible.</p>

<h2>A witness</h2>
<p>The witness server (<code>WitnessService</code>, the C2SP add-checkpoint protocol) cosigns a checkpoint only if it extends the last one it cosigned. It refuses a second checkpoint of the same size with a different root, keeps both signed notes as evidence, and keeps its state across a restart. A client can then insist on a cosignature before it relies on a receipt.</p>

<h2>A monitor</h2>
<p>The checkpoint monitor takes signed checkpoints from clients, including ones that were never anchored. It checks the log's signature before storing anything, keeps one checkpoint per log and size, and answers <code>equivocation</code> if two views of one size disagree. The monitor code is open. VERNOT Cloud runs a free public monitor on <code>api.vernot.dev</code>, and <code>GET /api/vernot/trust-keys</code> lists its address as <code>monitor_url</code>.</p>

<h2>Turn it on</h2>
<ul>
<li><b>Gateway:</b> the <code>stamp.checkpoints</code> option. <code>requireWitness</code> fails a stamp closed with <code>witness_missing</code>, <code>monitorUrl</code> hands each new checkpoint to a monitor, and <code>onConflict: "halt"</code> stops stamping on a split view.</li>
<li><b>Python CLI:</b></li>
</ul>
${pre(VERIFY_WITNESS)}
<ul>
<li><b>MCP kit:</b> set <code>VERNOT_MONITOR_URL</code> and the <code>vernot_report_checkpoint</code> tool appears.</li>
</ul>

<h2>What this does not do</h2>
<ul>
<li>A monitor that was never handed a checkpoint cannot compare it. The more clients report, the less room a log has to lie.</li>
<li>A witness that loses its state must be a new witness with a new key. That is an operator duty, and the code cannot tell that state was lost while the key stayed the same.</li>
<li>VERNOT Cloud does not yet run a witness for third parties, and the COSE and SCITT form of a receipt is design only.</li>
</ul>
<p>More: <a href="/blog/verify-vernot-receipts-without-vernot-cloud.html">verifying without VERNOT Cloud</a>.</p>`,
},
{
  slug: "vernot-ml-dsa-ml-kem-pass-nist-acvp-demo-vectors",
  title: "VERNOT's ML-DSA-44 and ML-KEM-768 pass NIST ACVP demo test vectors",
  seoTitle: "VERNOT ML-DSA-44 and ML-KEM-768 pass NIST ACVP test vectors (demo server): what that means and what it is not",
  description: "We ran VERNOT's ML-DSA-44 and ML-KEM-768 through NIST's ACVP demo server: 267 cases, no failures. What the run covered and why it is not a FIPS validation.",
  summary: "A test run against NIST's own vectors. It is informal: not a CAVP certificate and not a FIPS 140-3 validation.",
  date: d,
  tldr: `<p>On 8 December 2026 we ran VERNOT's ML-DSA-44 and ML-KEM-768 code against the NIST ACVP demo server. ML-DSA-44 key generation, signature generation and signature verification, and ML-KEM-768 key generation and encapsulation/decapsulation, all passed: 267 test cases, 0 failures. VERNOT passes NIST ACVP test vectors on the demo server. This is not an algorithm validation certificate and not a FIPS 140-3 module validation, and it does not say the whole product is validated.</p>`,
  faq: [
    ["Is VERNOT NIST certified?", "No. The demo server is an informal test environment. We have no CAVP certificate and no FIPS 140-3 module validation, and we do not say VERNOT is certified or validated."],
    ["Which algorithms were tested?", "ML-DSA-44 (key generation, signature generation, signature verification) and ML-KEM-768 (key generation, encapsulation and decapsulation), at the NIST test revisions FIPS204-tr1 and FIPS203-tr1."],
    ["Does it cover keys held in AWS KMS?", "No. VERNOT Cloud signs with AWS KMS for its production keys, and that signing is AWS's code. We tested the code in the open SDK."],
    ["Why does it matter?", "It shows our implementations agree with NIST's own vectors for the algorithms VERNOT uses, and the run is repeatable from the open harness."],
  ],
  body: `
<h2>What we ran</h2>
<p>NIST's Automated Cryptographic Validation Protocol (ACVP) lets an implementation fetch test vectors from a server, compute the answers and send them back. The demo server is NIST's open test environment. On 8 December 2026 we ran five vector sets from a harness in the VERNOT repository:</p>
<div class="scroll"><table><thead><tr><th scope="col">Algorithm</th><th scope="col">Tested</th></tr></thead><tbody>
<tr><td>ML-DSA-44 (FIPS 204)</td><td>Key generation, signature generation, signature verification</td></tr>
<tr><td>ML-KEM-768 (FIPS 203)</td><td>Key generation, encapsulation and decapsulation</td></tr>
</tbody></table></div>
<p>All five passed: 267 test cases and no failures.</p>

<h2>What it is not</h2>
<ul>
<li>The demo server is informal. It does not issue a certificate.</li>
<li>It is not a CAVP algorithm validation, and not a FIPS 140-3 module validation. VERNOT is not NIST certified or validated.</li>
<li>It tests the algorithm code in the open SDK. The production signing keys of VERNOT Cloud live in AWS KMS, which is AWS's code and was not part of this run.</li>
<li>ML-DSA-65, ML-DSA-87 and HKDF were not covered.</li>
</ul>
<p>The parameter set ML-DSA-44 and the use of ML-DSA at all are explained in <a href="/blog/vernot-is-open-prove-what-ai-agents-said-and-did.html">what VERNOT is</a>.</p>
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
},
];
