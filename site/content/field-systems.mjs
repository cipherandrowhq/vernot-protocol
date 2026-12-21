// Use-case page: signed command and sensor records for robots, drones and field systems. Ships with SDK 0.6.0 (SITE.v060).
// Facts follow robots.mjs (the lab and the ROS 2 demo, in simulation) and kit/vernot-evidence (PR 769, red team PR 784; figures are
// simulated, on one cloud core). Not run on a robot, a drone or a vehicle. No claim of military use, customers or certification.
import { existsSync } from "node:fs";

const hasEvidence = existsSync(new URL("./posts-evidence.mjs", import.meta.url));
const evidence = hasEvidence ? `<a href="/blog/signed-sensor-and-decision-evidence-robots-self-driving.html">Signed sensor and decision evidence</a>` : "Signed sensor and decision evidence";
// The MAVLink flight log page comes from its own PR (drone-flight-log.mjs); link it only when it is in the build.
const hasFlightLog = existsSync(new URL("./drone-flight-log.mjs", import.meta.url));
const flightLog = hasFlightLog ? `<a href="/drone-flight-log.html">signed flight log for MAVLink drones</a>` : "";
const steps = [
  ["The order is signed", "The operator signs each command with ML-DSA-44, addressed to one vehicle."],
  ["The vehicle checks it", "Signature, sender, recipient and age are checked before it moves. Anything else is refused and logged."],
  ["What it sensed and chose is recorded", "Each sensor chunk and each decision becomes one record in a hash-chained log."],
  ["A checkpoint is signed", "About once a second the chain head is signed. One signature covers everything before it."],
  ["A stamp, now and then", "Optional: VERNOT Cloud stamps a checkpoint, blind, about every 30 seconds. No sensor data leaves the vehicle."],
];

