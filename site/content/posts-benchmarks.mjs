// Posts for the 21 to 28 Dec 2026 load benchmarks. Numbers: docs/vernot/BENCHMARKS.md and docs/vernot/benchmarks/2026-12-21/.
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
  tldr: `<p>On the VERNOT Cloud <strong>preview</strong>, ten receipt logs held 770 stamps a second for 30 minutes and none were lost. 500 drones need far less: they sign 25,000 samples a second on the vehicles and send the Cloud about 17 stamps a second. The load came from one laptop, and this is not a production service level. Production runs one log today and was not measured. We also ran 500 simulated drones on a small local test machine to check correctness, not speed: all 30,000 stamps landed, in order, with no gaps, through a burst and a flood. A signer key revoked mid burst stamped nothing after the revoke was acknowledged.</p>`,
  faq: [
    ["Why not send every sensor sample to the Cloud?", "The kits sign every sample on the vehicle into a hash chain and send one blind stamp of a checkpoint about every 30 seconds and one at close. The Cloud only needs the checkpoint to date the whole chain."],
    ["How many stamps a second can it take?", "On the preview ten logs held 770 stamps a second for 30 minutes, and 32 logs took 1,923 a second for two minutes. One log tops out at about 315 a second with local test keys and about 200 with AWS signing, so we plan on about 150 a second for each log. The local test machine did only 50 to 55, which says nothing about Cloud speed. None of these is a service level, and production was not tested."],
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
<p>On separate test servers that sign through AWS, as production does, one log held 150 stamps a second for six hours. We have run that four times. The first run, on 23 December, lost nothing but wrote 10 of its 3,240,001 stamps to the log twice after a signing call did not complete. Each was billed once, and we fixed the cause the same day. The other three, on 28 and 31 December, took just over 3.2 million stamps each with none lost and none logged twice. Production runs one log today and was not measured. The details are in <a href="/blog/how-fast-is-vernot-cloud-stamping-and-how-it-scales.html">how fast VERNOT Cloud stamps and how it scales</a>.</p>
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
<p>One receipt log is one single-threaded object, so every log has a limit: about 50 to 55 stamps a second on the small test machine, about 315 on the preview with local test keys. Past that, callers get <code>503 busy</code> and retry with the same Idempotency-Key, so nothing is billed twice and nothing is lost, but the wait grows. The default limit of 600 stamps a minute per account also bites a big fleet: 500 drones every 30 seconds is 1,000 a minute, so we raise that limit for fleet customers. If a customer needs a sustained rate above what one log does, the way to scale is more logs (shards). They are built, off by default, and tested on the preview; see <a href="/blog/how-fast-is-vernot-cloud-stamping-and-how-it-scales.html">how fast VERNOT Cloud stamps and how it scales</a>.</p>
<h2>How we checked it</h2>
<p>A script rebuilt trust from the public trust keys and verified 300 random receipts per run offline (signature, attestation, inclusion proof, signed checkpoint), and checked the checkpoints seen during the run against each other with RFC 9162 consistency proofs. It is a sample, and it is the same code as <code>vernot verify</code>.</p>
<h2>What this does not show</h2>
<ul>
<li>The preview runs came from one laptop. The 500 drone test ran on one local machine with the load generator on the same 4 cores. Production was not tested.</li>
<li>In the local test, receipt storage in R2, the hourly outside anchors and hardware-held keys were not part of it.</li>
<li>VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</li>
</ul>
<p>The tables and the setup are on the <a href="/benchmarks.html">benchmarks</a> page.</p>`,
},
{
  slug: "how-fast-is-vernot-cloud-stamping-and-how-it-scales",
  title: "How fast VERNOT Cloud stamps, and how it scales",
  seoTitle: "VERNOT Cloud stamping speed: 150 a second on one log for six hours, 1,923 on 32 logs",
  description: "Measured on VERNOT Cloud test servers: one log signing through AWS took 150 stamps a second for six hours with none lost or logged twice, ten logs held 770 for 30 minutes, and 32 took 1,923. Includes a bug the first long run found.",
  summary: "What one receipt log does, how speed grows with more logs, what AWS signing changes, the bug a six hour run found, and the runs after the fix.",
  date: d,
  tldr: `<p>On our <strong>test servers</strong>, one receipt log that signs through AWS took 150 stamps a second for six hours on 31 December, in two parts: 3,240,135 stamps, none lost, none logged twice, one refused once and then accepted, half answered in about 0.54 seconds and 99 percent in about 0.85. Ten logs with local test keys held 770 a second for 30 minutes, and 32 logs took 1,923 a second over two minutes, with none lost. An earlier six hour run, on 23 December, found a bug: 10 stamps were logged twice after a signing call did not complete. Each was billed once, and we fixed it that day. We did not measure production, which runs one log today.</p>`,
  faq: [
    ["How many stamps a second does VERNOT Cloud do?", "On our test servers, one log signing through AWS held 150 stamps a second for six hours, and reached its limit at about 200. With local test keys one log reached about 315, ten logs held 770 for 30 minutes and 32 logs took 1,923 for two minutes. Production was not measured."],
    ["How does it scale past one log?", "By adding logs (shards). With the same light load on each log, ten did 643 a second, twenty 1,220 and thirty-two 1,923, so 32 logs kept 93 percent of the speed per log. We have not tested ten or more logs with AWS signing."],
    ["Did anything go wrong?", "Yes. In the first six hour run, on 23 December, one checkpoint signature did not complete, and the log stopped answering for about 11 seconds. It had saved ten stamps but told the sender to retry, and the retries were saved as new entries. Each stamp was billed once and the log's history still verified. We fixed it that day, and six hour runs on 28 and 31 December logged every stamp once. On 28 December the slowest stamp took 93 seconds, after a connection from our laptop went silent. On 31 December 29 stamps were refused once in the morning run and one in the evening run, and all were accepted on a retry."],
    ["How fast is a bulk request?", "On the preview, one request with 100 messages took a median of 1.9 seconds and one with 10 messages 0.7 seconds, five requests of each. Before the fix they took 46 and 5.2 seconds. Resending the same request returned the same receipts and was not billed again."],
    ["What did you change to get there?", "Four things in the path of a single stamp: stamps are collected into batches before they reach the log, the key check is done once per batch instead of once per stamp, flushes asked for during a batch now share the next batch, and a clock mismatch that made the log re-check keys was removed. Each fix came from the Server-Timing numbers of the run before it."],
    ["Is this a service level?", "No. Preview numbers, from one laptop over the public network, are not a production service level."],
  ],
  body: `
<h2>Long runs, 22 to 31 December</h2>
<div class="scroll"><table><thead><tr><th scope="col">Logs and keys</th><th scope="col">Stamps a second</th><th scope="col">Length</th><th scope="col">Stamps accepted</th><th scope="col">Answer time p50 / p99</th></tr></thead><tbody>
<tr><td>1, signed through AWS, 31 December, evening</td><td>150</td><td>6 hours, in two parts</td><td>3,240,135</td><td>0.54 / 0.85 s</td></tr>
<tr><td>1, signed through AWS, 31 December, morning</td><td>150</td><td>6 hours</td><td>3,240,001</td><td>0.47 / 0.73 s</td></tr>
<tr><td>1, signed through AWS, 28 December</td><td>150</td><td>6 hours</td><td>3,240,001</td><td>0.56 / 1.0 s</td></tr>
<tr><td>1, signed through AWS, 23 December</td><td>150</td><td>6 hours</td><td>3,240,001</td><td>1.1 / 2.4 s</td></tr>
<tr><td>10, local test keys</td><td>770</td><td>30 minutes</td><td>1,386,007</td><td>0.65 / 1.5 s</td></tr>
<tr><td>3, signed through AWS</td><td>300</td><td>60 minutes</td><td>1,080,001</td><td>0.81 / 2.2 s</td></tr>
</tbody></table></div>
<p>Nothing was lost. We chose these rates, so they are what the logs held and not the most they can do. In the 23 December run, answers did not get slower as the log grew from 662,000 to 3.9 million entries.</p>
<p>The AWS runs used separate test servers that sign attestations and checkpoints with keys held in AWS KMS, the way production does. AWS was not the limit: the three log run averaged 35 signatures a second in its busiest minute, against a default allowance of 1,000, because one signature covers a batch of stamps. What limits a log is the step that checks and attests each batch, which takes longer as the batch grows. In the AWS runs that log reached its limit at about 200 a second, with a typical wait of 2.9 seconds, so we plan on about 150 a second for each log.</p>
<h2>The bug the first six hour run found</h2>
<p>Late in the 23 December run one checkpoint signature did not complete, and the log stopped answering for about 11 seconds. It had already written a batch of ten stamps, but it answered <code>503 unavailable</code>, so the client sent them again. The log records which messages it has seen only after the whole step succeeds, so it did not recognize the retries and wrote ten new entries.</p>
<p>So 10 of 3,240,001 stamps are in that log twice. Each was billed once, both entries are real entries in the log, and the log's signed history still verified. We fixed it on 23 December. A message is now recorded in the same write as its entry, and a failed signature is tried again. If it still fails, a retry of the stamp returns the entry that is already there. Tests with a failing signer cover this. We checked production for failed stamp alerts and signing errors and found no sign of the problem. We did not compare every production entry.</p>
<h2>The second six hour run, 28 December</h2>
<p>We ran the same six hours again with the fix in. All 3,240,001 stamps were logged once, with none lost and none refused. Half were answered in about 0.56 seconds and 99 percent in about 1.02, about twice as fast as the first run. None of its 307,758 AWS signatures failed, so the run did not put the fix itself to the test. The tests with a failing signer do that.</p>
<p>It was not perfect. Twice a connection from our laptop went silent, and 134 stamps waited 15 to 93 seconds until they were sent again. We cannot say whether our router, the internet provider or Cloudflare dropped it. Our load tool made it worse by not noticing the silence, and we have fixed that. Two short stalls also held up 356 stamps for a few seconds: in one a signing step took 3.4 seconds, and in the other the log paused for about 2 seconds and we do not know why. In all, 669 of the 3,240,001 stamps took 3 seconds or more.</p>
<p>No log position was missing or repeated, all 24 consistency proofs verified, and so did 1,000 of 1,000 receipts we sampled and checked offline.</p>
<h2>Two more runs, 31 December</h2>
<p>On the morning of 31 December we ran the same six hours again, on newer code with a faster signing library. All 3,240,001 stamps were logged once, and none were lost. Half were answered in about 0.47 seconds and 99 percent in about 0.73. But steps inside our service sometimes gave no answer for a few seconds, and <strong>29 stamps were refused once</strong> and accepted when sent again. The slowest took 6.7 seconds.</p>
<p>So we gave those steps more time and another try, and ran it again that evening. <strong>This last run has a break in it.</strong> Our laptop was unplugged after 2 hours 33 minutes and the test stopped itself. We ran the missing 3 hours 27 minutes later the same night, on the same servers, code and log. Together the two parts took 3,240,135 stamps, with <strong>none lost, none logged twice and one refused once</strong>, then accepted. Half were answered in about 0.54 seconds and 99 percent in about 0.85. The slowest took 8.9 seconds, and 39 took 3 seconds or more. In the 5 minute check before it, at 330 a second over three logs, 1 of 99,001 stamps was also refused once and then accepted.</p>
<p>After both runs on 31 December we picked receipts at random and checked them offline: 1,000 from the morning run and 2,000 from the evening run, and every one verified. Every snapshot of the log we took during the runs fits its final state, so nothing was rewritten or removed.</p>
<h2>More logs, 22 December</h2>
<div class="scroll"><table><thead><tr><th scope="col">Logs</th><th scope="col">Stamps in flight per log</th><th scope="col">Length</th><th scope="col">Stamps a second</th><th scope="col">Answer time p50 / p99</th></tr></thead><tbody>
<tr><td>10</td><td>42</td><td>2 minutes</td><td>643</td><td>0.64 / 1.0 s</td></tr>
<tr><td>20</td><td>42</td><td>2 minutes</td><td>1,220</td><td>0.66 / 1.2 s</td></tr>
<tr><td>32</td><td>42</td><td>2 minutes</td><td>1,923</td><td>0.67 / 1.2 s</td></tr>
<tr><td>10</td><td>150</td><td>20 seconds</td><td>1,463</td><td>0.89 / 2.4 s</td></tr>
<tr><td>32</td><td>150</td><td>30 seconds</td><td>3,997</td><td>0.98 / 3.7 s</td></tr>
</tbody></table></div>
<p>Preview server, local test keys, nothing lost. In the last run 1,041 connections were reset, and every stamp got through on a retry. Treat the two short runs as bursts, not as rates we have held.</p>
<h2>One log past its limit</h2>
<div class="scroll"><table><thead><tr><th scope="col">Stamps a second offered</th><th scope="col">Accepted</th><th scope="col">Answer time p50 / p99</th></tr></thead><tbody>
<tr><td>100</td><td>99</td><td>0.66 / 1.7 s</td></tr>
<tr><td>200</td><td>197</td><td>1.0 / 2.3 s</td></tr>
<tr><td>300</td><td>288</td><td>2.0 / 3.9 s</td></tr>
<tr><td>400</td><td>315</td><td>4.0 / 6.5 s</td></tr>
</tbody></table></div>
<p>Local test keys, a minute at each step. We then offered one log about twice what it can take. It answered 28,869 tries with <code>503 busy</code> and a <code>Retry-After</code>, billed none of them, and accepted 20,373 stamps in 76 seconds. Those waited 6 seconds, and up to 20 for the slowest one percent. Our client gave up on 8 stamps after 40 refusals each.</p>
<h2>How we got there: the 21 December runs</h2>
<p>We ran the same fleet test we used locally, from our internal test harness, against the VERNOT Cloud preview worker: real network, Cloudflare scheduling, the real attester call. Every stamp was a blind ML-DSA-44 stamp, the hash of the message and never its content. The load came from one Mac, preview only, never production.</p>
<p>Two kinds of load. In a <strong>closed-loop</strong> test every drone waits for its last answer before it sends the next stamp, so the rate it reaches is limited by latency and the drone count. In an <strong>open-loop</strong> test stamps are sent on schedule whatever is still in flight, so it shows what the service sustains when offered more than it can take.</p>
<h2>The drone cadence holds</h2>
<p>500 drones stamping every 30 seconds is about 17 stamps a second, the rate the drone and robot kits produce. On the preview it held at 16.6 a second with a median answer of about 0.5 seconds and a 99th percentile of about 1.1 seconds. Nothing was lost.</p>
<h2>One log, as fixes went in</h2>
<div class="scroll"><table><thead><tr><th scope="col">Stamps a second offered</th><th scope="col">Before the fixes</th><th scope="col">After the fixes</th></tr></thead><tbody>
<tr><td>100</td><td>83</td><td>99</td></tr>
<tr><td>200</td><td>92, median 2.2 s</td><td>167, median 1.1 s</td></tr>
<tr><td>400</td><td>not run</td><td>231, median 1.5 s</td></tr>
</tbody></table></div>
<p>Closed loop, nothing lost, no refusals, every audit clean (no duplicate or missing log positions, every sampled receipt and consistency proof verified). An earlier run that night had failed even the 17-a-second cadence, losing 916 of 5,000 stamps, partly because our own test client retried too fast. Four changes in the stamping path moved the numbers: batching in front of the log, the key check once per batch instead of once per stamp, flushes asked for during a batch sharing the next batch, and a clock mismatch that made the log re-check keys.</p>
<h2>The ceiling of one log that day</h2>
<p>Open loop at 400 stamps a second offered for 60 seconds: all 24,000 accepted, at about 240 a second, with a median answer of about 6 seconds. At 800 a second offered, the log still took about 241 a second, latency passed 8 seconds, and 0.8 percent of stamps gave up after 40 retries. The load generator also logged many network errors at that many open connections, which look like the laptop and not the service. We stopped there. So one log sustained about 240 stamps a second in that run, and extra load turns into waiting, not into wrong data: no duplicates, no gaps, no failed receipts.</p>
<h2>Two and three logs, same total load</h2>
<div class="scroll"><table><thead><tr><th scope="col">Logs</th><th scope="col">Stamps a second at 400 offered</th><th scope="col">Median answer</th></tr></thead><tbody>
<tr><td>1</td><td>179</td><td>1.8 s</td></tr>
<tr><td>2</td><td>252</td><td>1.1 s</td></tr>
<tr><td>3</td><td>344</td><td>0.9 s</td></tr>
</tbody></table></div>
<p>Closed loop, back to back, nothing lost. The second log added 73 stamps a second and the third 92. One log varied between runs at this load: 179 here, 231 in the table above. So read the gain as a direction and not an exact ratio.</p>
<h2>Three, six and ten logs, same load per log</h2>
<p>Then we kept the load on each log the same, 150 stamps in flight, and added logs. This is the fairer test of scaling, because the total load grows with the number of logs.</p>
<div class="scroll"><table><thead><tr><th scope="col">Logs</th><th scope="col">Stamps in flight</th><th scope="col">Stamps a second</th><th scope="col">Answer time p50 / p99</th></tr></thead><tbody>
<tr><td>3</td><td>450</td><td>345</td><td>1.1 s / 5.0 s</td></tr>
<tr><td>6</td><td>900</td><td>690</td><td>1.1 s / 5.4 s</td></tr>
<tr><td>10</td><td>1,500</td><td>838</td><td>1.3 s / 3.7 s</td></tr>
<tr><td>10</td><td>2,500</td><td>883</td><td>2.0 s / 4.5 s</td></tr>
</tbody></table></div>
<p>Accepted stamps divided by the whole run time, 15 to 31 seconds a run, nothing lost. From three logs to six the rate doubled. Ten logs added less, and putting more in flight mostly added waiting. Looking at the runs again, our own test client explains at least part of that: in the ten log runs shown it held at most 125 connections open per log, so the stamps above that waited on the laptop before they were sent, and that wait is in the answer times. With a better client the next day, ten logs reached 1,463 a second at the same load.</p>
<p>The setups were not identical. In the three and six log runs each of six accounts used several logs. In the ten log runs shown, ten accounts used one log each. With ten logs and six accounts we saw 845 a second in one run. In an earlier run a single request hung for 90 seconds; that run took 779 a second over its 30 second window. In both, stamps waited longer before they reached a log. The preview build also changed between some runs.</p>
<p>A customer's drones are pinned to a log by fleet, and every log has its own signing key and its own public checkpoint, so a receipt from any of them verifies offline with the same code.</p>
<h2>Bulk requests</h2>
<p>A bulk request stamps up to 100 messages at once. It was slow: about half a second a message, one after another. After a fix on the same day the messages share batches.</p>
<div class="scroll"><table><thead><tr><th scope="col">Messages in one request</th><th scope="col">Before, median / worst</th><th scope="col">After, median / worst</th></tr></thead><tbody>
<tr><td>10</td><td>5.2 s / 5.6 s</td><td>0.7 s / 1.4 s</td></tr>
<tr><td>100</td><td>46.2 s / 46.6 s</td><td>1.9 s / 2.3 s</td></tr>
</tbody></table></div>
<p>Preview, one request at a time, five of each size. Receipts came back in the order sent, usage rose by exactly the number of new messages, a resend of the same request was not billed again, and three requests of 100 at the same moment all succeeded.</p>
<h2>What this does not show</h2>
<ul>
<li>Production. It runs one log today and was not tested. More logs were turned on only on test servers.</li>
<li>The most ten or more logs can sustain, or any of those runs with AWS signing.</li>
<li>Where Cloudflare places a log. We did not control it. With AWS signing three logs had typical waits of 0.6, 0.8 and 1.3 seconds under the same load, and the 23 December six hour run used the middle one.</li>
<li>More than one load generator. Everything came from one laptop. A few of its connections dropped in the long runs, and the longest waits were 136 seconds on 23 December and 93 on 28 December.</li>
<li>A comparison of every message in every run. We checked all logs for missing or repeated positions and verified a sample of receipts offline. We found the ten repeated messages by comparing hashes around the stall.</li>
<li>Production under load. The change we tested on the evening of 31 December went live there the same evening, but we have not load tested production.</li>
<li>The hourly outside anchors, which were off on the AWS test servers.</li>
<li>VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</li>
</ul>
<p>More tables and the local correctness test are on the <a href="/benchmarks.html">benchmarks</a> page. The earlier local test is in <a href="/blog/does-vernot-cloud-hold-at-volume.html">We ran 500 simulated drones against VERNOT Cloud</a>.</p>`,
},
];
