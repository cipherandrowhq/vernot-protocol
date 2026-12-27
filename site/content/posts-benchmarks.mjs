// Post for the 21 Dec 2026 load benchmarks. Numbers: docs/vernot/BENCHMARKS.md and docs/vernot/benchmarks/2026-12-21/.
import { SITE } from "./site.mjs";

const d = SITE.postDate;

export const BENCHMARK_POSTS = [
{
  slug: "does-vernot-cloud-hold-at-volume",
  title: "We ran 500 simulated drones against VERNOT Cloud",
  seoTitle: "VERNOT Cloud load test: 838 stamps a second on ten logs, 500 drones, none lost",
  description: "On the VERNOT Cloud preview ten receipt logs took 838 stamps a second and one sustained about 240. A separate local test with 500 simulated drones checked that no stamp is lost, repeated or misordered under pressure.",
  summary: "How many stamps a second the VERNOT Cloud preview took, and what 500 simulated drones, a flood and a revoked key did to the log.",
  date: d,
  tldr: `<p>On the VERNOT Cloud <strong>preview</strong>, ten receipt logs took 838 stamps a second, six took 690 and one sustained about 240, with none lost at those settings. 500 drones need far less: they sign 25,000 samples a second on the vehicles and send the Cloud about 17 stamps a second. Those were short runs from one laptop, not a production service level. Production runs one log today and was not measured. We also ran 500 simulated drones on a small local test machine to check correctness, not speed: all 30,000 stamps landed, in order, with no gaps, through a burst and a flood. A signer key revoked mid burst stamped nothing after the revoke was acknowledged.</p>`,
  faq: [
    ["Why not send every sensor sample to the Cloud?", "The kits sign every sample on the vehicle into a hash chain and send one blind stamp of a checkpoint about every 30 seconds and one at close. The Cloud only needs the checkpoint to date the whole chain."],
    ["How many stamps a second can it take?", "On the preview worker one log sustained about 240 stamps a second when we offered 400, with a median answer of about 6 seconds because the log was full. Six logs did 690 and ten did 838, with a median answer of 1.1 and 1.3 seconds. The local test machine did only 50 to 55, which says nothing about Cloud speed. None of these is a service level, and production was not tested."],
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
<tr><td>10, 150 stamps in flight per log</td><td>838</td><td>1.3 s</td><td>0</td></tr>
<tr><td>6, 150 stamps in flight per log</td><td>690</td><td>1.1 s</td><td>0</td></tr>
<tr><td>1, offered 400 a second</td><td>240</td><td>5.9 s</td><td>0</td></tr>
</tbody></table></div>
<p>So ten logs took about 50 times what 500 drones send, and one log about 14 times. More logs is how capacity grows. At its limit a log makes callers wait: the 5.9 seconds is that wait. At the drone rate of 17 a second the preview answered in about 0.5 seconds. These were short runs from one laptop, and preview signs with local keys while production signs with AWS KMS keys, so they are not production speeds. Production runs one log today. The steps in between are in <a href="/blog/how-fast-is-vernot-cloud-stamping-and-how-it-scales.html">how fast VERNOT Cloud stamps and how it scales</a>.</p>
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
<p>One receipt log is one single-threaded object, so every log has a limit: about 50 to 55 stamps a second on the small test machine, about 240 on the preview. Past that, callers get <code>503 busy</code> and retry with the same Idempotency-Key, so nothing is billed twice and nothing is lost, but the wait grows. The default limit of 600 stamps a minute per account also bites a big fleet: 500 drones every 30 seconds is 1,000 a minute, so we raise that limit for fleet customers. If a customer needs a sustained rate above what one log does, the way to scale is more logs (shards). They are built, off by default, and tested on the preview; see <a href="/blog/how-fast-is-vernot-cloud-stamping-and-how-it-scales.html">how fast VERNOT Cloud stamps and how it scales</a>.</p>
<h2>How we checked it</h2>
<p>A script rebuilt trust from the public trust keys and verified 300 random receipts per run offline (signature, attestation, inclusion proof, signed checkpoint), and checked the checkpoints seen during the run against each other with RFC 9162 consistency proofs. It is a sample, and it is the same code as <code>vernot verify</code>.</p>
<h2>What this does not show</h2>
<ul>
<li>The preview runs were short and came from one laptop. The 500 drone test ran on one local machine with the load generator on the same 4 cores. Production was not tested.</li>
<li>The largest local log was 17,500 receipts and the preview log held about 520,000. We did not inject a million.</li>
<li>In the local test, receipt storage in R2, the hourly outside anchors and hardware-held keys were not part of it.</li>
<li>VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</li>
</ul>
<p>The tables and the setup are on the <a href="/benchmarks.html">benchmarks</a> page.</p>`,
},
{
  slug: "how-fast-is-vernot-cloud-stamping-and-how-it-scales",
  title: "How fast VERNOT Cloud stamps, and how it scales",
  seoTitle: "VERNOT Cloud stamping speed on the preview: 240 a second on one log, 690 on six, 838 on ten",
  description: "Measured on the VERNOT Cloud preview worker: the 17-a-second drone cadence holds, one receipt log sustains about 240 stamps a second, six logs did 690 and ten did 838. Setup and limits included.",
  summary: "Preview measurements of VERNOT Cloud stamping: what one receipt log does, what three, six and ten logs did, how fast bulk requests are, what changed to get there, and what we have not measured.",
  date: d,
  tldr: `<p>On the VERNOT Cloud <strong>preview</strong> worker, the drone and robot kit rate (about 17 stamps a second from 500 drones) held with a median answer of about 0.5 seconds. One receipt log sustained about 240 stamps a second when we offered far more. With three logs we measured 345 stamps a second, with six 690 and with ten 838, with nothing lost. More logs is how Cloud scales further, though ten added less per log than six. A bulk request of 100 messages now takes about 1.9 seconds, down from 46. We did not measure production, and preview signs with local keys, not the hardware-backed keys production uses.</p>`,
  faq: [
    ["How many stamps a second does VERNOT Cloud do?", "On the preview worker, one receipt log sustained about 240 stamps a second under an open-loop test that offered 400 and 800 a second. At 400 offered nothing was lost and the median answer took about 6 seconds. At 800 offered 0.8 percent of stamps gave up after 40 retries. Production was not measured, and the production signing path uses hardware-backed keys that preview does not."],
    ["How does it scale past one log?", "By adding logs (shards). With 150 stamps in flight per log on the preview, three logs did 345 a second, six did 690 and ten did 838, with nothing lost and a receipt from each log verified offline. Ten logs added less per log than six, partly because our test client ran short of open connections, so we have not found their limit. We do not publish a number we have not measured."],
    ["How fast is a bulk request?", "On the preview, one request with 100 messages took a median of 1.9 seconds and one with 10 messages 0.7 seconds, five requests of each. Before the fix they took 46 and 5.2 seconds. Resending the same request returned the same receipts and was not billed again."],
    ["What did you change to get there?", "Four things in the path of a single stamp: stamps are collected into batches before they reach the log, the key check is done once per batch instead of once per stamp, flushes asked for during a batch now share the next batch, and a clock mismatch that made the log re-check keys was removed. Each fix came from the Server-Timing numbers of the run before it."],
    ["Is this a service level?", "No. Preview numbers, from one laptop over the public network, are not a production service level."],
  ],
  body: `
<h2>What we measured</h2>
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
<h2>The ceiling of one log</h2>
<p>Open loop at 400 stamps a second offered for 60 seconds: all 24,000 accepted, at about 240 a second, with a median answer of about 6 seconds. At 800 a second offered, the log still took about 241 a second, latency passed 8 seconds, and 0.8 percent of stamps gave up after 40 retries. The load generator also logged many network errors at that many open connections, which look like the laptop and not the service. We stopped there. So one log sustains about 240 stamps a second on the preview, and extra load turns into waiting, not into wrong data: no duplicates, no gaps, no failed receipts.</p>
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
<p>Accepted stamps divided by the whole run time, 15 to 31 seconds a run, nothing lost. From three logs to six the rate doubled. Ten logs added less, and putting more in flight mostly added waiting. Looking at the runs again, our own test client explains at least part of that: in the ten log runs shown it held at most 125 connections open per log, so the stamps above that waited on the laptop before they were sent, and that wait is in the answer times. We have not found the limit of ten logs.</p>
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
<li>Production. Preview signs with local keys, while production signs with hardware-backed AWS KMS keys, so the production signing step is not measured yet.</li>
<li>The full log check on the runs with several logs. There we verified one receipt from each log offline, and in the three, six and ten log runs also checked that no log position was missing or used twice.</li>
<li>A long run at the higher rates. The three, six and ten log runs lasted about half a minute or less.</li>
<li>More than one load generator. Everything came from one laptop, so the highest rates measured are also limited by that laptop.</li>
<li>The largest log held about 520,000 receipts. We did not inject a million.</li>
<li>Logs are off by default and were turned on in the preview only for the test, then turned off.</li>
<li>VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</li>
</ul>
<p>More tables and the local correctness test are on the <a href="/benchmarks.html">benchmarks</a> page. The earlier local test is in <a href="/blog/does-vernot-cloud-hold-at-volume.html">We ran 500 simulated drones against VERNOT Cloud</a>.</p>`,
},
];
