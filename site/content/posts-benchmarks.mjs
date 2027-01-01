// Posts for the load benchmarks, 21 Dec 2026 to 1 Jan 2027. Numbers: docs/vernot/BENCHMARKS.md and docs/vernot/benchmarks/2026-12-21/.
import { SITE } from "./site.mjs";

const d = SITE.postDate;

export const BENCHMARK_POSTS = [
{
  slug: "does-vernot-cloud-hold-at-volume",
  title: "We ran 500 simulated drones against VERNOT Cloud",
  seoTitle: "VERNOT Cloud load test: 770 stamps a second for 30 minutes, 500 drones, none lost",
  description: "On the VERNOT Cloud preview ten receipt logs held 770 stamps a second for 30 minutes, and none were lost. A separate local test with 500 simulated drones checked that no stamp is lost, repeated or misordered under pressure.",
  summary: "How many stamps a second the VERNOT Cloud preview took, and what 500 simulated drones, a flood and a revoked key did to the log.",
  date: d,
  tldr: `<p>On the VERNOT Cloud <strong>preview</strong>, ten receipt logs held 770 stamps a second for 30 minutes and none were lost. 500 drones need far less: they sign 25,000 samples a second on the vehicles and send the Cloud about 17 stamps a second. The load came from one laptop, and this is not a service level. In production, nine logs took 900 a second for 30 minutes on 1 January, and none were lost. We also ran 500 simulated drones on a small local test machine to check correctness, not speed: all 30,000 stamps landed, in order, with no gaps, through a burst and a flood. A signer key revoked mid burst stamped nothing after the revoke was acknowledged.</p>`,
  faq: [
    ["Why not send every sensor sample to the Cloud?", "The kits sign every sample on the vehicle into a hash chain and send one blind stamp of a checkpoint about every 30 seconds and one at close. The Cloud only needs the checkpoint to date the whole chain."],
    ["How many stamps a second can it take?", "On the preview ten logs held 770 stamps a second for 30 minutes, and 32 logs took 1,923 a second for two minutes. One log tops out at about 315 a second with local test keys and about 200 with AWS signing, so we plan on about 150 a second for each log. The local test machine did only 50 to 55, which says nothing about Cloud speed. In production nine logs took 900 a second for 30 minutes. None of these is a service level."],
    ["Did anything get lost under the flood?", "No. In the local test 10,000 stamps were offered at 500 a second against a small machine where one log does about 50 to 55 a second. Callers got 503 busy and 429 answers with Retry-After and retried with the same Idempotency-Key. All 10,000 landed once, in order. The cost was waiting: p99 end to end was 65 seconds."],
    ["What do fleet customers need to know?", "The default limit is 600 stamps a minute per account. 500 drones stamping every 30 seconds is 1,000 a minute, so the limit has to be raised before a fleet rolls out."],
  ],
  body: `
<h2>The question</h2>
<p>Customers who run fleets of drones and robots ask the same thing: if every vehicle sends stamps, does the log keep its order, and does a revoked key stop working at once? We did not want to answer with a claim, so we built a load test and checked the log afterwards with the same offline code a customer runs.</p>
<h2>What a fleet really sends</h2>
<p>A drone does not send each sample to VERNOT Cloud. The <a href="/robots.html">robot</a> and drone kits sign every sample on the vehicle, at 10 to 100 Hz, into a hash chain, and send a blind stamp of a checkpoint about every 30 seconds. A blind stamp sends a fingerprint of the message and a signature, never its content. So 500 drones at 50 samples a second are 25,000 signed samples a second on the vehicles and about 17 stamps a second at the Cloud. </p>
<h2>How much the Cloud can take</h2>
<p>On the VERNOT Cloud preview worker, over the real network:</p>
<div class="scroll"><table><thead><tr><th scope="col">Logs</th><th scope="col">Stamps a second</th><th scope="col">Median answer</th><th scope="col">Lost</th></tr></thead><tbody>
<tr><td>32, for 2 minutes</td><td>1,923</td><td>0.67 s</td><td>0</td></tr>
<tr><td>10, for 30 minutes</td><td>770</td><td>0.65 s</td><td>0</td></tr>
<tr><td>1, at its limit</td><td>315</td><td>4.0 s</td><td>0</td></tr>
</tbody></table></div>
<p>So ten logs held about 45 times what 500 drones send, for 30 minutes. More logs is how capacity grows. At its limit a log makes callers wait: the 4 seconds is that wait. At the drone rate of 17 a second the preview answered in about 0.5 seconds. The load came from one laptop, and these runs used local test keys.</p>
<p>On separate test servers that sign through AWS, as production does, one log held 150 stamps a second for six hours. We have run that four times, with about 3.2 million stamps each and none lost. An early run on 23 December logged 10 of 3.2 million stamps twice. We fixed it the same day, and the three six hour runs since had none. On 1 January 2027 we tested production itself: nine logs took 900 stamps a second for 30 minutes, with none lost and none logged twice. The details are in <a href="/blog/how-fast-is-vernot-cloud-stamping-and-how-it-scales.html">how fast VERNOT Cloud stamps and how it scales</a>.</p>
<h2>The 500 drone correctness test</h2>
<p>Speed is worth little if the log drops or reorders stamps. So we ran 500 simulated drones against the stamping code on a small local machine, where it is easy to push a log far past its limit: the normal rate, then a burst of all 500 at the same instant, then a flood of 500 stamps a second. <strong>The times below are from that 4 core test machine, not from the Cloud.</strong></p>
<div class="scroll"><table><thead><tr><th scope="col">Run</th><th scope="col">Stamps</th><th scope="col">Local answer time p50 / p99</th><th scope="col">Lost</th></tr></thead><tbody>
<tr><td>Kit cadence, 500 drones, every 30 s</td><td>5,000</td><td>210 ms / 353 ms</td><td>0</td></tr>
<tr><td>Burst, 500 at once, 5 times</td><td>2,500</td><td>6.8 s / 10.9 s, a quarter retried</td><td>0</td></tr>
<tr><td>Flood, 500 a second offered</td><td>10,000</td><td>5.5 s / 8.8 s, retries to 65 s</td><td>0</td></tr>
</tbody></table></div>
<h2>What held</h2>
<ul>
<li>Every accepted stamp had its own log position, and the positions filled the range with no gap. Each drone's stamps were in order.</li>
<li>A key revoked while 24 clients stamped with it: nothing was stamped after the revoke was acknowledged, and 240 attempts after it were refused.</li>
<li>A monthly cap of 50 stopped at 55 (the cap plus the 10 percent soft margin) with 55 billed, whether the stamps came one at a time or in batches of 5.</li>
<li>40 identical grant revocations at once recorded one. A status lookup after the acknowledgement always showed the grant revoked.</li>
</ul>
<h2>What happens past the limit</h2>
<p>One receipt log is one single-threaded object, so every log has a limit: about 50 to 55 stamps a second on the small test machine, about 315 on the preview with local test keys. Past that, callers get <code>503 busy</code> and retry with the same Idempotency-Key, so nothing is billed twice and nothing is lost, but the wait grows. The default limit of 600 stamps a minute per account also bites a big fleet: 500 drones every 30 seconds is 1,000 a minute, so we raise that limit for fleet customers. If a customer needs a sustained rate above what one log does, the way to scale is more logs (shards). Production has ten of them since 1 January 2027, and we have tested up to 32 on the preview; see <a href="/blog/how-fast-is-vernot-cloud-stamping-and-how-it-scales.html">how fast VERNOT Cloud stamps and how it scales</a>.</p>
<h2>How we checked it</h2>
<p>A script rebuilt trust from the public trust keys and verified 300 random receipts per run offline (signature, attestation, inclusion proof, signed checkpoint), and checked the checkpoints seen during the run against each other with RFC 9162 consistency proofs. It is a sample, and it is the same code as <code>vernot verify</code>.</p>
<h2>What this does not show</h2>
<ul>
<li>The preview runs came from one laptop. The 500 drone test ran on one local machine with the load generator on the same 4 cores. Neither is a test of production.</li>
<li>In the local test, receipt storage in R2, the hourly outside anchors and hardware-held keys were not part of it.</li>
<li>VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</li>
</ul>
<p>The tables and the setup are on the <a href="/benchmarks.html">benchmarks</a> page.</p>`,
},
{
  slug: "how-fast-is-vernot-cloud-stamping-and-how-it-scales",
  title: "How fast VERNOT Cloud stamps, and how it scales",
  seoTitle: "VERNOT Cloud stamping speed: 900 a second in production, 1,923 on 32 test logs",
  description: "Measured: nine production logs took 900 stamps a second for 30 minutes with none lost or logged twice. On test servers one log held 150 a second for six hours and 32 logs took 1,923.",
  summary: "What one receipt log does, how speed grows with more logs, what AWS signing changes, and how we checked it.",
  date: d,
  tldr: `<p>In <strong>production</strong>, nine receipt logs together took 900 stamps a second for 30 minutes on 1 January 2027, with none lost, none logged twice and 99 percent answered within 0.88 seconds. On our <strong>test servers</strong>, one receipt log that signs through AWS took 150 stamps a second for six hours on 31 December, in two parts: 3,240,135 stamps, none lost, none logged twice, half answered in about 0.54 seconds and 99 percent in about 0.85. Ten logs with local test keys held 770 a second for 30 minutes, and 32 logs took 1,923 a second over two minutes, with none lost. An early run on 23 December logged 10 of 3.2 million stamps twice. We fixed it the same day, and the three six hour runs since had none.</p>`,
  faq: [
    ["How many stamps a second does VERNOT Cloud do?", "In production, nine logs together took 900 stamps a second for 30 minutes, and one log alone took 400 for two minutes. On our test servers, one log signing through AWS held 150 stamps a second for six hours, and reached its limit at about 200. With local test keys one log reached about 315, ten logs held 770 for 30 minutes and 32 logs took 1,923 for two minutes."],
    ["How does it scale past one log?", "By adding logs (shards). With the same light load on each log, ten did 643 a second, twenty 1,220 and thirty-two 1,923, so 32 logs kept 93 percent of the speed per log. With AWS signing, the most we have run together is nine logs, in production."],
    ["Were any stamps lost or logged twice?", "None were lost. An early run on 23 December logged 10 of 3.2 million stamps twice. We fixed it the same day, and the three six hour runs since had none. Some stamps had to be sent again before they were accepted, because a connection dropped or the service refused them once. “Lost” counts them after that."],
    ["How fast is a bulk request?", "On the preview, one request with 100 messages took a median of 1.9 seconds and one with 10 messages 0.7 seconds, five requests of each. Resending the same request returned the same receipts and was not billed again."],
    ["What did you change to get there?", "Mostly batching: stamps are collected into batches before they reach the log, the key is checked once per batch instead of once per stamp, and one AWS signature covers a whole batch."],
    ["Is this a service level?", "No. These are measurements from one laptop over the public network, in production and on test servers. They are not a promise."],
  ],
  body: `
<h2 id="production">In production, 1 January 2027</h2>
<div class="scroll"><table>
<thead><tr><th scope="col">Run</th><th scope="col">Stamps a second</th><th scope="col">Length</th><th scope="col">Stamps accepted</th><th scope="col">Answer time p50 / p95 / p99</th><th scope="col">Lost</th></tr></thead>
<tbody>
<tr><th scope="row">Nine logs together</th><td><strong>900</strong></td><td>30 minutes</td><td>1,620,000</td><td>0.52 / 0.74 / 0.88 s</td><td><strong>0</strong></td></tr>
<tr><th scope="row">One log</th><td><strong>400</strong></td><td>2 minutes</td><td>48,000</td><td>1.07 / 1.55 / 1.78 s</td><td><strong>0</strong></td></tr>
<tr><th scope="row">One log</th><td><strong>300</strong></td><td>2 minutes</td><td>36,000</td><td>0.84 / 1.20 / 1.39 s</td><td><strong>0</strong></td></tr>
<tr><th scope="row">One log</th><td><strong>200</strong></td><td>2 minutes</td><td>24,000</td><td>0.61 / 0.89 / 1.12 s</td><td><strong>0</strong></td></tr>
</tbody></table></div>
<p>This ran on the live service, with our own test accounts on nine new logs, and every receipt is permanent. With our checks before and during the test, 1,732,581 stamps were accepted, <strong>none were lost and none were logged twice</strong>. We verified 2,700 receipts offline, 300 from each log, and every one held.</p>
<p>Customer accounts use a separate log, which got no test stamps. We read it every five seconds: a typical read took 0.46 seconds during the test and 0.49 before it. Nine logs needed only about 169 AWS signatures a second, because one signature covers a batch of stamps. The default AWS allowance is 1,000 a second.</p>
<h2>Long runs on test servers, 22 to 31 December</h2>
<div class="scroll"><table><thead><tr><th scope="col">Logs and keys</th><th scope="col">Stamps a second</th><th scope="col">Length</th><th scope="col">Stamps accepted</th><th scope="col">Answer time p50 / p99</th></tr></thead><tbody>
<tr><td>1, signed through AWS, 31 December, evening</td><td>150</td><td>6 hours, in two parts</td><td>3,240,135</td><td>0.54 / 0.85 s</td></tr>
<tr><td>1, signed through AWS, 31 December, morning</td><td>150</td><td>6 hours</td><td>3,240,001</td><td>0.47 / 0.73 s</td></tr>
<tr><td>1, signed through AWS, 28 December</td><td>150</td><td>6 hours</td><td>3,240,001</td><td>0.56 / 1.0 s</td></tr>
<tr><td>1, signed through AWS, 23 December</td><td>150</td><td>6 hours</td><td>3,240,001</td><td>1.1 / 2.4 s</td></tr>
<tr><td>10, local test keys</td><td>770</td><td>30 minutes</td><td>1,386,007</td><td>0.65 / 1.5 s</td></tr>
<tr><td>3, signed through AWS</td><td>300</td><td>60 minutes</td><td>1,080,001</td><td>0.81 / 2.2 s</td></tr>
</tbody></table></div>
<p>An early run on 23 December logged 10 of 3.2 million stamps twice. We fixed it the same day, and the three six hour runs since had none.</p>
<p>Some stamps had to be sent again before they were accepted, because a connection dropped or the service refused them once. “Lost” counts them after that.</p>
<p>We picked 4,000 receipts at random from the runs on 28 and 31 December and checked them offline. Every one verified, and no log position was missing or repeated.</p>
<p>We chose these rates, so they are what the logs held and not the most they can do. In the 23 December run, answers did not get slower as the log grew from 662,000 to 3.9 million entries.</p>
<p>The AWS runs used separate test servers that sign attestations and checkpoints with keys held in AWS KMS, the way production does. AWS was not the limit: the three log run averaged 35 signatures a second in its busiest minute, against a default allowance of 1,000, because one signature covers a batch of stamps. What limits a log is the step that checks and attests each batch, which takes longer as the batch grows. In the AWS runs that log reached its limit at about 200 a second, with a typical wait of 2.9 seconds. On newer code a production log took 400 a second, but only for two minutes, so we still plan on about 150 a second for each log.</p>
<h2>More logs, 22 December</h2>
<div class="scroll"><table><thead><tr><th scope="col">Logs</th><th scope="col">Stamps in flight per log</th><th scope="col">Length</th><th scope="col">Stamps a second</th><th scope="col">Answer time p50 / p99</th></tr></thead><tbody>
<tr><td>10</td><td>42</td><td>2 minutes</td><td>643</td><td>0.64 / 1.0 s</td></tr>
<tr><td>20</td><td>42</td><td>2 minutes</td><td>1,220</td><td>0.66 / 1.2 s</td></tr>
<tr><td>32</td><td>42</td><td>2 minutes</td><td>1,923</td><td>0.67 / 1.2 s</td></tr>
<tr><td>10</td><td>150</td><td>20 seconds</td><td>1,463</td><td>0.89 / 2.4 s</td></tr>
<tr><td>32</td><td>150</td><td>30 seconds</td><td>3,997</td><td>0.98 / 3.7 s</td></tr>
</tbody></table></div>
<p>Preview server, local test keys, nothing lost. Treat the two short runs as bursts, not as rates we have held.</p>
<h2>One log past its limit</h2>
<div class="scroll"><table><thead><tr><th scope="col">Stamps a second offered</th><th scope="col">Accepted</th><th scope="col">Answer time p50 / p99</th></tr></thead><tbody>
<tr><td>100</td><td>99</td><td>0.66 / 1.7 s</td></tr>
<tr><td>200</td><td>197</td><td>1.0 / 2.3 s</td></tr>
<tr><td>300</td><td>288</td><td>2.0 / 3.9 s</td></tr>
<tr><td>400</td><td>315</td><td>4.0 / 6.5 s</td></tr>
</tbody></table></div>
<p>Local test keys, a minute at each step. Past the limit a log answers <code>503 busy</code> with a <code>Retry-After</code>, and refused tries are not billed. With about twice its limit offered, the stamps one log accepted typically waited 6 seconds, up to 20 for the slowest one percent.</p>
<h2>The drone cadence holds</h2>
<p>500 drones stamping every 30 seconds is about 17 stamps a second, the rate the drone and robot kits produce. On the preview it held at 16.6 a second with a median answer of about 0.5 seconds and a 99th percentile of about 1.1 seconds. Nothing was lost.</p>
<p>A customer's drones are pinned to a log by fleet, and every log has its own signing key and its own public checkpoint, so a receipt from any of them verifies offline with the same code.</p>
<h2>Bulk requests</h2>
<p>A bulk request stamps up to 100 messages at once, and they share batches.</p>
<div class="scroll"><table><thead><tr><th scope="col">Messages in one request</th><th scope="col">Median / worst</th></tr></thead><tbody>
<tr><td>10</td><td>0.7 s / 1.4 s</td></tr>
<tr><td>100</td><td>1.9 s / 2.3 s</td></tr>
</tbody></table></div>
<p>Preview, one request at a time, five of each size. Receipts came back in the order sent, usage rose by exactly the number of new messages, a resend of the same request was not billed again, and three requests of 100 at the same moment all succeeded.</p>
<h2>What this does not show</h2>
<ul>
<li>Production for longer than 30 minutes, or faster than 900 a second. The six hour runs and the 32 log runs were on test servers.</li>
<li>Outside witnesses on the nine new logs. They co-sign the log that customer accounts use, and not yet the new ones.</li>
<li>More than one load generator. Everything came from one laptop.</li>
<li>VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</li>
</ul>
<p>More tables and the local correctness test are on the <a href="/benchmarks.html">benchmarks</a> page. The earlier local test is in <a href="/blog/does-vernot-cloud-hold-at-volume.html">We ran 500 simulated drones against VERNOT Cloud</a>.</p>`,
},
];
