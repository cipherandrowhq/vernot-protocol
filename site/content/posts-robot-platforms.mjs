// Post for robot-platforms.mjs. Facts follow kit/vernot-evidence/tests/platforms, run 22 Dec 2026. Built with SITE.robotPlatforms.
import { SITE } from "./site.mjs";

export const ROBOT_PLATFORM_POSTS = SITE.robotPlatforms ? [
{
  slug: "signed-logs-lerobot-isaac-lab-viam-formant-dji",
  title: "Signed robot logs for LeRobot, Isaac Lab, Viam, Formant and DJI",
  seoTitle: "Tamper-evident robot logs for LeRobot, Isaac Lab, Viam, Formant and DJI: how we tested them | VERNOT",
  description: "Five adapters that put robot observations, actions and commands into a signed log you can check offline. What we ran each one against, what we broke on purpose and what the log can't tell you.",
  summary: "Five adapters for robot platforms, what we ran each against, what we broke on purpose, and what a signed log can't tell you.",
  date: "2026-12-27",
  tldr: `<p><code>vernot-evidence</code> now works with Hugging Face LeRobot, NVIDIA Isaac Lab, Viam, Formant and DJI's Cloud API. Each adapter puts what the robot saw and was told into one hash-chained log signed with ML-DSA-44. We ran four of them on the platforms' own software in simulation or with a stand-in, and DJI on its documented messages. None has run on a physical robot or drone yet.</p>`,
  faq: [
    ["Does recording slow the robot down?", "In our Isaac Lab run, recording two copies added about 1 ms to each step on a CPU. Measure on your own computer. If recording fails, the robot keeps running and the log says something is missing."],
    ["Can I check a LeRobot dataset against the log?", "Yes. The check goes row by row and names the episode and frame of an edited value or a swapped row. Video is compressed after capture, so the file is checked as LeRobot wrote it, not the camera's pixels."],
    ["Does it work with Isaac Sim?", "Not tested. We ran Isaac Lab with the Newton engine on a CPU. Isaac Sim needs an NVIDIA RTX graphics card."],
    ["Does it run on a DJI drone?", "No. DJI's drones are closed. The adapter listens on the MQTT broker used by DJI's Cloud API, and can sign a flight record file after you copy it off the controller."],
    ["Are these official integrations?", "No. They are VERNOT packages. Hugging Face, NVIDIA, Viam, Formant and DJI have not reviewed or endorsed them."],
  ],
  body: `
<h2>Why a robot needs a log someone else can check</h2>
<p>When a robot drops a part or drives where it should not, the log usually sits with the company that runs the robot. Anyone else has to take its word that the file was not tidied up. A signed log removes that step. Change a reading, take out a command or cut the end off, and the check shows it.</p>
<p>We already had this for ROS 2, MCAP files and MAVLink drones. Many teams start from a platform instead, so we wrote adapters for five.</p>

<h2>What we ran</h2>
<div class="scroll"><table>
<thead><tr><th scope="col">Platform</th><th scope="col">Real software</th><th scope="col">Not real</th></tr></thead>
<tbody>
<tr><td>LeRobot 0.7.1</td><td><code>lerobot-record</code>, <code>lerobot-rollout</code>, a published ACT policy</td><td>The robots, which were simulated</td></tr>
<tr><td>Isaac Lab 3.0.0</td><td>Isaac Lab and the Newton physics engine</td><td>The robot. Isaac Sim was not used</td></tr>
<tr><td>Viam</td><td><code>viam-server</code>, the Python SDK, the data manager</td><td>The parts, which were Viam's fake ones</td></tr>
<tr><td>Formant</td><td>The Agent SDK</td><td>The agent, a stand-in we wrote</td></tr>
<tr><td>DJI Cloud API</td><td>A Mosquitto MQTT broker</td><td>The drone. We sent the 552 samples from DJI's documents</td></tr>
</tbody></table></div>

<h2>What we broke on purpose</h2>
<p>A log that says "complete" when something was lost is worse than no log. So most of the work went into losing things.</p>
<ul>
<li><strong>We killed the recorder.</strong> The log reads "unfinished" and says how much of it is signed.</li>
<li><strong>We dropped Formant's command stream.</strong> The log says commands may be missing.</li>
<li><strong>We made a robot's callback crash.</strong> Formant's SDK then stops reading commands without an error. An early version of our adapter called that log complete. It now says the reader stopped.</li>
<li><strong>We ran a broker that hides messages.</strong> MQTT brokers can refuse a listener without telling it. That is one reason a DJI log never reads complete.</li>
<li><strong>We edited LeRobot datasets.</strong> One changed action, two swapped rows, a removed frame, swapped pictures and one flipped bit in a video were each reported.</li>
</ul>

<h2>Try it with LeRobot</h2>
<p>Put <code>vernot-lerobot</code> in front of the command you already use:</p>
<pre><code>pip install vernot-evidence
vernot-lerobot record --vernot.log=run.jsonl --robot.type=so101_follower --teleop.type=so101_leader --dataset.repo_id=me/cups ...
vernot-lerobot verify run.jsonl --peers keys.json --dataset path/to/dataset</code></pre>
<p>The record command runs LeRobot as usual and writes the log beside it. The verify command says whether the log and the dataset still agree. The <a href="/robot-platforms.html">robot platforms page</a> has the lines for the other four.</p>

<h2>Limits</h2>
<ul>
<li>Nothing here has run on a physical robot or drone.</li>
<li>Only what passes through the adapter is recorded. Another program talking to the same robot is not seen.</li>
<li>DJI's messages have no counter, so a lost one cannot be detected.</li>
<li>The log shows what was recorded and that it has not changed. It does not show that a sensor was right or that a decision was good.</li>
</ul>
<p>Related: <a href="/field-systems.html">Robots, drones and field systems</a> and <a href="/blog/signed-sensor-and-decision-evidence-robots-self-driving.html">signed sensor and decision evidence</a>.</p>`,
},
] : [];
