// Two posts for the Robots, drones and field systems page (field-systems.mjs). Both ship with SDK 0.6.0 (SITE.v060).
// Facts follow robots.mjs (the lab and the ROS 2 demo, in simulation), kit/vernot-evidence (PR 769 and its red team PR 784, bench figures
// from a simulated vehicle on one cloud core) and the defense card in industries.mjs. And kit/vernot-evidence-sitl (ArduCopter SITL, 21 Dec 2026). Nothing here was run on real hardware.
// No claim of military use, customers, certification or an outside audit. The code in the tamper evident command logs post was run as written on kit/vernot-py.
import { SITE } from "./site.mjs";
import { existsSync } from "node:fs";

const d = SITE.postDate;
// The sensor evidence post comes from the evidence kit PR; link it only when it is in the build.
const hasEvidence = existsSync(new URL("./posts-evidence.mjs", import.meta.url));
const hasFlightLog = existsSync(new URL("./drone-flight-log.mjs", import.meta.url));
const evidenceLink = hasEvidence
  ? `<a href="/blog/signed-sensor-and-decision-evidence-robots-self-driving.html">signed sensor and decision evidence</a>`
  : "signed sensor and decision evidence";

export const FIELD_POSTS = SITE.v060 ? [
{
  slug: "tamper-evident-command-logs-drones-robots",
  title: "Tamper evident command logs for drones and robots",
  seoTitle: "Tamper evident command logs for drones and robots (signed, ML-DSA-44) | VERNOT",
  description: "Sign each command to a drone or robot with ML-DSA-44 so it is refused if edited, replayed, forged or sent to the wrong vehicle, and the log shows who ordered what. Tested code and limits.",
  summary: "How to sign every command to a drone or robot, check it on the vehicle, and keep a log that shows later who ordered what.",
  date: d,
  tldr: `<p>A drone or a robot should act only on an order that came from someone allowed to give it, once, for this vehicle, recently. VERNOT does this by having the operator sign each command and the vehicle verify it before acting. A changed command, a replayed one, a forged one and one meant for another vehicle are each refused with a named reason. The same signed commands, saved in order, are a log that cannot be quietly edited: a changed, removed or reordered entry shows. In our run, and in a simulated quadcopter, the command ran once and the same command again was refused as <code>replay</code>. This proves who ordered what and that nothing changed. It does not make a vehicle safe, and it does not belong in a control loop.</p>`,
  faq: [
    ["What does a signed command log prove?", "That each command is exactly what the key holder signed, that it was addressed to one vehicle, and, when entries are chained, that none was edited, removed or reordered. A receipt from VERNOT Cloud adds a time from a party other than the operator."],
    ["What does it not prove?", "That the command was a good idea, that the vehicle did what it was told, or that the operator's key was in the right hands. It also proves nothing about commands that were never recorded."],
    ["Can it sit in a flight or motor control loop?", "No. A signed message is about 3.5 KB and signing takes a few milliseconds. Use it for commands, mode changes, mission uploads and handoffs, and keep tight control loops on the vehicle."],
    ["Does the vehicle need a network?", "Signing and verifying are local and need no connection. A hosted receipt needs one, so a vehicle that is offline can queue stamping for later. A stamp made later proves the record existed by then, not when it was written."],
    ["Does it work with ROS 2?", "Yes for commands on ROS 2 topics: there is a lab on the Robots page and a recorded demo in simulation. The ROS 2 package is not on a robot. " + (hasFlightLog ? "MAVLink drones have their own kit, the signed flight log. Other buses and radio links would need an adapter that does not exist yet." : "Other buses and radio links would need an adapter that does not exist yet.")],
    ["Is this safe to use on a real aircraft?", "VERNOT does not make anything safe, and we have tested it in simulation only, not on a real aircraft. Keep your safety controller, geofence and stop logic. Treat VERNOT as a record of who ordered what, not as a safety layer."],
  ],
  body: `
<h2>The problem</h2>
<p>When a drone or a robot does something it should not have, the questions that come up are who told it to, and whether that order was the one the operator sent. A plain command log answers by trusting whoever keeps it. The party with the most reason to tidy that log is also the one that holds it. A command that arrives over a shared link has the same weakness at the other end: a vehicle that runs any well-formed message will run a forged or replayed one.</p>

<h2>Sign the order, check it on the vehicle</h2>
<p>The operator signs each command with their ML-DSA-44 key, addressed to one vehicle. The vehicle holds the operator's public key and checks the signature, the sender, the recipient and the age before it acts. This is the whole pattern, run as written on the Python SDK:</p>
<pre><code>from vernot import Vernot, create_identity, new_message, public_record

op, drone = create_identity(), create_identity()   # each key is made on its own machine
peers = [public_record(op, "ground-control", "ops"), public_record(drone, "drone-7", "ops")]
sender, receiver = Vernot(op, peers), Vernot(drone, peers)

order = sender.sign(new_message("task_request", "Fly waypoint 4, hold 30 s, return to base"), drone.key_id)
result = receiver.verify(order, from_=op.key_id)    # result.actionable is True: act
again = receiver.verify(order, from_=op.key_id)     # actionable False, reject_reason "replay"</code></pre>
<p>Act only when <code>actionable</code> is true. The vehicle remembers the orders it has seen, so a copy captured from the link is refused.</p>

<h2>What each attack runs into</h2>
<p>The <a href="/robots.html">Robots page</a> has a live lab where you try them against four simulated robots. The results are the same ones a vehicle gives:</p>
<div class="scroll"><table><thead><tr><th scope="col">Attack</th><th scope="col">The vehicle says</th><th scope="col">Why</th></tr></thead><tbody>
<tr><td>Change a waypoint</td><td><code>bad_signature</code></td><td>One changed byte breaks the signature.</td></tr>
<tr><td>Replay an order</td><td><code>replay</code></td><td>The vehicle remembers what it ran.</td></tr>
<tr><td>Forge the operator's signature</td><td><code>bad_signature</code></td><td>Only the operator's secret key makes a signature its public key accepts.</td></tr>
<tr><td>Use a key the vehicle does not know</td><td><code>key_unknown</code></td><td>The key is not in its registry.</td></tr>
<tr><td>Use another fleet's key</td><td><code>sender_not_allowed</code></td><td>The vehicle has an allow list.</td></tr>
<tr><td>Use a stolen key after it is revoked</td><td><code>key_revoked</code></td><td>Key status is checked on every message, when the vehicle can reach the registry.</td></tr>
<tr><td>Play yesterday's order</td><td><code>stale</code></td><td>The signed time is outside the window (5 minutes by default).</td></tr>
<tr><td>Send it to a different vehicle</td><td><code>not_for_this_robot</code></td><td>The recipient is inside the signature.</td></tr>
<tr><td>Strip the signature</td><td><code>unsigned</code></td><td>The vehicle refuses anything unsigned.</td></tr>
</tbody></table></div>
<p>A stolen key is only refused after it is revoked, and only if the vehicle can learn of the revocation. Keep operator keys in hardware where you can.</p>

<h2>The log is the commands</h2>
<p>Each signed command is a record that stands alone, so the saved commands are already a log that shows who ordered what. To make the log itself tamper evident, chain the records: each entry carries the hash of the one before, so a changed, removed or reordered entry changes every later hash. VERNOT's signed handoff trails do this, and the optional <a href="/receipts.html">receipt log</a> adds a time from a party other than the operator. For what a vehicle saw and why it acted, see ${evidenceLink}.</p>

<h2>Tested in a simulator</h2>
<p>We ran this against a simulated quadcopter (ArduPilot ArduCopter SITL). Three signed orders (take off to 15 m, go 40 m north, land) were verified on the "vehicle" and flown. An edited, a replayed, a wrong-drone, an unknown-signer and a stale order were each refused with a named reason (<code>bad_signature</code>, <code>replay</code>, <code>recipient_mismatch</code>, <code>sender_mismatch</code>, <code>stale</code>), and the drone did not move. The telemetry went into an MCAP file and a signed evidence log of 5,834 records that verified complete; a changed byte, a removed record and a cut log were each caught. 20 of 20 checks passed on two runs. The test harness is not published yet. The <a href="/field-systems.html">Robots, drones and field systems</a> page has the results.</p>

<h2>Limits</h2>
<ul>
<li>It proves who signed which command and that it is unchanged. It does not prove the command was wise or that the vehicle obeyed.</li>
<li>It is not a control loop. A signed message is about 3.5 KB. Keep stabilization and motor control on the vehicle.</li>
<li>It does not replace link security or a safety controller. DDS Security (SROS2) protects the link; VERNOT proves who wrote each command, and the proof still holds after it is logged.</li>
<li>Ordering and replay checks need the vehicle to keep the ids it has seen, in storage that survives a reboot.</li>
<li>Tested in simulation, not on real hardware (see below).</li>
<li>${hasFlightLog ? `MAVLink drones have a separate kit, the <a href="/drone-flight-log.html">signed flight log</a>. Other radio protocols that carry their own framing need an adapter, and none is built.` : "Radio protocols that carry their own framing, such as MAVLink, need an adapter. None is built."}</li>
</ul>
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet. Written by John Nowlan.</p>`,
},
{
  slug: "post-quantum-signing-defense-supply-chains-contractors",
  title: "Post-quantum signing for defense supply chains and contractors",
  seoTitle: "Post-quantum signatures for defense contractors and supply chains (ML-DSA) | VERNOT",
  description: "A prime, a subcontractor and a supplier pass work through agents and systems. VERNOT signs each handoff with ML-DSA so the record holds up for years. What it covers and what it does not.",
  summary: "Where signed, post-quantum records help a contractor's supply chain, and the many things they do not do.",
  date: d,
  tldr: `<p>A defense program passes work from a prime to subcontractors to suppliers, and more of the handoffs are now made by software and AI agents. Each handoff is a record someone may need to rely on years later: a quote, a change order, a certificate of conformance, a delivery. VERNOT signs each one with ML-DSA-44 (NIST FIPS 204), so the receiver knows which key signed it and that it is unchanged, and the signature is built to stay valid as quantum computers improve. It signs agent messages and records. It does not sign firmware, secure a network, handle classified data, or make a company compliant with any contract rule. It is not CNSA 2.0 compliant, and it has had no outside audit.</p>`,
  faq: [
    ["Is VERNOT approved for defense or classified use?", "No. VERNOT is not for classified or national security systems today. CNSA 2.0 calls for ML-DSA-87 and ML-KEM-1024, and VERNOT signs with ML-DSA-44 by default, or ML-DSA-65 or ML-DSA-87 if you choose. It encrypts with ML-KEM-768. It has no FIPS 140-3 validation and no outside audit."],
    ["Does it make a contractor compliant with CMMC, ITAR or any other rule?", "No. It does not address any contract, export or cybersecurity compliance regime. It signs the messages and records you choose, and shows later which key signed them and that they are unchanged."],
    ["What does it sign?", "Agent messages and records: a quote, an approval, a handoff, a certificate of conformance, a delivery note. It does not sign software, firmware or hardware, which the NSA advisory also asks you to move to post-quantum signatures."],
    ["Why post-quantum signatures for records?", "A record may have to be relied on for years. A signature made with a classical key could be forged once a large quantum computer exists, so the signature on an old record would stop meaning anything. ML-DSA is built to resist that."],
    ["Do the other companies need VERNOT?", "No. A subcontractor or an auditor can check a signed message or receipt in the browser checker, or offline with the free SDK, with no account."],
    ["Does a VERNOT receipt prove the content was true?", "No. It proves which key signed the message, that it is unchanged, and, for a stamp, when VERNOT Cloud first saw it. A false statement signed is still false."],
  ],
  body: `
<h2>The chain of handoffs</h2>
<p>A contract moves down a chain: a prime hands work to a subcontractor, who orders from a supplier, who ships and certifies. Every link produces records that someone may have to rely on later: a quote, a change order, an inspection result, a delivery. Many of those are now produced or relayed by software, and some by AI agents. When one is disputed, or an audit asks for the history, the useful question is the same: which party said this, and has it changed since?</p>

<h2>What VERNOT signs, and with what</h2>
<p>VERNOT signs a message or a record with the sender's ML-DSA key. The default is ML-DSA-44, the NIST FIPS 204 signature standard. ML-DSA-65 and ML-DSA-87 keys are also supported. The receiver checks the signature against a public key it trusts and learns four things: which key signed it, that it is unchanged, that it was addressed to this receiver, and, with the replay check, that it was not seen before. The codebook already has fields for contract number, CLIN, NAICS and period of performance, so a response to a solicitation line item stays small and strict. Signed handoffs chain together, so a changed, removed or reordered step is caught.</p>
<div class="scroll"><table><thead><tr><th scope="col">Record</th><th scope="col">What the receiver can rely on</th></tr></thead><tbody>
<tr><td>A proposal line or quote</td><td>The price and terms are the ones the contractor's key signed.</td></tr>
<tr><td>A change order or approval</td><td>Which key approved it, and that the amount and scope were not edited.</td></tr>
<tr><td>A certificate of conformance record</td><td>The record is the one the supplier's key signed. It is not proof the parts conform.</td></tr>
<tr><td>A handoff between systems or agents</td><td>The order of the steps, so a skipped approval shows.</td></tr>
</tbody></table></div>

<h2>Why the signature algorithm matters for old records</h2>
<p>The NSA's 2 December 2026 advisory pushes the move to post-quantum cryptography now (our <a href="/blog/nsa-post-quantum-advisory-ai-agents.html">summary</a>). A record can outlive the system that made it, and a signature made with a classical key such as Ed25519 or ECDSA could be forged by a future quantum computer, which would empty the signature on an old record of meaning. A post-quantum signature on the record when it is made removes that problem for the record. It does not make the rest of the system quantum safe.</p>

<h2>Receipts, and who can check them</h2>
<p>With VERNOT Cloud, a stamp adds a receipt in a tamper evident log with a time from a party other than the sender. A blind stamp sends only a key id, a digest and a signature, never the message. A subcontractor, a prime's auditor or a program office does not need an account or any VERNOT software to check a receipt: the browser <a href="/verify.html">checker</a> and the free SDK work offline.</p>

<h2>What it does not do</h2>
<ul>
<li>It is not approved or validated for classified or national security systems. CNSA 2.0 needs ML-DSA-87, ML-KEM-1024 and a validated module. VERNOT can sign with ML-DSA-87, but it encrypts with ML-KEM-768 and its module is not validated.</li>
<li>It has known answer tests from NIST's ACVP demo server. That is not a NIST validation, and there is no FIPS 140-3 module.</li>
<li>It does not sign firmware, software or hardware, secure a network, or encrypt data at rest.</li>
<li>It does not address CMMC, ITAR, export control or any other compliance regime, and using it does not make an organization compliant.</li>
<li>A signature proves who signed and that it is unchanged. It does not prove the content is true, or that every step was recorded.</li>
<li>Not yet at 1.0, and internal review only: no outside audit yet.</li>
</ul>
<p>Related: <a href="/industries.html#defense">Defense and government</a> in the industry examples, <a href="/handoff-chains.html">signed handoff chains</a>, and <a href="/field-systems.html">Robots, drones and field systems</a>.</p>
<p class="small">Written by John Nowlan, Cipher & Row.</p>`,
},
] : [];
