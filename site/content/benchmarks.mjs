// Load benchmarks page. Every number comes from docs/vernot/BENCHMARKS.md and the raw JSON in docs/vernot/benchmarks/2026-12-21/
// and 2026-12-21-preview/ (internal: neither those files nor harness/stress is in the open repository, so never link to them here).
// Preview numbers lead. The local-machine numbers are a correctness test and must stay labelled as not Cloud speed.
export const benchmarks = {
  path: "benchmarks.html", side: true,
  title: "VERNOT Cloud benchmarks: 838 stamps a second on ten logs, none lost",
  description: "On the VERNOT Cloud preview ten receipt logs took 838 stamps a second, six took 690 and one about 240, none lost. Most signing stays on your own machines, and capacity grows by adding logs. Short preview runs, not a production service level.",
  schema: ["org", "techarticle"], crumbs: [["Benchmarks"]],
  body: `
<p class="eyebrow">Measured 21 Dec 2026 on the preview worker, not a service level</p>
<h1>Can VERNOT Cloud carry a large company's volume?</h1>
<p class="lede">On the VERNOT Cloud preview, ten receipt logs took <strong>838 stamps a second</strong> and none were lost. Most signing never reaches the Cloud at all: 500 drones signing 25,000 samples a second send it about 17 stamps a second. When one log is not enough, capacity grows by adding logs.</p>
<p class="small">These are short preview runs from one laptop, not production measurements. Production runs one log today and its speed has not been measured.</p>

<h2>Measured speed on the preview</h2>
<div class="scroll"><table>
<thead><tr><th>Preview run</th><th>Stamps a second</th><th>Median answer</th><th>Load</th></tr></thead>
<tbody>
<tr><th scope="row">Ten logs</th><td><strong>838</strong></td><td>1.3 s</td><td>closed loop, 150 stamps in flight per log over 125 connections, one account per log, about 20 s</td></tr>
<tr><th scope="row">Six logs</th><td><strong>690</strong></td><td>1.1 s</td><td>closed loop, 150 in flight per log, about 30 s</td></tr>
<tr><th scope="row">Three logs</th><td><strong>345</strong></td><td>1.1 s</td><td>closed loop, 150 in flight per log, about 30 s</td></tr>
<tr><th scope="row">One log, at its limit</th><td><strong>240</strong></td><td>5.9 s</td><td>open loop, 400 a second offered</td></tr>
<tr><th scope="row">One log, 500 drones at their normal rate</th><td>16.6</td><td>0.5 s</td><td>closed loop, a stamp every 30 s from each drone</td></tr>
</tbody></table></div>
<p>No stamp was lost in any of these runs. In a closed loop each sender waits for its last answer. In an open loop stamps are sent on schedule whatever is still in flight, so waiting grows once the log is full. At 800 a second offered to one log it still took about 241 a second, and 0.8 percent of stamps gave up after 40 retries.</p>
<p>The preview runs over the real network on Cloudflare and signs with local keys. Production signs with AWS KMS keys, so do not read these as production speeds.</p>
<p><strong>Bulk stamping:</strong> one request with 100 messages took a median of 1.9 seconds on the preview, down from 46 seconds before a fix we made the same day. Ten messages took 0.7 seconds, down from 5.2. Five requests of each size.</p>

<h2>Why most signing never reaches the Cloud</h2>
<p>Signing and checking happen on your own machines, so they do not wait for VERNOT Cloud or count against its speed. Only stamps go to the Cloud, and one stamp can cover a whole run of signed records.</p>
<p>Drones and robots show the difference. The kits sign every sample on the vehicle, at 10 to 100 Hz, into a hash chain, and send <strong>one blind stamp of a checkpoint about every 30 seconds</strong>, and one at close. A blind stamp is the hash of the message, never its content. So 500 drones at 50 samples a second make 25,000 signed samples a second on the vehicles and about 17 stamps a second at the Cloud. The ten-log result is about 50 times that stamp rate.</p>

<h2>Capacity grows by adding logs</h2>
<p>Each receipt log has its own signing key and its own public checkpoint, and a receipt from any of them verifies offline with the same code. On the preview, going from three logs to six doubled the rate. Ten logs added less, 838 a second and 883 with more load. Our own test client was part of that: it held at most 125 connections open per log, so some stamps waited on the laptop before they were sent. So we have not found the limit of ten logs, and we do not claim a higher number until we have measured it.</p>
<p>The <a href="/blog/how-fast-is-vernot-cloud-stamping-and-how-it-scales.html">full write-up</a> has the steps in between.</p>

<h2>If you need more than this</h2>
<p>Tell us your peak stamps a second, how many agents or vehicles you run, and how long a stamp may take. We will tell you what we have measured, what we have not, and what a test on your own traffic shape would look like. <a href="mailto:sales@cipherandrow.com">Talk to us</a>.</p>
<p>Plan for the account limit too. The default is 600 stamps a minute per account, and we can raise it to up to 60,000 a minute. A fleet of 500 drones stamping every 30 seconds already needs 1,000 a minute, so ask before a rollout.</p>

<h2>Local correctness test: 500 drones on a small test machine</h2>
<p><strong>These are not Cloud speeds.</strong> This test checks that nothing is lost, repeated or misordered under pressure. It ran the stamping code on one local machine with 4 shared cores, with the load generator on the same cores, before the speed fixes. One log tops out near 50 to 55 stamps a second there, against about 240 on the preview.</p>
<div class="scroll"><table>
<thead><tr><th>Run</th><th>Stamps</th><th>Accepted a second, local machine</th><th>Answer time p50 / p95 / p99</th><th>Lost</th></tr></thead>
<tbody>
<tr><th scope="row">Kit cadence: 500 drones, a stamp each 30 s, 5 minutes</th><td>5,000</td><td>16.7</td><td>210 / 330 / 353 ms</td><td><strong>0</strong></td></tr>
<tr><th scope="row">Burst: all 500 at the same instant, 5 times (account limit raised)</th><td>2,500</td><td>49.5</td><td>6.8 / 7.5 / 10.9 s, 26% retried once or more</td><td><strong>0</strong></td></tr>
<tr><th scope="row">Flood: 500 stamps a second offered for 20 s, far past the design (limit raised)</th><td>10,000</td><td>55.0</td><td>5.5 / 6.9 / 8.8 s, retries took the p99 end to end to 65 s</td><td><strong>0</strong></td></tr>
</tbody></table></div>
<p>Answer time includes the 200 ms batch window. Under pressure the service answers <code>503 busy</code> with <code>Retry-After</code> and the drone retries with the same Idempotency-Key, so a retry is never billed twice. At the rate the kits produce, about 200 ms of the 210 ms answer is the batch window.</p>

<h2>Races, on the same local machine</h2>
<div class="scroll"><table>
<thead><tr><th>Race</th><th>Result</th></tr></thead>
<tbody>
<tr><td>A signer key revoked while 24 clients stamp with it</td><td>0 stamps accepted after the revoke was acknowledged; 240 started after it, all refused with <code>key_revoked</code></td></tr>
<tr><td>Monthly cap of 50, 200 concurrent stamps, then 40 concurrent batches</td><td>55 accepted both times (the cap plus the 10% soft margin), 55 billed, a batch is all or nothing</td></tr>
<tr><td>40 identical grant revocations at once</td><td>One recorded, thirty-nine answered "already revoked"</td></tr>
<tr><td>A status lookup after the revocation was acknowledged</td><td>30 of 30 showed it revoked</td></tr>
<tr><td><code>once</code> and <code>budget</code> grant limits, 18,000 reservations from 4 processes</td><td>A once-only grant used exactly once; budgets of 1,000 and 500 stopped at exactly 1,000 and 500</td></tr>
</tbody></table></div>
<p class="small">The receiving gateway, not VERNOT Cloud, keeps the counts for <code>once</code> and <code>budget</code> limits (spec 12.8.2), so that test runs the gateway's ledger in its own processes.</p>

<h2>How the log was checked</h2>
<p>After each local run, a script rebuilt trust from <code>GET /api/vernot/trust-keys</code> and used only the code <code>vernot verify</code> runs. Every accepted stamp had its own log index and the indices filled the range with no gap and no duplicate. Each drone's stamps were in order. 300 random receipts per run were read back and verified offline (signature, attestation, inclusion proof, signed checkpoint), and checkpoints seen during the run were checked against each other with RFC 9162 consistency proofs. That is a sample, not every receipt. The one-log preview runs were checked the same way, except for the order of each drone's stamps in the open-loop runs, where many are in flight at once.</p>

<h2>What this does not show</h2>
<ul>
<li>The local tables (500 drones, races) ran on <code>127.0.0.1</code> on 4 shared cores, with the load generator on the same cores, so they show how one log behaves and not Cloud capacity. The preview runs came from one laptop, in short bursts of about 15 seconds to a few minutes. Production runs one log today and was not tested. More logs were turned on in the preview only for these tests.</li>
<li>The largest local log was 17,500 receipts, and the preview log held about 520,000. We did not inject a million.</li>
<li>The full log check above ran on every one-log run. On the runs with several logs we checked that no log position was missing or used twice in the three, six and ten log runs, and verified one receipt from each log offline, but did not run the full check.</li>
<li>In the local runs, receipt storage in R2, the hourly outside anchors (time-stamp authorities, OpenTimestamps, Sigstore Rekor) and hardware-held signing keys were not part of it.</li>
<li>VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</li>
</ul>

<h2>Read next</h2>
<p>Read the <a href="/high-volume.html">high volume</a> page for batch and stream signing, and <a href="/robots.html">robots</a> for the signed ROS 2 commands.</p>
`,
};
