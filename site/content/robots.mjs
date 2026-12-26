// Robots: signed ROS 2 commands. The clip is re-labelled from
// vernot-epuck-demo.mp4, the 3D scene is the Webots web export. assets/robots.js draws it.

import { SITE } from "./site.mjs";

export const robots = {
  path: "robots.html", side: true,
  title: "Signed commands for robots: VERNOT on ROS 2",
  description: "Try to hijack a live robot fleet that runs only orders signed with ML-DSA: edit, replay, forge, redirect or strip an order and watch each robot refuse. Plus a ROS 2 Jazzy and Webots demo with a 3D replay.",
  schema: ["org", "techarticle"], crumbs: [["Robots"]],
  scripts: ["/assets/checker.js", "/assets/swarm.js", "/assets/robots.js"],
  styles: ["/assets/swarm.css"],
  hero: `
<p class="eyebrow"><span class="pv">Live</span> Signs and verifies in your browser</p>
<h1>Try to hijack a robot fleet</h1>
<p class="lede">Four warehouse robots take orders only from fleet-control, and every order is signed. You hold the rogue radio. Change an order, replay it, forge it, steal a key or steer it to the wrong robot, and watch each robot check the bytes and refuse.</p>
<div class="fl" data-fleet aria-label="Live fleet: try to make a robot run an order fleet-control did not sign"><noscript><p class="small">The live fleet needs JavaScript, because it signs and verifies on your device.</p></noscript></div>
<p class="fl-note">Every order is a real VERNOT-NQ2 message signed with ML-DSA-44, and every check is the VERNOT library running on this page. The keys are sample keys made here from fixed public seeds. The robots are a drawing.</p>
`,
  body: `
<p class="eyebrow"><span class="pv">Draft</span> ROS 2 package in review, recorded in simulation</p>
<h2 style="margin-top:0">Signed commands for robots</h2>
<p>A robot should move only when its operator says so. With VERNOT, the operator signs each command and the robot checks the signature, the sender, the recipient and freshness before it moves.</p>

<h2>What the robot saw, and why it acted</h2>
<p>Signed commands say who told the robot what to do. The other half is a record of what it sensed and decided. The draft evidence kit hashes and chains each camera, lidar and IMU chunk and each decision, signs a checkpoint about once a second, and stamps one now and then. It shows the log is unchanged since capture. It does not show the sensors were right or explain the model beyond what is logged. <a href="/blog/signed-sensor-and-decision-evidence-robots-self-driving.html">Read how it works and what it costs</a>.</p>

<h2>What each attack runs into</h2>
<div class="scroll"><table>
<thead><tr><th>Attack</th><th>The robot says</th><th>Because</th></tr></thead>
<tbody>
<tr><td>Change the order</td><td><code>bad_signature</code></td><td>One changed byte breaks the signature.</td></tr>
<tr><td>Replay an order</td><td><code>replay</code></td><td>Each robot remembers the orders it ran.</td></tr>
<tr><td>Pose as fleet-control, forge the signature</td><td><code>bad_signature</code></td><td>Only fleet-control's secret key makes a signature its public key accepts.</td></tr>
<tr><td>Use your own key</td><td><code>key_unknown</code></td><td>The key is not in the registry.</td></tr>
<tr><td>Use another fleet's key</td><td><code>sender_not_allowed</code></td><td>The robot has an allow list.</td></tr>
<tr><td>Use a stolen key</td><td><code>key_revoked</code></td><td>Key status is checked on every message.</td></tr>
<tr><td>Play yesterday's order</td><td><code>stale</code></td><td>The signed time is outside the 5 minute window.</td></tr>
<tr><td>Change the time</td><td><code>bad_signature</code></td><td>The time is inside the signature.</td></tr>
<tr><td>Send to the wrong robot</td><td><code>not_for_this_robot</code></td><td>The recipient is inside the signature.</td></tr>
<tr><td>Strip the signature</td><td><code>unsigned</code></td><td>The robot refuses anything unsigned.</td></tr>
</tbody></table></div>

<h2>Watch it on ROS 2</h2>
<figure class="robo-demo">
<div class="robo-stage" id="robo-stage">
<video id="robo-video" controls muted playsinline preload="none" poster="/assets/robots/robot-poster.jpg" width="1280" height="616">
<source src="/assets/robots/robot-demo.mp4" type="video/mp4">
</video>
</div>
<div class="robo-bar">
<button type="button" class="btn" id="robo-3d" data-scene="/assets/robots/scene/index.w3d" data-animation="/assets/robots/scene/index.json">Open the 3D replay</button>
<span class="small">See the recorded run from any side, and jump to any command.</span>
</div>
<figcaption>An e-puck robot in Webots, driven over ROS 2 Jazzy. 27 seconds. Robot model and textures by Cyberbotics, Apache 2.0.</figcaption>
</figure>

<h2>What happens in the demo?</h2>
<div class="scroll"><table id="robo-runs">
<thead><tr><th>Command</th><th>Result</th><th>Moved</th></tr></thead>
<tbody>
<tr><td>Operator signs: drive forward</td><td>Runs</td><td>30.4 cm</td></tr>
<tr><td>The same command, replayed</td><td>Refused: <code>replay</code></td><td>0 cm</td></tr>
<tr><td>Another fleet key, not allowed on this robot</td><td>Refused: <code>sender_not_allowed</code></td><td>0 cm</td></tr>
<tr><td>A key the robot does not know</td><td>Refused: <code>key_unknown</code></td><td>0 cm</td></tr>
<tr><td>A signed command altered in transit</td><td>Refused: <code>bad_signature</code></td><td>0 cm</td></tr>
<tr><td>Operator signs: turn left</td><td>Runs</td><td>5.5 cm</td></tr>
</tbody></table></div>
<p>Every refusal is logged with its reason.</p>

<h2>How does the robot check?</h2>
<p>The operator signs each command with the <a href="/sdks.html">SDK</a>, addressed to one robot. The robot verifies it before acting: the signature must match an operator key it allows, the command must be fresh, and it must not have been seen before. Anything else is dropped and logged.</p>

<h2>What is it for?</h2>
<ul>
<li><strong>Commands, events and handoffs.</strong> Each one carries its own signature, so a log proves who ordered what, long after the fact.</li>
<li><strong>Telemetry and teleoperation.</strong> Use a <a href="/high-volume.html">stream</a>: frames are chained and signed at checkpoints about every second.</li>
<li><strong>Not motor control loops.</strong> A signed message is about 3.5 KB. Keep tight control loops on the robot.</li>
<li><strong>Next to SROS2.</strong> DDS Security protects the link. VERNOT proves who wrote each command, and the proof still holds after it is logged.</li>
</ul>

${SITE.v060 ? `<p>For drones, field systems and signed sensor and decision records, see <a href="/field-systems.html">Robots, drones and field systems</a>.</p>

` : ""}<h2>Status</h2>
<p>The lab above runs in your browser with real signatures. The ROS 2 package is in the open repository (<code>kit/vernot-ros2</code>), tested in simulation only and not on PyPI yet. You can also sign and verify commands with the <a href="/sdks.html">Python or TypeScript SDK</a>.</p>
`,
};
