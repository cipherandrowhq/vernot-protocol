// Stamp posts (John, 11 Dec 2026): what a stamp proves, checking receipts without VERNOT Cloud, and stamping
// without blocking an agent. Claims checked against docs/spec/VERNOT-SPEC.md 10.4 and 10.4.1,
// docs/vernot/VERIFY-WITHOUT-CLOUD.md, docs/vernot/OUTAGES.md, src/vernot/stampQueue.ts, session.ts and
// release/vernot-open/template/CHANGELOG.md (0.2.1).
import { SITE } from "./site.mjs";

const L = SITE.launch;
const d = L ? "2026-12-11" : SITE.postDate;
const ANCH = SITE.anchoring;
const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

const VERIFY_ONE = `vernot verify receipt 1234.json --wire 1234.wire --trust trust.json
1234.json  ok  log_index 1234  attested 2026-12-11T17:53:14.971Z`;

const VERIFY_DIR = `vernot verify dir receipts/ --wires wires/ --trust trust.json
0.json  ok  log_index 0  attested 2026-12-11T17:53:14.971Z
2.json  ok, wire missing  log_index 2  attested 2026-12-11T17:53:15.012Z
3 receipts: 2 ok, 1 wire missing, 0 wire mismatch, 0 failed`;

const BG_CODE = `import { Stamper, SessionStamper } from "@vernotprotocol/sdk";

const stamper = new Stamper({ apiUrl: "https://api.vernot.dev", apiKey, signerPublicKey: me.publicKey,
                              mode: "background", onError: (id, why) => log.warn("no receipt", id, why) });

const out = await stamper.stamp(envelope);   // { status: "pending" } at once, no network call

const session = new SessionStamper(v, { stamper });
await session.start();                       // signs the opening message
for (const env of messages) session.add(env); // hash chain, local only
await session.end();                         // signs the count and the chain head
const proof = await session.flush();         // both receipts, once they land
await stamper.close();                       // at shutdown: send what is due, report what is left`;

const PY_QUEUE = `from vernot import Stamper, JsonFileStampStore

stamper = Stamper("https://api.vernot.dev", api_key, signer_public_key=me.public_key,
                  store=JsonFileStampStore("stamps.json"), mode="background")
stamper.start()   # retries queued stamps in the background`;

