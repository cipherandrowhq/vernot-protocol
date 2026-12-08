// High volume: batch signing (spec 8.6) and stream signing (spec 8.7). APIs are in the reference
// library (src/vernot); spec text is spec Sections 8.6 and 8.7.

import { SITE } from "./site.mjs";

export const highVolume = {
  path: "high-volume.html", side: true,
  title: "High volume: batch and stream signing",
  description: "When to sign each VERNOT message on its own, when to batch logs under one signature, and when to stream telemetry and teleoperation with signed checkpoints. Opt in, with code for TypeScript and Python.",
  schema: ["org", "techarticle"], crumbs: [["High volume"]],
  body: `
<p class="eyebrow">Opt in, in draft-00</p>
<h1>High volume</h1>
<p class="lede">Every message gets its own signature by default. When an agent sends thousands of log lines or a robot streams telemetry, two opt in modes sign many messages at once: batches for records, streams for live channels.</p>

<h2>Which one should I use?</h2>
<div class="scroll"><table>
<thead><tr><th>Traffic</th><th>Mode</th><th>Why</th></tr></thead>
<tbody>
<tr><td>Commands, tool calls, approvals, payments, deals</td><td><b>One signature per message</b> (default)</td><td>An action keeps its own signature. Batches and streams refuse these types.</td></tr>
<tr><td>Telemetry, sensor readings, teleoperation</td><td><b>Stream</b> (spec 8.7)</td><td>One sender, one receiver, an ordered channel. A signed checkpoint at least every second or every 256 frames.</td></tr>
<tr><td>Logs, audit records, events kept for later</td><td><b>Batch</b> (spec 8.6)</td><td>Up to 65,536 messages under one signature. Each message still verifies on its own, with a short proof.</td></tr>
</tbody></table></div>

<h2>How does a batch work?</h2>
<p>The signer builds a Merkle tree over the messages, the same tree Certificate Transparency uses (RFC 9162), and signs its root once. Each message travels with its proof, so a receiver can check one log line without the rest of the batch. Each message keeps its own recipient, id and timestamp, and replay checks still apply to each one.</p>
<p>Batches never carry <code>tool_call</code>, <code>approval_granted</code>, <code>approval_denied</code>, <code>deal_accept</code> or <code>contract_award</code>. The signer refuses them and so does the verifier.</p>

<h2>How does a stream work?</h2>
<p>The sender signs an opening checkpoint, then sends frames that are each chained to the one before. Every second or so it signs a checkpoint over the chain. The receiver holds frames until a checkpoint covers them and only then hands them on as verified. A missing, repeated or reordered frame ends the stream, and so does a stream that stops without its signed end.</p>
<p>The cost is a short wait: a frame is usable when the next checkpoint arrives, at most about a second later. If a message cannot wait, send it on its own.</p>

<h2>Turn it on</h2>
<p>Both modes are off by default on both sides. The sender lists <code>NB</code> (batch) or <code>NS</code> (stream) in the formats of its public key record, and the receiver sets <code>allowBatch</code> or <code>allowStream</code>. Anything else is refused with <code>format_not_allowed</code>.</p>

<h3>TypeScript</h3>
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

<h3>Python</h3>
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

<h2>How is it billed?</h2>
<p>Signing and verifying are free, in any mode. If you use VERNOT Cloud stamps or the receipt log, each message counts as one, whether it was signed alone, in a batch or in a stream. A batch of 1,000 log lines is 1,000 stamps. See <a href="${SITE.cloud}/pricing.html">pricing</a>.</p>

<h2>What does the receiver learn?</h2>
<p>A batch proof shows hashes of other messages in the same batch. They reveal the batch size and that the messages share a signer, not their content. A stream checkpoint covers only that stream.</p>

<p>The full rules are sections 8.6 and 8.7 of draft-00, still in review. The <a href="/spec.html">specification</a> page will carry them once they are final.</p>
`,
};
