// Page: vernot-evidence adapters for LeRobot, Isaac Lab, Viam, Formant and DJI. Needs vernot-evidence 0.2.0 (SITE.robotPlatforms).
// Facts follow kit/vernot-evidence/PLATFORMS.md and the runs in kit/vernot-evidence/tests/platforms (22 Dec 2026). Nothing ran on a physical robot or drone.
export const robotPlatforms = {
  path: "robot-platforms.html", side: true,
  title: "Signed logs for LeRobot, Isaac Lab, Viam, Formant and DJI",
  seoTitle: "Tamper-evident robot logs for LeRobot, NVIDIA Isaac Lab, Viam, Formant and DJI Cloud API | VERNOT",
  description: "Add a signed, tamper-evident log to a robot built on Hugging Face LeRobot, NVIDIA Isaac Lab, Viam or Formant, or to DJI Cloud API traffic. What each adapter records, what it was tested against and what it cannot see.",
  schema: ["org", "techarticle"], crumbs: [["Robot platforms"]],
  body: `
<h1>Signed logs for the robot platform you already use</h1>
<p class="lede">Add a line or two and what your robot saw, what it was told and what it did go into one signed log. Anyone with your public key can later check that nothing was changed, and whether anything is missing.</p>
<pre><code>pip install vernot-evidence</code></pre>

<h2>Five platforms</h2>
<div class="scroll"><table>
<thead><tr><th scope="col">Platform</th><th scope="col">What you add</th><th scope="col">What we tested it against</th></tr></thead>
<tbody>
<tr><td><a href="#lerobot">Hugging Face LeRobot</a></td><td><code>vernot-lerobot</code> in front of your command</td><td>LeRobot 0.7.1's own record and rollout tools, with simulated robots and a published ACT policy</td></tr>
<tr><td><a href="#isaac">NVIDIA Isaac Lab</a></td><td><code>EvidenceEnv(env, rec)</code></td><td>Isaac Lab 3.0.0 with the Newton engine on a CPU, not Isaac Sim</td></tr>
<tr><td><a href="#viam">Viam</a></td><td><code>signer.attach(part)</code>, or a module on the machine</td><td>The real <code>viam-server</code> with its simulated parts</td></tr>
<tr><td><a href="#formant">Formant</a></td><td><code>attach(client, rec)</code></td><td>Formant's Agent SDK against a stand-in agent, not the real one</td></tr>
<tr><td><a href="#dji">DJI Cloud API</a></td><td><code>vernot-dji record</code></td><td>The 552 message samples in DJI's documents, through a real MQTT broker, not a DJI drone</td></tr>
</tbody></table></div>
<p>None of this has run on a physical robot or drone yet. If a recording problem comes up, your robot keeps running and the log says it is incomplete.</p>

<h2 id="lerobot">Hugging Face LeRobot</h2>
<pre><code>vernot-lerobot record --vernot.log=run.jsonl --robot.type=so101_follower --teleop.type=so101_leader --dataset.repo_id=me/cups ...
vernot-lerobot verify run.jsonl --peers keys.json --dataset path/to/dataset</code></pre>
<p>Each observation and action is signed as it happens, and every dataset file when the tool ends. For a policy, each decision names it and carries the SHA-256 of its weights. The check compares the dataset with the log row by row: in our tests an edited action, two swapped rows, a removed frame and swapped pictures were each reported.</p>
<p>Video is compressed after capture, so its pixels cannot be compared with what the camera gave. The video file is signed as LeRobot wrote it.</p>

<h2 id="isaac">NVIDIA Isaac Lab</h2>
<pre><code>from vernot_evidence.isaac import EvidenceEnv

env = EvidenceEnv(gym.make("Isaac-Cartpole-Direct", cfg=cfg), rec, model={"name": "cartpole-ppo", "version": "12"})</code></pre>
<p>It wraps any Gymnasium environment and signs each step of the copies you choose. Recording two copies added about 1 ms a step on a CPU. Isaac Sim and Isaac ROS are not tested.</p>

<h2 id="viam">Viam</h2>
<pre><code>from vernot_evidence.viam import ViamRecorder

signer = ViamRecorder(rec, operator="warehouse-3")
signer.attach(base); signer.attach(lidar)</code></pre>
<p>Readings are signed when they arrive. Commands are signed before they are sent, with the last readings named. A module, <code>vernot:evidence:sensor</code>, signs a sensor on the machine for every caller. It is not in Viam's registry. The files Viam's data manager keeps can be compared with the log.</p>

<h2 id="formant">Formant</h2>
<pre><code>from vernot_evidence.formant import attach

attach(client, rec)      # before registering callbacks</code></pre>
<p>It signs what your program posts, and the commands and teleop messages it receives. If the command stream drops, or your callback fails and the SDK stops reading, the log reads incomplete.</p>

<h2 id="dji">DJI</h2>
<pre><code>pip install 'vernot-evidence[dji]'
vernot-dji record --broker 10.0.0.5:1883 --sn DOCK_SERIAL --sn DRONE_SERIAL --out flight
vernot-dji seal DJIFlightRecord_2026-12-22.txt --out landed</code></pre>
<p>DJI's drones are closed, so nothing here runs on one. If you use DJI's Cloud API with your own MQTT broker, this listens there and signs telemetry, state, orders from the cloud side and their answers. It never publishes. It can also sign a flight record file once you have copied it off the controller.</p>
<p>A DJI log never reads complete: DJI's messages carry no counter, so a lost one cannot be seen, and the log says so. Orders given on the pilot's sticks do not pass through the broker.</p>

<h2>What a signed log does not prove</h2>
<ul>
<li>That a sensor worked or was aimed right, or that a decision was sound.</li>
<li>Anything that never reached the adapter, such as calls made by another program.</li>
<li>That the robot is safe. This is a record, not a safety layer.</li>
</ul>

<h2>Read more</h2>
<ul>
<li><a href="/blog/signed-logs-lerobot-isaac-lab-viam-formant-dji.html">How we tested the five adapters</a></li>
<li><a href="/field-systems.html">Robots, drones and field systems</a> · <a href="/robots.html">ROS 2 robots</a> · <a href="/drone-flight-log.html">MAVLink flight log</a></li>
</ul>
<p class="small">These are VERNOT packages. Hugging Face, NVIDIA, Viam, Formant and DJI have not reviewed or endorsed them, and their names belong to them. By John Nowlan, Cipher &amp; Row. VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
};
