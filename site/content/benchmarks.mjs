// Load benchmarks page. Every number comes from docs/vernot/BENCHMARKS.md
// (internal: neither that file, its raw results nor harness/stress is in the open repository, so never link to them here).
// Preview numbers lead. The local-machine numbers are a correctness test and must stay labelled as not Cloud speed.
export const benchmarks = {
  path: "benchmarks.html", side: true,
  title: "VERNOT Cloud benchmarks: 3.2 million stamps in six hours, none lost",
  description: "On VERNOT Cloud test servers one receipt log signing through AWS took 150 stamps a second for six hours: 3,240,001 stamps, none lost, none logged twice. 32 logs took 1,923 a second for two minutes. Not a production service level.",
  schema: ["org", "techarticle"], crumbs: [["Benchmarks"]],
  body: `
<p class="eyebrow">Measured 22 to 31 Dec 2026 on test servers, not a service level</p>
<h1>Can VERNOT Cloud carry a large company's volume?</h1>
<p class="lede">On our test servers, one receipt log took <strong>150 stamps a second for six hours</strong>, and we have now run that test four times. In the latest, on 31 December and in two parts, all 3,240,135 were logged once and none were lost. One was refused at first and accepted on a retry. Half were answered in about 0.54 seconds and 99 percent in about 0.85. When one log is not enough, capacity grows by adding logs: 32 logs took 1,923 a second for two minutes.</p>
<p class="small">These runs came from one laptop and used test servers on Cloudflare, not production. Production runs one log today and its speed has not been measured.</p>

<h2>Long runs</h2>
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
<p>Signing through AWS was not the limit at these rates. The three log run averaged 35 AWS signatures a second in its busiest minute, because one signature covers a batch of stamps. The default AWS allowance is 1,000 a second.</p>

<h2 id="logged-twice">What went wrong, and the runs after it</h2>
<p>In the first six hour run, on 23 December, <strong>10 of 3,240,001 stamps were written to the log twice</strong>. One checkpoint signature did not complete, and the log stopped answering for about 11 seconds. It had already saved a batch of ten stamps but told the sender to try again, and it did not recognize the retries. Each of the ten was billed once, and the log's signed history still verified. We fixed it on 23 December: a stamp is now recorded in the same write as its log entry, so a retry returns the same entry. We found no sign of the problem in production.</p>
<p>On 28 December we repeated the six hours with the fix in. <strong>No stamp was lost, refused or logged twice.</strong> None of its 307,758 AWS signatures failed, so that run did not put the fix to the test. Our tests with a failing signer do.</p>
<p>The second run was not perfect. Twice a connection from our laptop went silent, and 134 stamps waited 15 to 93 seconds until they were sent again. We cannot say whether our router, the internet provider or Cloudflare dropped it. Our load tool made it worse by not noticing the silence, and we have fixed that. Two short stalls also held up 356 stamps for a few seconds: in one a signing step took 3.4 seconds, and in the other the log paused for about 2 seconds and we do not know why. In all, 669 of the 3,240,001 stamps took 3 seconds or more.</p>
<p>On the morning of 31 December we ran the same six hours again, on newer code with a faster signing library. All 3,240,001 stamps were logged once, and none were lost. Half were answered in about 0.47 seconds and 99 percent in about 0.73. But steps inside our service sometimes gave no answer for a few seconds, and <strong>29 stamps were refused once</strong> and accepted when sent again. The slowest took 6.7 seconds.</p>
<p>So we gave those steps more time and another try, and ran it again that evening. <strong>This last run has a break in it.</strong> Our laptop was unplugged after 2 hours 33 minutes and the test stopped itself. We ran the missing 3 hours 27 minutes later the same night, on the same servers, code and log. Together the two parts took 3,240,135 stamps, with <strong>none lost, none logged twice and one refused once</strong>, then accepted. Half were answered in about 0.54 seconds and 99 percent in about 0.85. The slowest took 8.9 seconds, and 39 took 3 seconds or more. In the 5 minute check before it, at 330 a second over three logs, 1 of 99,001 stamps was also refused once and then accepted.</p>
<p>After both runs on 31 December we picked receipts at random and checked them offline: 1,000 from the morning run and 2,000 from the evening run, and every one verified. Every snapshot of the log we took during the runs fits its final state, so nothing was rewritten or removed.</p>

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
<p>Preview server, local test keys, nothing lost. With the same light load on each log, 32 logs kept 93 percent of the speed per log that ten had. In the 32 log burst 1,041 connections were reset and every stamp got through on a retry. We have not tested ten or more logs with AWS signing.</p>

<h2>One log at its limit</h2>
<p>With local test keys one log topped out at about <strong>315 stamps a second</strong>. Up to about 200 a second a typical stamp took about a second; at the limit it took four. With AWS signing, a log on our test servers reached its limit at about 200 a second, with a typical wait of 2.9 seconds. So we plan on about 150 a second for each log.</p>
<p>Past the limit a log answers <code>503 busy</code> with <code>Retry-After</code>, and refused stamps are not billed. We offered one log about twice what it can take. It accepted 20,373 stamps in 76 seconds and refused 28,869 tries, and the stamps it accepted waited 6 seconds, up to 20 for the slowest one percent. Our client gave up on 8 stamps after 40 refusals each.</p>
<p><strong>Bulk stamping:</strong> one request with 100 messages took a median of 1.9 seconds on the preview on 21 Dec, and one with ten messages 0.7 seconds. Five requests of each size.</p>

<h2>Why most signing never reaches the Cloud</h2>
<p>Signing and checking happen on your own machines, so they do not wait for VERNOT Cloud or count against its speed. Only stamps go to the Cloud, and one stamp can cover a whole run of signed records.</p>
<p>Drones and robots show the difference. The kits sign every sample on the vehicle, at 10 to 100 Hz, into a hash chain, and send <strong>one blind stamp of a checkpoint about every 30 seconds</strong>, and one at close. A blind stamp sends a fingerprint of the message and a signature, never its content. So 500 drones at 50 samples a second make 25,000 signed samples a second on the vehicles and about 17 stamps a second at the Cloud. One log at 150 a second is about nine times that.</p>

<h2>How logs work</h2>
<p>Each receipt log has its own signing key and its own public checkpoint, and a receipt from any of them verifies offline with the same code. A fleet is pinned to a log, so a customer with several fleets can spread across several logs.</p>
<p>The <a href="/blog/how-fast-is-vernot-cloud-stamping-and-how-it-scales.html">full write-up</a> has the steps in between and the earlier runs.</p>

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
<p>After each local run, a script rebuilt trust from <code>GET /api/vernot/trust-keys</code> and used only the code <code>vernot verify</code> runs. Every accepted stamp had its own log index and the indices filled the range with no gap and no duplicate. Each drone's stamps were in order. 300 random receipts per run were read back and verified offline (signature, attestation, inclusion proof, signed checkpoint), and checkpoints seen during the run were checked against each other with RFC 9162 consistency proofs. That is a sample, not every receipt. On the 22 and 23 December runs we checked every log for missing or repeated positions, compared the usage count with the accepted stamps, and verified a new receipt from each log offline. In all four six hour runs every consistency proof we asked for, about every 15 minutes, verified. On 28 December no log position was missing or repeated, and 1,000 of 1,000 sampled receipts verified offline. We found the ten repeated messages by comparing message hashes around the stall. We have not compared every hash across all runs.</p>

<h2>What this does not show</h2>
<ul>
<li>Production. It runs one log today and was not tested. More logs were turned on only on test servers.</li>
<li>The most ten or more logs can sustain. We chose the 30 minute rate to stay inside a test budget, and the higher rates lasted from 20 seconds to 2 minutes.</li>
<li>Where Cloudflare places a log. We did not control it, and in the AWS runs the three logs had typical waits of 0.6, 0.8 and 1.3 seconds under the same load. The 23 December six hour run used the middle one.</li>
<li>More than one place to send from. Everything came from one laptop. A few of its connections dropped during the long runs, and those stamps were sent again and accepted. The longest waits were 136 seconds on 23 December and 93 on 28 December.</li>
<li>Production under load. The change we tested on the evening of 31 December went live there the same evening, but we have not load tested production.</li>
<li>The hourly outside anchors, which were off on the AWS test servers.</li>
<li>The local tables (500 drones, races) ran on one machine with the load generator on the same 4 cores, so they show how one log behaves and not Cloud capacity.</li>
<li>VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</li>
</ul>

<h2>Read next</h2>
<p>Read the <a href="/high-volume.html">high volume</a> page for batch and stream signing, and <a href="/robots.html">robots</a> for the signed ROS 2 commands.</p>
`,
};
