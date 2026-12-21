// Post on the signed flight log for MAVLink drones. Facts follow kit/vernot-mavlink (draft, unpublished): its tests, bench/bench.py and
// sitl/run_sitl.py (ArduPilot ArduCopter SITL, 21 Dec 2026). Run in simulation only, against ArduPilot only: not PX4, not a real
// drone. Ships with SDK 0.6.0 (SITL flag SITE.v060). No claim of military use, customers or certification.
import { SITE } from "./site.mjs";

const d = SITE.postDate;

export const FLIGHTLOG_POSTS = SITE.v060 ? [
{
  slug: "signed-flight-log-mavlink-drones-ardupilot-px4",
  title: "A signed flight log for MAVLink drones, tested on ArduPilot",
  seoTitle: "Signed, tamper-evident flight log for MAVLink drones (tested on ArduPilot) | VERNOT",
  description: "A small proxy between the ground station and the drone records every MAVLink order and all telemetry into a signed, hash-chained log. Anyone can check later that nothing was edited or removed. Tested on the ArduPilot ArduCopter simulator; PX4 not yet.",
  summary: "How a MAVLink proxy turns the orders a drone received and what it sent back into a tamper-evident record, with the commands, the numbers and the limits.",
  date: d,
  tldr: `<p>When a drone does something it should not, the question that comes up every time is who ordered it. The flight controller's own log lives on the drone, and the ground station's lives on the operator's laptop; either side can change theirs. The <code>vernot-mavlink</code> proxy sits between the ground station and the drone, passes every byte through unchanged, and writes a VERNOT evidence log of what crossed: each order (arm, take off, change mode, upload a mission or a geofence, set a parameter) and each telemetry message the drone sent back. Records are hash-chained, a checkpoint is signed about once a second with ML-DSA-44, and VERNOT Cloud can stamp one now and then. It also writes a standard <code>.tlog</code> that QGroundControl and Mission Planner can open. Anyone with the public key can check that the log is complete and unchanged. We flew a simulated ArduPilot quadcopter through it and every check passed, including seven kinds of tampering. It has not run against PX4 or on a real drone, and it shows what crossed the link, not which person typed it.</p>`,
  faq: [
    ["What does the signed flight log prove?", "That the orders and telemetry in the log are the ones that crossed the proxy, unedited, in order and with none removed, and that the proxy's key signed them. A stamp from VERNOT Cloud adds that the log existed, and was checked, at the time on the receipt."],
    ["Does it prove who gave an order?", "Not a person. It records the MAVLink system and component id that sent each order, the link it came in on, and an operator label you give the proxy. A ground station that nobody signs in to cannot tell two people apart, and neither can the proxy."],
    ["Does it work with PX4?", "It reads MAVLink frames, which PX4 and ArduPilot both speak, so it should. We have only tested it against the ArduPilot ArduCopter simulator. PX4 is not tested yet."],
    ["Does it change or delay the flight link?", "It does not edit, drop or reorder anything, and MAVLink 2 signing still works through it. An order is written to the log before it is forwarded, which added about half a millisecond to a round trip on a loopback test in Python. Telemetry is forwarded first and recorded after. By default a recording failure never cuts the link; you can choose the opposite."],
    ["What does it miss?", "Anything that does not cross the proxy: a second link to the drone, an RC transmitter, a companion computer talking to the autopilot directly, and the flight controller's own onboard log. Radio packets lost before the proxy are not seen."],
    ["Is this a certified or approved flight recorder?", "No. It is a tamper-evident record. It is not a safety certification, an aviation approval or a legal flight data recorder, and it makes no vehicle compliant with any rule."],
  ],
  body: `
<h2>The problem</h2>
<p>After an incident the questions are the same every time. Who told the drone to take off? Was the geofence changed before the flight? What did the drone report just before it left the area? The answers sit in two places: the log on the drone and the log on the ground station. The party that holds a log can also change it, so everyone else has to take its word.</p>
<p>MAVLink, the protocol almost every ArduPilot and PX4 drone speaks, is the one place both sides meet. A proxy on that link sees every order and every answer, so it can sign them as they pass.</p>

<h2>How it works</h2>
<pre><code>ground station  &lt;-&gt;  [ vernot-mavlink proxy ]  &lt;-&gt;  autopilot
                          flight.jsonl  signed evidence log
                          flight.tlog   the frames, openable in QGroundControl</code></pre>
<ol>
<li><strong>Every frame is one sample.</strong> The sample holds the stream (for example <code>/mavlink/up/COMMAND_LONG</code> or <code>/mavlink/down/GLOBAL_POSITION_INT</code>), a time, a size and the SHA-256 of the whole raw frame. Hashes are salted, so a shared log does not give away small values. The frames themselves go into the <code>.tlog</code>.</li>
<li><strong>Every order is also a decision.</strong> Arm and disarm, take off, mode changes, mission and geofence uploads, parameter changes and the like get a decision record: the order's own sample, the latest heartbeat, position, battery and GPS samples it was sent against, a hash of the command and the sender. A burst of setpoints or stick input gets one decision when it starts, not one per frame. Requests that only ask for data, such as message intervals, are samples only.</li>
<li><strong>Orders are written first.</strong> The proxy logs an order, then forwards it. If the recorder fails (a full disk), telemetry and the link stay up and the log is marked unfinished, but high-risk commands such as arming, take-off, mission and parameter writes and payload release are held back, so an order that could not be recorded never reaches the vehicle. You choose which commands are held with <code>--hold</code>; disarm, land and return-to-launch are never held by default. <code>--fail-closed</code> holds everything instead.</li>
<li><strong>Checkpoints.</strong> About once a second the chain head is signed with ML-DSA-44. A closing checkpoint ends the log. Optionally VERNOT Cloud stamps one every 30 seconds and at close, blind: about 2.5 KB, never the flight data.</li>
</ol>
<p>This is the <a href="/blog/signed-sensor-and-decision-evidence-robots-self-driving.html">signed sensor and decision evidence</a> kit for robots, with a MAVLink front end.</p>

<h2>Try it</h2>
<pre><code>pip install vernot-mavlink      # not published yet; from the repo: kit/vernot-mavlink

# point the ground station at udp port 14551 instead of the drone
vernot-mavlink record --ground udpin:127.0.0.1:14551 --vehicle tcp:127.0.0.1:5760 \\
    --vehicle-id drone-1 --out flight --run "$CHALLENGE"

# afterwards, anywhere, with the public key
vernot-mavlink verify flight --peers keys.json --run "$CHALLENGE"
vernot-mavlink show flight --peers keys.json</code></pre>
<p><code>verify</code> exits 0 only when the log is complete, signed to the end, and the <code>.tlog</code> matches it frame for frame. <code>show</code> verifies first and then lists the orders and the drone's answers. Links can be <code>tcp</code>, <code>udp</code>, <code>tcpin</code>, <code>udpin</code> or a serial port. The Python API is the same pieces: <code>FlightRecorder</code>, <code>MavlinkProxy</code> and <code>check_flight</code>.</p>

<h2>What the log shows</h2>
<p>This is the listing for a flight of the ArduCopter simulator, after the checks passed (<code>vernot-mavlink show</code> prints the same rows with clock times and each command's parameters). The arming orders failed at first because the simulated GPS had no position estimate yet; the drone said so, and the log kept all of it.</p>
<pre><code>   3.1 s  order   PARAM_SET to 1 from 255/190
   4.1 s  order   COMMAND_LONG MAV_CMD_DO_SET_MODE to 1/0 from 255/190
   4.1 s  vehicle ack MAV_CMD_DO_SET_MODE: MAV_RESULT_ACCEPTED
   4.1 s  vehicle mode GUIDED
   5.1 s  order   COMMAND_LONG MAV_CMD_COMPONENT_ARM_DISARM to 1/1 from 255/190
   5.2 s  vehicle ack MAV_CMD_COMPONENT_ARM_DISARM: MAV_RESULT_FAILED
   5.2 s  vehicle says: Arm: Need Position Estimate
   9.2 s  order   COMMAND_LONG MAV_CMD_COMPONENT_ARM_DISARM to 1/1 from 255/190
   9.2 s  vehicle ack MAV_CMD_COMPONENT_ARM_DISARM: MAV_RESULT_ACCEPTED
   9.2 s  vehicle armed
  10.2 s  order   COMMAND_LONG MAV_CMD_NAV_TAKEOFF to 1/1 from 255/190
  10.2 s  vehicle ack MAV_CMD_NAV_TAKEOFF: MAV_RESULT_ACCEPTED
  12.1 s  order   SET_POSITION_TARGET_LOCAL_NED stream started from 255/190
  13.4 s  order   COMMAND_LONG MAV_CMD_DO_SET_MODE to 1/0 from 255/190
  13.4 s  vehicle mode LAND
  18.8 s  vehicle disarmed</code></pre>

<h2>What was tested</h2>
<p>The test flies ArduPilot ArduCopter in its software-in-the-loop simulator, headless, with a ground station that arms, takes off to 15 m, flies north on position setpoints and lands, all through the proxy (<code>kit/vernot-mavlink/sitl/run_sitl.py</code>). It then tampers with copies of the result. 13 of 13 checks passed on each of the last two runs.</p>
<div class="scroll"><table>
<thead><tr><th scope="col">Check</th><th scope="col">Result</th></tr></thead>
<tbody>
<tr><td>The drone obeys orders sent through the proxy</td><td>Armed, climbed to 15 m, flew north on setpoints, landed and disarmed.</td></tr>
<tr><td>The untouched flight</td><td>Verified complete, signed to the end, and the <code>.tlog</code> matched the log frame for frame: about 6,600 frames, 20 checkpoints, a 1.2 MB log and a 0.29 MB <code>.tlog</code> for about 20 seconds of wall time at five times speed.</td></tr>
<tr><td>The take-off order replaced in the <code>.tlog</code> by a well-formed frame asking for 99 m</td><td>Caught.</td></tr>
<tr><td>A block of frames removed, the <code>.tlog</code> cut short, the log cut in half, a decision record removed</td><td>Each caught.</td></tr>
<tr><td>An old flight passed off as a new one, and a log signed by another key</td><td>Both refused.</td></tr>
</tbody></table></div>
<p>35 unit tests also cover the proxy over TCP and UDP, MAVLink 1 and 2, junk bytes, a failing recorder, and the command line. The simulator is not a drone: it shows the pattern works end to end, not how it behaves on your airframe, radio or flight computer.</p>

<h2>What it costs</h2>
<p>Measured by <code>kit/vernot-mavlink/bench/bench.py</code> on one cloud core: 60 seconds of traffic at about 1,050 frames a second (1,000 telemetry frames and 50 setpoints a second, an order every 5 seconds).</p>
<div class="scroll"><table>
<thead><tr><th scope="col">Measure</th><th scope="col">Result</th></tr></thead>
<tbody>
<tr><td>Recording CPU, parsing included</td><td>about 20 to 30 microseconds a frame, 2 to 3% of one core</td></tr>
<tr><td>Added to an order's round trip</td><td>about half a millisecond at the median, about a millisecond at the 99th percentile (loopback, Python; direct was about 30 microseconds)</td></tr>
<tr><td>Log and <code>.tlog</code> size</td><td>about 186 KB and 39 KB a second, about 670 MB and 140 MB an hour, at this rate</td></tr>
<tr><td>Checking the flight</td><td>about 1 second for the 60 second flight</td></tr>
</tbody></table></div>
<p>Measure on your own computer and link. A telemetry radio, not the proxy, is usually the slow part.</p>

<h2>Honest limits</h2>
<ul>
<li>It proves what crossed the proxy is unchanged since it was recorded. It does not prove the drone obeyed, that its sensors were right, or that nothing happened off the link.</li>
<li>It shows which MAVLink system and component sent an order, and the operator label you gave it. It does not know which person was at the keyboard.</li>
<li>It sees only its own link. A second ground station on another link, an RC transmitter, a companion computer wired to the autopilot and the flight controller's onboard log are outside it.</li>
<li>Telemetry lost on the radio before it reaches the proxy is not in the log. Bytes the proxy cannot parse are forwarded unchanged and recorded as a gap.</li>
<li>The log and <code>.tlog</code> hold positions and commands in the clear (only the evidence log's hashes are salted). Keep them as you keep flight data, and keep the salt file with them.</li>
<li>A recording failure, such as a full disk, does not cut the link by default and the log is reported as unfinished; only the commands on the hold list (high-risk ones such as payload release) wait until they can be recorded.</li>
<li>Keep the signing key where its owner provisions it. A key held in software on the machine running the proxy can be read by whoever controls that machine.</li>
<li>Draft kit, not published. Tested in the ArduCopter simulator only. Not tested with PX4, on a real drone or radio, or against live VERNOT Cloud.</li>
<li>It is a tamper-evident record. It is not a certified flight recorder, an airworthiness approval or a safety case.</li>
</ul>
<p>Related: <a href="/drone-flight-log.html">the flight log page</a>, <a href="/robots.html">Robots</a> for signed commands, and <a href="/integrations.html">Integrations</a>.</p>
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
},
] : [];
