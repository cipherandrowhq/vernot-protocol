// Page: the signed flight log for MAVLink drones (kit/vernot-mavlink, draft). Ships with SDK 0.6.0 (SITE.v060).
// Facts follow kit/vernot-mavlink: tests, bench/bench.py and sitl/run_sitl.py (ArduPilot ArduCopter SITL), plus a run on PX4 SIH. Not a real drone.
export const droneFlightLog = {
  path: "drone-flight-log.html", side: true,
  title: "Signed flight log for MAVLink drones, tested on ArduPilot",
  description: "A MAVLink proxy that records every order sent to a drone and all telemetry into a signed, hash-chained log with an ordinary .tlog beside it. Check later that nothing was edited or removed. Tested on the ArduCopter simulator.",
  schema: ["org", "techarticle"], crumbs: [["Signed flight log"]],
  body: `
<h1>A signed flight log for MAVLink drones</h1>
<p class="lede">Put a small proxy between the ground station and an ArduPilot or PX4 drone. It passes every MAVLink byte through unchanged and signs a record of each order sent and everything the drone said back. Afterwards anyone with the public key can check that the record is complete and was not edited.</p>

<div class="scroll"><table>
<thead><tr><th scope="col">Question after an incident</th><th scope="col">Where the answer is</th></tr></thead>
<tbody>
<tr><td>Who told it to take off, change mode or load a new geofence?</td><td>A decision record per order: the order, the MAVLink system that sent it, and the telemetry it was sent against.</td></tr>
<tr><td>What did the drone report just before?</td><td>A sample per telemetry message, hashed at capture. The frames are in the <code>.tlog</code>.</td></tr>
<tr><td>Was anything removed or changed?</td><td>The chain and the signed checkpoints show it. <code>vernot-mavlink verify</code> exits 0 only for a complete, unedited flight.</td></tr>
</tbody></table></div>

<h2>Use it</h2>
<pre><code>pip install vernot-mavlink
vernot-mavlink record --ground udpin:127.0.0.1:14551 --vehicle tcp:127.0.0.1:5760 \\
    --vehicle-id drone-1 --out flight --run "$CHALLENGE"
vernot-mavlink verify flight --peers keys.json --run "$CHALLENGE"
vernot-mavlink show flight --peers keys.json</code></pre>
<p>Point the ground station at the proxy instead of the drone. QGroundControl or Mission Planner can open <code>flight.tlog</code> as any other telemetry log. Optional stamps from VERNOT Cloud are blind and about 2.5 KB; the flight data stays with you.</p>

<h2>If the recorder fails</h2>
<p>You choose, command by command. Telemetry and the link stay up. High-risk commands such as arming, take-off, mission and parameter writes and payload release are held back until they can be recorded, so an order that could not be logged never reaches the vehicle. Disarm, land and return-to-launch are never held by default. The list is yours to change with <code>--hold</code>.</p>

<h2>Tested, and not tested</h2>
<ul>
<li><strong>Tested:</strong> a simulated ArduPilot ArduCopter flown through the proxy (arm, take off, fly north, land). The flight verified complete, and seven kinds of tampering were each caught. 13 of 13 checks passed on each of the last two runs, and 44 unit tests pass.</li>
<li><strong>Cost:</strong> 2 to 3% of one cloud core at about 1,050 frames a second, and about half a millisecond added to an order's round trip on loopback.</li>
<li><strong>Not tested:</strong> a real drone or radio, and live VERNOT Cloud. ArduCopter and PX4 were both run in simulation. Version 0.1.0: treat it as new.</li>
</ul>
<p>Read <a href="/blog/signed-flight-log-mavlink-drones-ardupilot-px4.html">how it works, the numbers and the limits</a>. It shows what crossed the link, not which person typed it, and it is a tamper-evident record, not a certified flight recorder.</p>
<p class="small">By John Nowlan, Cipher &amp; Row. VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>
`,
};