export const fieldSystems = {
  path: "field-systems.html", side: true,
  title: "Signed command and sensor records for robots, drones and field systems",
  description: "Sign the orders a drone or robot receives, and the sensor data and decisions it records, with ML-DSA-44. Anyone can later check who ordered what and that nothing was changed. Honest limits.",
  schema: ["org", "techarticle"], crumbs: [["Robots, drones and field systems"]],
  body: `
<h1>Robots, drones and field systems</h1>
<p class="lede">After something goes wrong, three questions matter: who ordered it, what did it sense, and why did it act. VERNOT signs the answers as they are made, so they can be checked later by someone who does not trust the operator, the maker or the log keeper.</p>

<ol class="fs-chain" aria-label="From an order to a stamp">${steps.map(([h, t], i) => `<li style="--i:${i}"><b>${h}</b><span>${t}</span></li>`).join("")}</ol>

<h2>Three questions, three records</h2>
<div class="scroll"><table>
<thead><tr><th scope="col">Question</th><th scope="col">Record</th><th scope="col">What can be checked</th></tr></thead>
<tbody>
<tr><td>Who ordered it?</td><td>A signed command, addressed to one vehicle</td><td>The key that signed it, that it is unchanged, that it was for this vehicle, and that it was not replayed. A forged, edited, stale or misdirected order is refused before the vehicle moves.</td></tr>
<tr><td>What did it sense?</td><td>A sample record per sensor chunk: stream, sequence, time, size, SHA-256</td><td>That the camera frame, lidar sweep or IMU batch you hold is the one recorded at capture time. The data stays where you keep it.</td></tr>
<tr><td>Why did it act?</td><td>A decision record: the samples it read, the model and version, hashes of the plan and the command</td><td>Which inputs and which model produced a command. It does not explain why the model chose it.</td></tr>
</tbody></table></div>

<h2>Where it fits</h2>
<div class="fs-cols">
<div><h3>Drones and aerial robots</h3><p>Sign mission uploads, mode changes and returns from the ground station, and record what the vehicle sensed and decided. Works for vehicles that publish ROS 2 topics or write MCAP files.${hasFlightLog ? ` For ArduPilot and PX4 over MAVLink, see the ${flightLog}.` : ""}</p></div>
<div><h3>Ground robots and fleets</h3><p>Fleet-control signs each order for one robot. Try to hijack a simulated fleet on the <a href="/robots.html">Robots page</a>.</p></div>
<div><h3>Field systems and remote sites</h3><p>Signing and checking are local and need no connection. A stamp needs one, so queue it for when the link is back.</p></div>
<div><h3>Contractors and suppliers</h3><p>Orders, handoffs and certificates between a prime, subcontractors and suppliers, signed with a post-quantum key. See the <a href="/blog/post-quantum-signing-defense-supply-chains-contractors.html">post</a>.</p></div>
</div>

<h2>Tested in a simulator</h2>
<p>We flew a simulated quadcopter (ArduPilot ArduCopter SITL) on signed orders: take off to 15 m, go 40 m north, land. The onboard gate verified each order before it reached the autopilot, and every telemetry message went into an MCAP file and a signed evidence log.</p>
<div class="scroll"><table>
<thead><tr><th scope="col">Test</th><th scope="col">Result</th></tr></thead>
<tbody>
<tr><td>Three signed orders</td><td>Accepted. The drone climbed to 15 m, moved 40.5 m and landed.</td></tr>
<tr><td>Edited, replayed, wrong-drone, unknown-signer and stale orders</td><td>Each refused (<code>bad_signature</code>, <code>replay</code>, <code>recipient_mismatch</code>, <code>sender_mismatch</code>, <code>stale</code>). The drone did not move.</td></tr>
<tr><td>The evidence log</td><td>5,834 records (5,824 telemetry messages), 23 signed checkpoints. Verified complete. The MCAP file holds exactly the signed messages.</td></tr>
<tr><td>Tampering</td><td>One changed byte in the MCAP file, a removed record, a cut log, an old log passed off as a new run and a log signed by another key were each caught.</td></tr>
</tbody></table></div>
<p>20 of 20 checks passed on two runs. The harness is <code>kit/vernot-evidence-sitl</code>: run it yourself. It is a simulation, so it shows the pattern working end to end, not how it behaves on a particular airframe or flight computer.</p>

<h2>What it costs on the vehicle</h2>
<p>Measured by <code>kit/vernot-evidence/bench/bench.py</code> in a simulation of one vehicle for 10 seconds (six cameras at 30 Hz with 100 KB frames, a lidar at 10 Hz with 300 KB sweeps, an IMU at 200 Hz, a CAN bus at 100 Hz, a decision at 10 Hz), on one cloud core. Not measured on a real vehicle computer; measure on yours.</p>
<div class="scroll"><table>
<thead><tr><th scope="col">Measure</th><th scope="col">Result</th></tr></thead>
<tbody>
<tr><td>Recording speed</td><td>about 16 times real time</td></tr>
<tr><td>Signing a checkpoint</td><td>about 1.6 ms</td></tr>
<tr><td>Log size</td><td>about 77 KB a second in this mix</td></tr>
<tr><td>A signed command</td><td>about 3.5 KB</td></tr>
</tbody></table></div>
<p>A signed command is not for a control loop. Keep stabilization, motor control and stop logic on the vehicle.</p>

<h2>What it does not do</h2>
<ul>
<li>It does not make a vehicle safe or lawful to operate. It is a tamper-evident record, not a safety layer, and not a certification.</li>
<li>It does not prove the sensors worked, were calibrated or were aimed right, or that a decision was sound. Anything never recorded is not covered.</li>
<li>Records after the last signed checkpoint are reported as unsigned if the vehicle loses power. A stamp made later proves the record existed by then.</li>
<li>A key held in software on the vehicle can be read by whoever controls that software. Use hardware keys where you can.</li>
<li>Tested in simulation (above), not flown on real hardware, and not run against live VERNOT Cloud.</li>
<li>${hasFlightLog ? `MAVLink drones have their own kit, the ${flightLog}. Other radio protocols with their own framing need an adapter, and none is built.` : "Radio protocols with their own framing, such as MAVLink, need an adapter. None is built."}</li>
<li>Not approved for classified or national security systems, no FIPS 140-3 module, no outside audit yet.</li>
</ul>

<h2>Read more</h2>
<ul>
<li><a href="/blog/tamper-evident-command-logs-drones-robots.html">Tamper-evident command logs for drones and robots</a></li>
<li>${evidence}</li>
<li><a href="/blog/post-quantum-signing-defense-supply-chains-contractors.html">Post-quantum signing for defense supply chains and contractors</a></li>
${hasFlightLog ? `<li><a href="/drone-flight-log.html">Signed flight log for MAVLink drones</a></li>\n` : ""}<li><a href="/robots.html">Robots: signed ROS 2 commands, with a tamper lab</a> · <a href="/high-volume.html">Batches and streams</a> · <a href="/sdks.html">SDKs</a></li>
</ul>
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet. Written by John Nowlan, Cipher & Row.</p>`,
};
