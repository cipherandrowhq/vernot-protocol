// High volume: batch signing (spec 8.6) and stream signing (spec 8.7). APIs are in the reference
// library (src/vernot); spec text is spec Sections 8.6 and 8.7.

import { SITE } from "./site.mjs";
import { HV } from "./levels.mjs";

const n = x => x.toLocaleString("en-US");
const ms = x => x >= 1 ? x.toFixed(1) : x.toFixed(2);
const [b256, b4k] = HV.batch, [s256, s4k] = HV.stream;

export const highVolume = {
  path: "high-volume.html", side: true,
  title: "High volume: batch and stream signing",
  description: "When to sign each VERNOT message on its own, when to batch logs under one signature, and when to stream telemetry and teleoperation with signed checkpoints. Opt in, with code for TypeScript and Python.",
  schema: ["org", "techarticle"], crumbs: [["High volume"]],
  body: `
<p class="eyebrow">Opt in, in spec v0.1</p>
<h1>High volume</h1>
<p class="lede">Every message gets its own signature by default. When an agent sends thousands of log lines or a robot streams telemetry, two opt in modes sign many messages at once: batches for records, streams for live channels.</p>

<h2>The three modes at a glance</h2>
<div class="scroll"><table>
<thead><tr><th></th><th>One by one (default)</th><th>Batch</th><th>Stream</th></tr></thead>
<tbody>
<tr><th scope="row">Use it for</th><td>Actions: tool calls, approvals, payments, deals</td><td>Records kept for later: logs, audit events, events sent in bursts</td><td>A live channel to one receiver: telemetry, sensor readings, teleoperation</td></tr>
<tr><th scope="row">Signatures</th><td>One per message</td><td>One per batch, up to 65,536 messages</td><td>One per checkpoint, at least every second or every 256 frames</td></tr>
<tr><th scope="row">Wait before a message counts as verified</th><td>None</td><td>None once you hold the message and its proof. The sender waits to fill the batch.</td><td>Until the next checkpoint covers it: up to about a second</td></tr>
<tr><th scope="row">Signing time per message</th><td>${ms(HV.single.sign_ms_per_msg)} ms</td><td>${ms(b4k.sign_ms_per_msg)} to ${ms(b256.sign_ms_per_msg)} ms</td><td>${ms(s4k.sign_ms_per_msg)} to ${ms(s256.sign_ms_per_msg)} ms</td></tr>
<tr><th scope="row">Bytes per message</th><td>${n(HV.single.bytes_per_msg)}</td><td>${n(b256.bytes_per_msg)} to ${n(b4k.bytes_per_msg)}: each message keeps the signature and its proof, so batches save time, not bytes</td><td>${n(s4k.bytes_per_msg)} to ${n(s256.bytes_per_msg)}: frames carry no signature of their own</td></tr>
<tr><th scope="row">Can a receiver check one message alone?</th><td>Yes</td><td>Yes, with its short proof</td><td>No: it needs the chain of frames and a checkpoint</td></tr>
<tr><th scope="row">Allowed for actions?</th><td>Yes</td><td>No, refused</td><td>No, refused</td></tr>
</tbody></table></div>
<p class="small">Measured with one ${n(HV.n_bytes)} byte N log message on Node ${HV.node.replace(/^v/, "")}, ML-DSA-44 in JavaScript. Batch rows are 256 and 4,096 messages; stream rows are 256 and 4,096 frames at one frame every ${s256.frame_ms} ms. Your numbers will differ by machine and message size.</p>

<h2>Which one should I use?</h2>
<ul>
<li><b>Is the message an action that something will act on, or pay for?</b> Sign it on its own. This is the default and needs no opt in.</li>
<li><b>Is it a record you will read later, and it comes in bursts or piles up?</b> Use a <b>batch</b>. You pay one signature for thousands of messages and every line stays checkable by itself.</li>
<li><b>Is it a steady flow from one sender to one receiver where a one second delay is fine?</b> Use a <b>stream</b>. It is the smallest and cheapest per message.</li>
<li><b>Not sure?</b> Sign one by one. A slower mode that is right beats a faster one that refuses a message you needed.</li>
</ul>

<h2>The smallest working example of each</h2>
<p>Both modes are opt in on both sides; the <a href="#turn-on">section below</a> shows how. Assume <code>v</code> is your SDK instance and <code>auditor</code> and <code>robot</code> are known peers.</p>
<h3>Batch: sign many, check one</h3>
<pre><code>// TypeScript
const wires = await v.signBatch(lines.map(msg =&gt; ({ msg, to: auditor.keyId })));  // one signature
const r = await rx.verifyBatch(wires[0]);                                          // r.verified, r.msg

# Python
wires = v.sign_batch([(msg, auditor.key_id) for msg in lines])
r = rx.verify_batch(wires[0])</code></pre>
<h3>Stream: send frames, get them back once a checkpoint covers them</h3>
<pre><code>// TypeScript
const s = v.openStream(robot.keyId);
send(s.open());
for (const reading of readings) s.frame(reading).forEach(send);   // frames
const c = s.flush(); if (c) send(c);                                // checkpoint, about every second
send(s.end());

# Python
s = v.open_stream(robot.key_id)
send(s.open())
for reading in readings:
    for rec in s.frame(reading):
        send(rec)
send(s.end())</code></pre>

<h2>How does a batch work?</h2>
<p>The signer builds a Merkle tree over the messages, the same tree Certificate Transparency uses (RFC 9162), and signs its root once. Each message travels with its proof, so a receiver can check one log line without the rest of the batch. Each message keeps its own recipient, id and timestamp, and replay checks still apply to each one.</p>
<p>Batches never carry <code>tool_call</code>, <code>approval_granted</code>, <code>approval_denied</code>, <code>deal_accept</code> or <code>contract_award</code>. The signer refuses them and so does the verifier.</p>

<h2>How does a stream work?</h2>
<p>The sender signs an opening checkpoint, then sends frames that are each chained to the one before. Every second or so it signs a checkpoint over the chain. The receiver holds frames until a checkpoint covers them and only then hands them on as verified. A missing, repeated or reordered frame ends the stream, and so does a stream that stops without its signed end.</p>
<p>The cost is a short wait: a frame is usable when the next checkpoint arrives, at most about a second later. If a message cannot wait, send it on its own.</p>

<h2 id="turn-on">Turn it on</h2>
<p>Both modes are off by default on both sides. The sender lists <code>NB</code> (batch) or <code>NS</code> (stream) in the formats of its public key record, and the receiver sets <code>allowBatch</code> or <code>allowStream</code>. Anything else is refused with <code>format_not_allowed</code>.</p>

<h3>Full example, sender and receiver: TypeScript</h3>
<pre><code>// sender: list NB and NS in your key record
const record = { ...publicRecord(me), formats: ["NQ", "NB", "NS"] };
const v = vernot({ identity: me, peers: [] });

// a batch of log lines: one wire per message
const wires = await v.signBatch(lines.map(msg =&gt; ({ msg, to: auditor.keyId })));

// a telemetry stream
const s = v.openStream(robot.keyId);
send(s.open());
for (const reading of readings) s.frame(reading).forEach(send);
setInterval(() =&gt; { const c = s.flush(); if (c) send(c); }, 1000);
send(s.end());

// receiver: opt in, then verify
const rx = vernot({ identity: robot, peers: [record], allowBatch: true, allowStream: true });
// r.verified, r.msg
const r = await rx.verifyBatch(wires[0]);
const inbound = rx.receiveStream();
for (const rec of incoming) {
  // step.delivered: covered frames only
  const step = await inbound.push(rec);
}</code></pre>

<h3>Full example, sender and receiver: Python</h3>
<pre><code># sender: list NB and NS in your key record
v = Vernot(me, peers=[])
wires = v.sign_batch([(msg, auditor.key_id) for msg in lines])

s = v.open_stream(robot.key_id)
send(s.open())
for reading in readings:
    for rec in s.frame(reading):
        send(rec)
# call s.flush() every second while frames wait
send(s.end())

# receiver: opt in, then verify
rx = Vernot(robot, peers=[record], allow_batch=True, allow_stream=True)
# r.verified, r.msg
r = rx.verify_batch(wires[0])
inbound = rx.receive_stream()
for rec in incoming:
    # step.delivered: covered frames only
    step = inbound.push(rec)</code></pre>

<p>The MCP server's <code>vernot_verify</code> tool takes <code>allow_batch</code> for batch signed log messages.</p>

<h2 id="latency">Latency: does stamping slow an agent loop?</h2>
<p>No, if you set it up this way. Signing and verifying run in your process with no network call. A stamp from VERNOT Cloud is optional and is the only step that goes over the network, so keep it out of the loop:</p>
<ul>
<li><b>Background stamps.</b> <code>new Stamper({ ..., mode: "background" })</code> (Python <code>Stamper(..., mode="background")</code>) makes <code>stamp()</code> only queue the stamp and return <code>pending</code>. A background worker sends the queue and retries with backoff when the service is slow or down. <code>flush()</code> sends what is due; call <code>close()</code> at shutdown to send the rest. A stamp that can never get a receipt (refused, cap reached, queue full) is counted in <code>stats().dropped</code> and passed to <code>onError</code>, never dropped silently.</li>
<li><b>Session stamps.</b> <code>SessionStamper</code> stamps a session's start and end only. Each message in between is hash chained on your machine; the signed closing message names the message count and the chain head, so two receipts cover the whole session. <code>verifySession</code> (Python <code>verify_session</code>) checks a list of messages against the two signed messages and their receipts, and fails if any message was changed, removed, added or reordered. A session stamped this way counts as two receipts.</li>
<li><b>Trails from the framework wrappers.</b> LangChain, OpenAI Agents, Google ADK, CrewAI and the other wrappers stamp beside the agent by default. <code>stamp: "ends"</code> (Python <code>stamp="ends"</code>) stamps only the first record and the sealed closing record, which chains to every record before it.</li>
<li><b>When to wait.</b> Use <code>stamp: "required"</code> only for steps that must not run without a receipt, such as a payment or an approval.</li>
</ul>
<pre><code>// TypeScript
const stamper = new Stamper({ apiUrl, apiKey, signerPublicKey: me.publicKey, mode: "background" });
const session = new SessionStamper(v, { stamper });
await session.start();
for (const env of messages) session.add(env);  // local hashing, no network
await session.end();
const proof = await session.flush();            // the two receipts, once they land

# Python
session = SessionStamper(v, stamper=Stamper(api_url, api_key, signer_public_key=me.public_key))
session.start()
for env in messages:
    session.add(env)
session.end()
proof = session.flush()</code></pre>
<p>What the loop waits for, measured on a cloud VM (4 vCPU Intel Xeon at 2.3 GHz), median of 500 runs, one short agent message:</p>
<div class="scroll"><table>
<thead><tr><th>Step</th><th>TypeScript (Node 22)</th><th>Python 3.13</th></tr></thead>
<tbody>
<tr><th scope="row">Sign, ML-DSA-44</th><td>3.2 ms</td><td>0.5 ms</td></tr>
<tr><th scope="row">Verify, ML-DSA-44</th><td>1.2 ms</td><td>0.13 ms</td></tr>
<tr><th scope="row">Sign, hybrid ML-DSA-44 + Ed25519</th><td>5.0 ms</td><td>0.6 ms</td></tr>
<tr><th scope="row">Verify, hybrid ML-DSA-44 + Ed25519</th><td>2.4 ms</td><td>2.9 ms</td></tr>
<tr><th scope="row"><code>stamp()</code> in background mode</td><td>0.07 ms</td><td></td></tr>
<tr><th scope="row"><code>SessionStamper.add</code></td><td>0.4 ms</td><td></td></tr>
</tbody></table></div>
<p class="small">TypeScript runs ML-DSA in JavaScript (@noble/post-quantum); Python uses the cryptography library. Run <code>npx tsx benchmark/latency-sign-verify.ts</code> in the reference repo for your own numbers. VERNOT Cloud can also collect stamps for a short window and sign them as one batch; a batched receipt checks offline the same way. Background stamps and session stamps are in the SDK from 0.2.1.</p>

<h2>How is it billed?</h2>
<p>Signing and verifying are free, in any mode. We count receipts: each message logged with its own receipt is one receipt, however it arrives (alone, in a batch, in a stream, or many in one call). Stamping a chain head or Merkle root (session stamps, trail ends) is one stamp and covers everything under it; you then keep the items and their proofs yourself. Stamp each item when you want each item to have its own receipt. See <a href="${SITE.cloud}/pricing.html">pricing</a>.</p>

<h2>What does the receiver learn?</h2>
<p>A batch proof shows hashes of other messages in the same batch. They reveal the batch size and that the messages share a signer, not their content. A stream checkpoint covers only that stream.</p>

<p>The full rules are sections 8.6 and 8.7 of spec v0.1, still in review. The <a href="/spec.html">specification</a> page will carry them once they are final.</p>
`,
};
