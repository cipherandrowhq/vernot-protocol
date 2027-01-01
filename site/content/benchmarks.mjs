// Load benchmarks page. Every number comes from docs/vernot/BENCHMARKS.md
// (internal: neither that file, its raw results nor harness/stress is in the open repository, so never link to them here).
// Production numbers lead, then the test servers. The local-machine numbers are a correctness test and must stay labelled as not Cloud speed.
export const benchmarks = {
  path: "benchmarks.html", side: true,
  title: "VERNOT Cloud benchmarks: 900 stamps a second in production, none lost",
  description: "In production, nine VERNOT Cloud receipt logs took 900 stamps a second for 30 minutes: none lost, none logged twice, 99 percent answered within 0.88 seconds. On test servers one log held 150 a second for six hours. Not a service level.",
  schema: ["org", "techarticle"], crumbs: [["Benchmarks"]],
  body: `
<p class="eyebrow">Measured 22 Dec 2026 to 1 Jan 2027, in production and on test servers, not a service level</p>
<h1>Can VERNOT Cloud carry a large company's volume?</h1>
<p class="lede">In production, nine receipt logs together took <strong>900 stamps a second for 30 minutes</strong>. None were lost and none were logged twice. Half were answered within 0.52 seconds and 99 percent within 0.88. On our test servers, one log held 150 a second for six hours, and 32 logs took 1,923 a second for two minutes.</p>
<p class="small">The load came from one laptop over the public internet. Some stamps had to be sent again before they were accepted, because a connection dropped or the service refused them once. “Lost” counts them after that.</p>

<h2 id="production">In production, 1 January 2027</h2>
<div class="scroll"><table>
<thead><tr><th>Run</th><th>Stamps a second</th><th>Length</th><th>Stamps accepted</th><th>Answer time p50 / p95 / p99</th><th>Lost</th></tr></thead>
<tbody>
<tr><th scope="row">Nine logs together</th><td><strong>900</strong></td><td>30 minutes</td><td>1,620,000</td><td>0.52 / 0.74 / 0.88 s</td><td><strong>0</strong></td></tr>
<tr><th scope="row">One log</th><td><strong>400</strong></td><td>2 minutes</td><td>48,000</td><td>1.07 / 1.55 / 1.78 s</td><td><strong>0</strong></td></tr>
<tr><th scope="row">One log</th><td><strong>300</strong></td><td>2 minutes</td><td>36,000</td><td>0.84 / 1.20 / 1.39 s</td><td><strong>0</strong></td></tr>
<tr><th scope="row">One log</th><td><strong>200</strong></td><td>2 minutes</td><td>24,000</td><td>0.61 / 0.89 / 1.12 s</td><td><strong>0</strong></td></tr>
</tbody></table></div>
<p>This ran on the live service, with our own test accounts on nine new logs, and every receipt is permanent. With our checks before and during the test, 1,732,581 stamps were accepted, <strong>none were lost and none were logged twice</strong>. We verified 2,700 receipts offline, 300 from each log, and every one held.</p>
<p>Customer accounts use a separate log, which got no test stamps. We read it every five seconds: a typical read took 0.46 seconds during the test and 0.49 before it. Nine logs needed only about 169 AWS signatures a second, because one signature covers a batch of stamps. The default AWS allowance is 1,000 a second.</p>

<h2>Long runs on test servers</h2>
<div class="scroll"><table>
<thead><tr><th>Run</th><th>Stamps a second</th><th>Length</th><th>Stamps accepted</th><th>Answer time p50 / p99</th><th>Lost</th></tr></thead>
<tbody>
<tr><th scope="row">One log, signed through AWS, 31 Dec, evening</th><td><strong>150</strong></td><td>6 hours, in two parts</td><td>3,240,135</td><td>0.54 / 0.85 s</td><td><strong>0</strong></td></tr>
<tr><th scope="row">One log, signed through AWS, 31 Dec, morning</th><td><strong>150</strong></td><td>6 hours</td><td>3,240,001</td><td>0.47 / 0.73 s</td><td><strong>0</strong></td></tr>
<tr><th scope="row">One log, signed through AWS, 28 Dec</th><td><strong>150</strong></td><td>6 hours</td><td>3,240,001</td><td>0.56 / 1.0 s</td><td><strong>0</strong></td></tr>
<tr><th scope="row">One log, signed through AWS, 23 Dec</th><td><strong>150</strong></td><td>6 hours</td><td>3,240,001</td><td>1.1 / 2.4 s</td><td><strong>0</strong></td></tr>
<tr><th scope="row">Ten logs, local test keys</th><td><strong>770</strong></td><td>30 minutes</td><td>1,386,007</td><td>0.65 / 1.5 s</td><td><strong>0</strong></td></tr>
<tr><th scope="row">Three logs, signed through AWS</th><td><strong>300</strong></td><td>60 minutes</td><td>1,080,001</td><td>0.81 / 2.2 s</td><td><strong>0</strong></td></tr>
</tbody></table></div>
<p>We set these rates ourselves, so they are what the logs held and not the most they can do. The AWS runs sign attestations and checkpoints with keys held in AWS KMS, the way production does, on separate test servers with test keys. In the 23 December run, answers did not get slower as the log grew from 662,000 to 3.9 million entries.</p>
<p id="logged-twice">An early run on 23 December logged 10 of 3.2 million stamps twice. We fixed it the same day, and the three six hour runs since had none.</p>
<p>Signing through AWS was not the limit at these rates. The three log run averaged 35 AWS signatures a second in its busiest minute, because one signature covers a batch of stamps. The default AWS allowance is 1,000 a second.</p>

<h2>Adding logs</h2>
<div class="scroll"><table>
<thead><tr><th>Logs</th><th>Stamps a second</th><th>Answer time p50 / p99</th><th>Load</th></tr></thead>
<tbody>
<tr><th scope="row">32</th><td><strong>1,923</strong></td><td>0.67 / 1.2 s</td><td>42 stamps in flight per log, 2 minutes</td></tr>
<tr><th scope="row">20</th><td><strong>1,220</strong></td><td>0.66 / 1.2 s</td><td>42 in flight per log, 2 minutes</td></tr>
<tr><th scope="row">10</th><td><strong>643</strong></td><td>0.64 / 1.0 s</td><td>42 in flight per log, 2 minutes</td></tr>
<tr><th scope="row">32, short burst</th><td><strong>3,997</strong></td><td>0.98 / 3.7 s</td><td>150 in flight per log, 30 seconds</td></tr>
<tr><th scope="row">10, short burst</th><td><strong>1,463</strong></td><td>0.89 / 2.4 s</td><td>150 in flight per log, 20 seconds</td></tr>
</tbody></table></div>
<p>Preview server, local test keys, nothing lost. With the same light load on each log, 32 logs kept 93 percent of the speed per log that ten had. With AWS signing, the most we have run together is nine logs, in production.</p>

<h2>One log at its limit</h2>
<p>With local test keys one log topped out at about <strong>315 stamps a second</strong>. Up to about 200 a second a typical stamp took about a second; at the limit it took four. With AWS signing, a log on our test servers reached its limit at about 200 a second in December, with a typical wait of 2.9 seconds. On newer code, a production log took 400 a second for two minutes with a typical wait of 1.1 seconds. That was a short run, so we still plan on about 150 a second for each log.</p>
<p>Past the limit a log answers <code>503 busy</code> with <code>Retry-After</code>, and refused stamps are not billed. With about twice its limit offered, one log refused the extra tries, and the stamps it accepted typically waited 6 seconds, up to 20 for the slowest one percent.</p>
<p><strong>Bulk stamping:</strong> one request with 100 messages took a median of 1.9 seconds on the preview on 21 Dec, and one with ten messages 0.7 seconds. Five requests of each size.</p>

<h2>Why most signing never reaches the Cloud</h2>
<p>Signing and checking happen on your own machines, so they do not wait for VERNOT Cloud or count against its speed. Only stamps go to the Cloud, and one stamp can cover a whole run of signed records.</p>
<p>Drones and robots show the difference. The kits sign every sample on the vehicle, at 10 to 100 Hz, into a hash chain, and send <strong>one blind stamp of a checkpoint about every 30 seconds</strong>, and one at close. A blind stamp sends a fingerprint of the message and a signature, never its content. So 500 drones at 50 samples a second make 25,000 signed samples a second on the vehicles and about 17 stamps a second at the Cloud. One log at 150 a second is about nine times that.</p>

<h2>How logs work</h2>
<p>Each receipt log has its own signing key and its own public checkpoint, and a receipt from any of them verifies offline with the same code. A fleet is pinned to a log, so a customer with several fleets can spread across several logs.</p>
<p>The <a href="/blog/how-fast-is-vernot-cloud-stamping-and-how-it-scales.html">full write-up</a> has the same runs in more detail.</p>

<h2>If you need more than this</h2>
<p>Tell us your peak stamps a second, how many agents or vehicles you run, and how long a stamp may take. We will tell you what we have measured, what we have not, and what a test on your own traffic shape would look like. <a href="mailto:sales@cipherandrow.com">Talk to us</a>.</p>
<p>Plan for the account limit too. The default is 600 stamps a minute per account, and we can raise it to up to 60,000 a minute. A fleet of 500 drones stamping every 30 seconds already needs 1,000 a minute, so ask before a rollout.</p>

<h2>Local correctness test: 500 drones on a small test machine</h2>
<p><strong>These are not Cloud speeds.</strong> This test checks that nothing is lost, repeated or misordered under pressure. It ran the stamping code on one local machine with 4 shared cores, with the load generator on the same cores, before the speed fixes. One log tops out near 50 to 55 stamps a second there, against about 315 on the preview.</p>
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
<p>After each local run, a script rebuilt trust from <code>GET /api/vernot/trust-keys</code> and used only the code <code>vernot verify</code> runs. Every accepted stamp had its own log index and the indices filled the range with no gap and no duplicate. Each drone's stamps were in order. 300 random receipts per run were read back and verified offline (signature, attestation, inclusion proof, signed checkpoint), and checkpoints seen during the run were checked against each other with RFC 9162 consistency proofs. That is a sample, not every receipt. On the 22 and 23 December runs we checked every log for missing or repeated positions, compared the usage count with the accepted stamps, and verified a new receipt from each log offline. In all four six hour runs every consistency proof we asked for, about every 15 minutes, verified. In the runs on 28 and 31 December no log position was missing or repeated, and all 4,000 receipts we picked at random verified offline.</p>

<h2>What this does not show</h2>
<ul>
<li>Production for longer than 30 minutes, or faster than 900 a second. The six hour runs and the 32 log runs were on test servers.</li>
<li>Outside witnesses on the nine new logs. They co-sign the log that customer accounts use, and not yet the new ones.</li>
<li>More than one place to send from. Everything came from one laptop.</li>
<li>VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</li>
</ul>

<h2>Read next</h2>
<p>Read the <a href="/high-volume.html">high volume</a> page for batch and stream signing, and <a href="/robots.html">robots</a> for the signed ROS 2 commands.</p>
`,
};
