// Post on signed sensor and decision evidence for robots and self-driving vehicles. Facts follow kit/vernot-evidence
// (0.1.0) and its bench/bench.py. Not run on a robot or a vehicle; the ROS 2 adapter is tested with a stand-in node.
import { SITE } from "./site.mjs";

const d = SITE.postDate;

export const EVIDENCE_POSTS = [
{
  slug: "signed-sensor-and-decision-evidence-robots-self-driving",
  title: "Signed sensor and decision evidence for robots and self-driving vehicles",
  seoTitle: "Sign robot and self-driving sensor data and decision logs (MCAP, ROS 2) | VERNOT",
  description: "Hash and chain camera, lidar and IMU data and every decision record at capture, sign checkpoints with ML-DSA-44, stamp one in a while. What it proves, what it does not, and what it costs.",
  summary: "A way to show, later, that what a robot recorded and why it acted have not been changed since capture.",
  date: d,
  tldr: `<p>When a robot or a self-driving car does something wrong, the questions are what it saw and why it acted. VERNOT can sign the answer as it is recorded. Each sensor chunk (a camera frame, a lidar sweep, an IMU batch, an MCAP message) and each decision (the inputs it read, the model and version, a hash of the planner output, a hash of the command sent) becomes one record in a hash-chained log. About once a second a checkpoint signs the chain head with ML-DSA-44, and every so often one checkpoint is stamped by VERNOT Cloud, so one receipt covers everything before it. This proves the recorded data and the decision log are unchanged since capture. It does not prove the sensors were right, and it does not explain a model's reasoning beyond what the decision record names. The kit is new (<code>pip install vernot-evidence</code>, version 0.1.0), and it has not run on a robot.</p>`,
  faq: [
    ["What does it prove?", "That each recorded chunk and each decision record is the one written at capture time: not edited, not removed, not reordered, and signed by the vehicle's key. A stamp adds that the log existed, and was checked, at the time on the receipt."],
    ["What does it not prove?", "That the sensors were working or pointed the right way, that the model's choice was sound, or that anything unrecorded did not happen. A decision record shows which inputs and model produced a command; it does not explain why the model chose it."],
    ["Can a robot stamp every frame?", "No, and it does not need to. The log is chained, so one signed checkpoint covers every record before it, and one stamped checkpoint covers all of those. The default signs once a second and stamps once every 30 seconds."],
    ["Does it slow the control loop?", "Recording is hashing and appending a line. In a simulated mix of six cameras, a lidar, an IMU and a CAN bus on one core, the recorder ran about 16 times faster than real time. Signing a checkpoint took about 1.6 ms. Real vehicle computers are different; measure on yours."],
    ["Does Vernot Cloud receive the video?", "No. A blind stamp sends a key id, a digest and a signature, about 2.5 KB, never the log or the sensor data. You keep the data and the log."],
    ["Is this certified for safety or regulation?", "No. It is a tamper-evident record, not a safety certification, and VERNOT does not make a vehicle compliant with any rule."],
  ],
  body: `
<h2>The problem</h2>
<p>After a crash or a near miss, the data that matters is the camera video, the lidar, the IMU and the log of what the planner decided. That data sits on the vehicle or in the maker's cloud, and the party that holds it can also change it. A regulator, an insurer or a court has to take its word. Signing the data as it is recorded, with a key the vehicle holds, lets anyone check later that nothing was edited or dropped.</p>

<h2>What gets recorded</h2>
<div class="scroll"><table><thead><tr><th scope="col">Record</th><th scope="col">What it holds</th></tr></thead><tbody>
<tr><td>Sample</td><td>Stream name (a topic), sequence number, time, size and SHA-256 of the chunk. The data stays where you keep it (an MCAP file, a video segment).</td></tr>
<tr><td>Decision</td><td>References to the samples it read, the model name and version, SHA-256 of the planner output, SHA-256 of the command sent, and an optional note.</td></tr>
<tr><td>Checkpoint</td><td>The record count and chain head, the number of the checkpoint and the hash of the one before it, signed with ML-DSA-44.</td></tr>
</tbody></table></div>
<p>Each record is chained to the one before it: <code>h(i) = SHA-256(h(i-1) || SHA-256(record i))</code>. Change, remove, add or reorder any record and every later head changes, so the next checkpoint no longer matches. A checkpoint also names the one before it, so a removed checkpoint shows.</p>

<h2>Why batches</h2>
<p>A camera makes 30 frames a second. Signing each one with a post-quantum key, or stamping each one with a hosted service, is the wrong shape. The recorder only hashes and appends on the hot path. Signing happens on a timer, and the chain means one signed checkpoint vouches for everything before it. Stamping is rarer still: one stamp per 30 seconds by default, and one at close. A stamp request is about 2.5 KB and carries no sensor data.</p>

<h2>Plug it in</h2>
<pre><code>from vernot import Vernot, create_identity
from vernot_evidence import EvidenceRecorder

rec = EvidenceRecorder(Vernot(create_identity(), [], format="binary"), "drive.jsonl", "car-17")
img = rec.sample("/camera/front", frame_bytes, t_ns=t)
pts = rec.sample("/lidar", sweep_bytes, t_ns=t)
rec.decision([img, pts], model={"name": "planner", "version": "4.2"},
             plan=plan_bytes, command=command_bytes)
rec.close()</code></pre>
<p>For MCAP, wrap the writer and every message is hashed as it is written. For ROS 2, <code>attach(node, rec, topics)</code> subscribes with raw messages, so the bytes hashed are the serialized messages as sent. Later, <code>verify_evidence</code> recomputes the chain and checks every signature, and <code>check_mcap</code> checks that a file holds exactly the messages the log signed.</p>

<h2>What it costs</h2>
<p>Measured by <code>kit/vernot-evidence/bench/bench.py</code> on a 1 core cloud container, simulating 10 seconds of one vehicle: six cameras at 30 Hz with 100 KB frames, a lidar at 10 Hz with 300 KB sweeps, an IMU at 200 Hz, a CAN bus at 100 Hz and a decision at 10 Hz.</p>
<div class="scroll"><table><thead><tr><th scope="col">Measure</th><th scope="col">Result</th></tr></thead><tbody>
<tr><td>Recording speed</td><td>about 16 times real time, about 8,000 records and 350 MB of sensor data hashed per second</td></tr>
<tr><td>Signing a checkpoint</td><td>about 1.6 ms</td></tr>
<tr><td>Log size</td><td>about 77 KB per second, about 275 MB an hour, in this mix</td></tr>
<tr><td>Checking a log</td><td>about 22,000 records per second</td></tr>
</tbody></table></div>
<p>The log is mostly one line per sensor chunk, so it grows with message rate, not data size. Camera video is the data itself and is far larger than the log; keep it as you do now.</p>

<h2>Honest limits</h2>
<ul>
<li>It proves the recorded data and the decision log are unchanged since capture. It does not prove the sensors were correct, calibrated or aimed right.</li>
<li>It does not explain a model's reasoning beyond what you put in the decision record. Name the inputs, the model and version, and hash the output.</li>
<li>Anything never recorded is not covered. Records written after the last signed checkpoint are reported as unsigned if the vehicle loses power.</li>
<li>A stamp proves the log existed, and was checked, by the time on the receipt. Stamping an old file later proves only that it existed then.</li>
<li>Keep the vehicle's key where the owner provisions it. A key held in software on the vehicle can be read by whoever controls that software.</li>
<li>Version 0.1.0, new. Tested with generated data, a real MCAP file and ROS 2 Jazzy on one computer (Fast DDS and Cyclone DDS). Cyclone DDS does not number its messages, so a recording over it says it cannot rule out a loss. Not tested on a robot, a real vehicle or against live VERNOT Cloud.</li>
<li>It does not make a vehicle safe or compliant with any rule, and it is not a safety certification.</li>
</ul>
<p>Related: <a href="/robots.html">Robots</a> for signed commands, and <a href="/integrations.html">Integrations</a>.</p>
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
},
];