export const STAMP_POSTS = [
{
  slug: "what-a-vernot-stamp-proves-and-what-it-does-not",
  title: "What a VERNOT stamp proves, and what it does not",
  seoTitle: "What a VERNOT stamp proves: signer, key status and the time VERNOT Cloud first saw a message",
  description: "A stamp is a receipt from VERNOT Cloud. It proves which key signed which bytes, that the key was active, and the time we first saw the message. It does not prove what the work was, who held the key or that the message is true.",
  summary: "One receipt, four claims. The stamp time is our clock, held to within 60 seconds by the log, and checked from outside by hourly anchors.",
  date: d,
  tldr: `<p>A stamp is a receipt from VERNOT Cloud for one signed message. It says which key signed which bytes, that the key was active at the time, and that VERNOT Cloud first saw the message at that time. The time is our server clock, not the sender's, and the receipt log refuses a time more than 60 seconds from its own clock. ${ANCH ? "Every hour, outside timestamp services date the log, so the time does not rest on our word alone. " : ""}A stamp does not prove the work happened then, that the content is true, or who held the key.</p>`,
  faq: [
    ["What time does a stamp record?", "The time VERNOT Cloud first saw the message, from our server clock. The sender cannot choose it. The log refuses an attestation time more than 60 seconds from its own clock."],
    ["Does a stamp prove when the work happened?", "No. A message can be signed long after the work, or stamped long after it was signed. The stamp says the signed bytes existed, and passed the checks, by that time."],
    ["What does a stamp check?", "Two things: the signature verifies, and the signer key was active at the stamp time. Content rules, freshness, replay and the recipient are the receiver's job."],
    ["Can VERNOT Cloud read my message?", "Not with a blind stamp, the default. The request holds the key id, a 64 byte digest and the signature. The log keeps hashes, key ids, results and times, never message text."],
    ["Is a stamp enough on its own as evidence?", "No. Keep the signed message too. A receipt holds only a hash, so without the wire it proves that some message with that digest existed."],
  ],
  body: `
<h2>Four claims in one receipt</h2>
<div class="scroll"><table><thead><tr><th scope="col">The receipt says</th><th scope="col">How you check it</th></tr></thead><tbody>
<tr><td>This key signed these exact bytes</td><td>Verify the signature, with the wire in hand</td></tr>
<tr><td>The key was registered and active at the stamp time</td><td>Resolve the key yourself and judge it at that time</td></tr>
<tr><td>VERNOT Cloud first saw the message at this time</td><td>Check the attester signature and the log's inclusion proof and signed checkpoint</td></tr>
<tr><td>The entry sits in an append-only log</td><td>Verify the Merkle proof under a checkpoint you pinned</td></tr>
</tbody></table></div>

<h2>Whose clock</h2>
<p>The time is <code>attested_at</code>, taken from our server clock when the stamp is made. The sender does not supply it. The receipt log does not trust the attester's clock either: it refuses an <code>attested_at</code> more than 60 seconds from its own. ${ANCH ? "Both clocks are still ours, which is why we also anchor the log: every hour its signed checkpoint is dated by two RFC 3161 authorities and OpenTimestamps (<a href=\"/blog/receipt-log-anchored-hourly-outside-timestamps.html\">how to check one</a>). An anchor shows the log existed by that hour. It does not turn a stamp into a time-of-day proof finer than the hour." : "Both clocks are still ours. We do not claim an outside time source for a stamp."}</p>

<h2>What a blind stamp sends</h2>
<p>With a blind stamp the client computes the ML-DSA message representative <code>mu</code> of FIPS 204 and sends the key id, <code>mu</code> and the signature. The attester checks that the key signed <code>mu</code> and was active, and the receipt records the SHA-256 of <code>mu</code>. It sees no type, content, message id, timestamp or recipient, so it cannot check freshness, replay, the recipient or any content rule. The verifier, who holds the wire, checks those.</p>
<p>Two rules follow from this:</p>
<ul>
<li><b>Unguessable ids.</b> Anyone holding a blind request can test a guessed message by recomputing <code>mu</code>. So a signer that stamps blind must use a message id with at least 96 bits from a CSPRNG (the SDKs use 128). Counter ids, derived ids and the 7 byte compact id are refused with <code>blind_low_entropy_id</code>. A long id built from a counter or a clock does not count.</li>
<li><b>Keep the wire.</b> A blind receipt proves nothing without the wire it was made for, and we never have it. Keep every wire as long as you keep its receipt.</li>
</ul>
<p>This is not a blind signature: the log sees <code>mu</code> and can link it to the receipt it issued. Redactable trails add one more rule: a value that is not I-JSON (an integer beyond 2<sup>53</sup> - 1) is refused with <code>not_ijson</code>. Pass 64 bit counts and ids as decimal strings.</p>

<h2>What a stamp does not prove</h2>
<ul>
<li>When the work happened. Only when we first saw the signed bytes.</li>
<li>That the content is true or the decision was right.</li>
<li>That a person was behind the key. That depends on how the key is held.</li>
<li>That a message was not also sent elsewhere, or read by a recipient. A stamp is not delivery.</li>
<li>Anything about a message you no longer hold. See <a href="/blog/verify-vernot-receipts-without-vernot-cloud.html">checking receipts without VERNOT Cloud</a>.</li>
</ul>
<p>More: <a href="/blog/non-repudiation-for-ai-agents.html">what a signature proves, and what it does not</a> · <a href="/blog/blind-stamping-only-a-fingerprint-leaves.html">blind stamping</a>.</p>`,
},
{
  slug: "verify-vernot-receipts-without-vernot-cloud",
  title: "Verify your receipts without us: what to save if VERNOT Cloud is gone",
  seoTitle: "Verify VERNOT receipts offline: what to save and how to check a receipt or a folder without VERNOT Cloud",
  description: "A receipt is a signed statement plus a Merkle proof, so it checks with public keys and files you hold. What to save now, how to check one receipt or a whole folder offline, and what you lose if the service stops.",
  summary: "Receipts are built to outlive the service. Save seven things now and the checks run on your own machine.",
  date: d,
  tldr: `<p>A receipt is a signed statement plus a Merkle inclusion proof under a signed log checkpoint. Everything needed to check it is public keys and files you hold, so it keeps checking if VERNOT Cloud stops answering, changes hands or you leave. Save the wires you sign, the receipts, a trust file, your signers' key records, a revocation snapshot${ANCH ? " and the anchor records" : ""}. Then the <code>vernot</code> command (Python, in the <code>vernot</code> package from 0.3.0) checks one receipt or a folder fully offline. You lose new stamps and revocations after your last snapshot, nothing else.</p>`,
  faq: [
    ["Does checking a receipt call VERNOT Cloud?", "No. The check runs offline against the trust file, the receipt and the wire you saved. It never calls VERNOT Cloud or any other service."],
    ["What is the most important thing to save?", "The wire of every message you sign. A receipt holds only a hash, and with blind stamps we never see the message. Without the wire the receipt is valid, but you cannot show what was signed."],
    ["What do I lose if VERNOT Cloud disappears?", "New stamps, new checkpoints and new anchors, and revocations recorded after your last snapshot of the feed. Receipts you hold keep checking."],
    ["Is the vernot command published yet?", "Yes, in Python: pip install vernot (0.3.0 or later) gives you the vernot command. The TypeScript SDK has no vernot command in the npm package; verifyReceipt in the TypeScript SDK does the same check for one receipt. Version 0.2.1 and earlier do not have the command."],
    ["Is the Bitcoin part of an anchor checked offline?", "No. The command checks the shape of the OpenTimestamps file and prints the ots verify command to run with the OpenTimestamps client."],
  ],
  body: `
<h2>What to save, and where it comes from</h2>
<div class="scroll"><table><thead><tr><th scope="col">Save</th><th scope="col">Why</th></tr></thead><tbody>
<tr><td>Every wire you sign</td><td>A receipt holds only a hash. You are the only one who has the message</td></tr>
<tr><td>Every receipt</td><td>The attestation, signature, inclusion proof and checkpoint</td></tr>
<tr><td>A trust file</td><td>The attester, receipt log, registry and revocation log public keys. The open trust-keys endpoint answers with one</td></tr>
<tr><td>Your signers' key records</td><td>Whether each agent key was trusted at the receipt's time</td></tr>
<tr><td>A revocation feed snapshot</td><td>Revocations recorded before the service went away</td></tr>
${ANCH ? `<tr><td>Anchor records</td><td>Outside time-stamps over the log checkpoints, so a receipt's time does not rest on our keys alone</td></tr>` : ""}
</tbody></table></div>
<p>Save wires and receipts as you go, key records when a key is added or rotated${ANCH ? ", and the feed and anchors daily" : ", and the feed daily"}. Keep the copies somewhere we do not control.</p>

<h2>Check one receipt, or a folder</h2>
<p>The <code>vernot</code> command is in the Python package from 0.3.0 (<code>pip install vernot</code>). In TypeScript, <code>verifyReceipt</code> checks one receipt and its wire.</p>
${pre(VERIFY_ONE)}
<p>In order, the check covers: the attester key and its status at the receipt time, the attestation signature, that the wire is the one attested (for a blind receipt, the wire is turned into its blind request with the signer's public key and the SHA-256 of <code>mu</code> is compared), the signer's key status, the signer's own signature on the wire, the inclusion proof and the signed checkpoint.${ANCH ? " With <code>--anchors</code> it also checks two or more RFC 3161 tokens under pinned authorities, and a Sigstore Rekor entry when you set one." : ""}</p>
${pre(VERIFY_DIR)}
<p>Wires are matched by digest, so file names do not matter. A receipt whose wire is missing is valid, and the exit code is 1 unless you pass <code>--warn-missing-wires</code>. A wire that does not match is reported as <code>wire mismatch</code>.</p>

<h2>What you lose, and what you keep</h2>
<ul>
<li>You keep every receipt you hold, for as long as you keep the files above.${ANCH ? " Anchors already made keep dating them." : ""}</li>
<li>You lose new stamps${ANCH ? ", new checkpoints and new anchors" : " and new checkpoints"}.</li>
<li>A key revoked after your last feed snapshot is judged with what you saved. The result says when the feed was last checked.</li>
</ul>

<h2>Limits</h2>
<ul>
<li>The <code>vernot</code> command is not in a published package yet. Today it runs from the SDK sources, and <code>verifyReceipt</code> in the open TypeScript SDK checks one receipt and its wire. The Python SDK has the same command in its sources and ships it with its next PyPI release.</li>
${ANCH ? "<li>Bitcoin confirmation of an OpenTimestamps file is not checked offline.</li>" : ""}
<li>A verifier that resolves keys live from the hosted registry fails closed when it cannot reach it. Pin the keys you depend on.</li>
</ul>
<p>Related: <a href="/blog/what-a-vernot-stamp-proves-and-what-it-does-not.html">what a stamp proves</a> · <a href="/blog/vernot-cloud-receipt-log-no-storage-limit.html">the receipt log</a>.</p>`,
},
{
  slug: "stamp-ai-agent-messages-without-blocking-the-agent",
  title: "Stamp without blocking your agent: background and session stamping",
  seoTitle: "Background and session stamping in VERNOT 0.2.1: stamp AI agent messages without waiting on the network",
  description: "VERNOT 0.2.1 adds background stamping and session stamps. stamp() returns at once, a retry queue sends it, and a retried request is billed once. What happens in an outage, and what the queue does not promise.",
  summary: "Signing and verifying never touch the network. With 0.2.1 the stamp does not either, and an outage delays receipts instead of messages.",
  date: d,
  tldr: `<p>VERNOT 0.2.1 adds a background mode to the <code>Stamper</code> and a <code>SessionStamper</code>. In background mode <code>stamp()</code> only queues the stamp and returns <code>pending</code> with no network call; a worker sends it and retries with backoff. Each retry carries the same <code>Idempotency-Key</code>, so a request whose first answer was lost is not billed twice. A session stamps its opening and closing messages and hash chains everything between. If VERNOT Cloud is down, messages still go out and receipts arrive late.</p>`,
  faq: [
    ["Does stamping slow my agent loop?", "Not in background mode. stamp() queues and returns, about 0.07 ms in our TypeScript benchmark. Signing and verifying already make no network call."],
    ["What happens if VERNOT Cloud is down?", "In the default best_effort mode the message has already left. Its receipt arrives late, once the service is back. Our side being down is a 503 with Retry-After, never a refusal, so clients retry."],
    ["Can a retry be billed twice?", "No. Every attempt for one message carries the same Idempotency-Key, so a retry whose first answer was lost returns the original receipt."],
    ["Can a queued stamp still be lost?", "Yes, in some cases. The default queue is in memory, so stamps still queued when the process exits are gone. Use a durable store to keep them. A refused stamp, a reached monthly cap or a full queue is counted in stats().dropped and passed to onError."],
    ["What does a session stamp prove?", "That these messages, in this order, were held between two stamped messages. It does not date each message. Verify each message's own signature as usual."],
  ],
  body: `
<h2>Background mode</h2>
${pre(BG_CODE)}
<p>The queue is retried with exponential backoff and jitter. Refusals (a bad signature, a revoked key, a reached cap) are never retried, because they can never succeed. At shutdown <code>close()</code> sends what is due and returns how many are still pending.</p>

<h2>Retries are billed once</h2>
<p>Every attempt for one message carries an <code>Idempotency-Key</code>: the hex of <code>mu</code> for a blind stamp, the message id plus the signer key id for a full NQ2 or NQ3 stamp. ML-DSA signing is hedged, so signing the same content again gives new bytes, and a key based on the bytes would not match. The service keeps the key for the same window as its retry dedupe, and answers <code>409 idempotency_key_reused</code> if one key arrives with a different message.</p>

<h2>Sessions: two receipts for a whole run</h2>
<p>A <code>SessionStamper</code> signs an opening message, hash chains each message the session sends or receives (<code>h(i) = SHA-256(h(i-1) || SHA-256(message i))</code>, locally and with no network), then signs a closing message naming the count and the chain head. Only those two go to VERNOT Cloud. <code>verifySession</code> fails if any message was changed, removed, added or reordered. The same applies to <code>stamp: "ends"</code> on a trail, which stamps the first record and the sealed last one. A session counts as two receipts.</p>

<h2>What happens in an outage</h2>
<div class="scroll"><table><thead><tr><th scope="col">Situation</th><th scope="col">Answer</th><th scope="col">Retry</th></tr></thead><tbody>
<tr><td>Receipt log busy</td><td>503, Retry-After 1 s</td><td>Yes</td></tr>
<tr><td>Log or attester down</td><td>503, Retry-After 30 s</td><td>Yes</td></tr>
<tr><td>Over the per-minute rate</td><td>429</td><td>Yes</td></tr>
<tr><td>Monthly cap reached</td><td>402</td><td>No</td></tr>
<tr><td>Message refused</td><td>422 with a reason</td><td>No</td></tr>
</tbody></table></div>
<p>Signing and verifying keep working throughout. In <code>required</code> mode a message waits for its receipt and is not sent without one, so an outage stops those messages. Use it only where an unstamped message must never leave, such as a payment a counterparty will honour only with a receipt.</p>

<h2>Keep the queue on disk</h2>
${pre(PY_QUEUE)}
<p>The self-hosted gateway keeps its queue on disk when <code>VERNOT_GATEWAY_RECEIPT_DIR</code> is set, and retries from 15 s up to 15 minutes. Without it the queue is in memory, and the startup log says so.</p>

<h2>Limits</h2>
<ul>
<li>A late stamp records the time VERNOT Cloud first saw the message, which can be long after it was signed. See <a href="/blog/what-a-vernot-stamp-proves-and-what-it-does-not.html">what a stamp proves</a>.</li>
<li>A memory queue is lost on exit. A full queue (10,000 by default) drops new stamps and reports them.</li>
<li>Keep your own copy of every wire you sign. We never have it.</li>
</ul>
<p>More: <a href="/blog/vernot-cloud-receipt-log-no-storage-limit.html">the receipt log</a> · <a href="/blog/verify-vernot-receipts-without-vernot-cloud.html">checking receipts without us</a>.</p>`,
},
];
