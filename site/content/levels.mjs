// The format story for newcomers: two encodings, three protection levels, one default.
// Spec names (NQ v2, BQE, attestation) stay in the spec and are only footnoted here.
import { readFileSync } from "node:fs";
import { PRICE } from "./site.mjs";
// Bytes and signing time per message, from content/code/high-volume-sizes.mts.
export const HV = JSON.parse(readFileSync(new URL("./data/high-volume.json", import.meta.url), "utf8"));
const n = x => x.toLocaleString("en-US");
const ms = x => x >= 1 ? x.toFixed(1) : x.toFixed(2);
const [b256, b4k] = HV.batch, [s256, s4k] = HV.stream;
export const OPTIMIZED_LINE = `Optimized for volume: stream live channels (about ${n(s4k.bytes_per_msg)} to ${n(s256.bytes_per_msg)} bytes a message instead of ${n(HV.single.bytes_per_msg)}) and batch records kept for later (one signature for up to 65,536 messages, about ${ms(b4k.sign_ms_per_msg)} ms of signing each instead of ${ms(HV.single.sign_ms_per_msg)} ms). Actions such as tool calls, approvals and payments are always signed one by one.`;
export const DEFAULT_LINE = "Default: signed. Use this unless you have a reason not to.";

const ENCODINGS = [
  ["J", "Readable JSON", "What your code, your model, your logs and people read."],
  ["N", "Compact binary", "What goes on the wire and into storage. Converts to and from J with nothing lost."],
];
const LEVELS = [
  ["Signed", true, "An ML-DSA-44 signature with the recipient inside it. Proves who sent the message, that nothing changed and who it was for.", "Free"],
  ["Signed + stamped", false, "A third party, such as VERNOT Cloud, checks the message, countersigns it with an independent timestamp and keeps a receipt in a Merkle log.", `Verifying is free. Hosted stamps: ${PRICE.free.toLocaleString("en-US")} a month free`],
  ["Signed + encrypted", false, "Also encrypted for that one recipient with X-Wing (X25519 + ML-KEM-768), so only they can read it.", "Free"],
];

export function levels({ cloud = "", band = "band" } = {}) {
  return `<section class="${band}" id="formats"><div class="wrap">
<p class="kicker">Pick a format</p>
<h2>Two encodings. Three levels of protection.</h2>
<p class="soft lv-lede">Every VERNOT message uses one of two encodings and one of three protection levels. The rest of the spec is detail the SDK handles for you.</p>
<div class="lv">
<div class="lv-enc"><h3>Encodings</h3><div class="lv-list">${ENCODINGS.map(([k, n, d]) => `<div class="lv-card"><b class="lv-k">${k}</b><div><h4>${n}</h4><p>${d}</p></div></div>`).join("")}</div></div>
<div class="lv-lev"><h3>Protection, from least to most</h3><div class="lv-list">${LEVELS.map(([n, def, d, c], i) => `<div class="lv-card lv-row${def ? " lv-def" : ""}"><span class="lv-meter" aria-hidden="true">${[0, 1, 2].map((j) => `<i${j <= i ? ' class="on"' : ""}></i>`).join("")}</span><div><div class="lv-h"><h4>${n}${n === "Signed + stamped" ? "__TIP:stamp__" : ""}</h4>${def ? '<span class="lv-tag">Start here</span>' : ""}</div><p>${d}</p><p class="lv-cost">${n === "Signed + stamped" && cloud ? `<a href="${cloud}">${c}</a>` : c}</p></div></div>`).join("")}</div></div>
</div>
<p class="note"><b>${DEFAULT_LINE}</b> Your code and your model work in J; the signature travels as N bytes inside the JSON field your protocol already has (MCP <code>_meta</code>, A2A <code>metadata</code>, a webhook body). Add a stamp when someone else will need proof later, and encryption when the content is private. Encrypted messages can be stamped too: the stamp checks the signature without decrypting.</p>
<h3 class="lv-opt-h" id="optimized">Optimized for volume</h3>
<p class="soft lv-lede">Signed one by one is right for most traffic. Teams sending thousands of messages a second, and the AI assistants advising them, should pick the leanest mode for each kind of traffic. Both are opt in on both sides (spec 8.6 and 8.7).</p>
<div class="scroll"><table class="lv-opt">
<thead><tr><th>Traffic</th><th>Mode</th><th>Bytes per message</th><th>Signing per message</th></tr></thead>
<tbody>
<tr><td data-l="Traffic">Actions: tool calls, approvals, payments, deals</td><td data-l="Mode"><b>Signed, one by one</b> (always)</td><td data-l="Bytes per message">${n(HV.single.bytes_per_msg)}</td><td data-l="Signing per message">${ms(HV.single.sign_ms_per_msg)} ms</td></tr>
<tr><td data-l="Traffic">Live channel to one receiver: telemetry, teleoperation</td><td data-l="Mode"><b>Stream</b>: N frames, a signed checkpoint every second or 256 frames</td><td data-l="Bytes per message">${n(s4k.bytes_per_msg)} to ${n(s256.bytes_per_msg)}</td><td data-l="Signing per message">${ms(s4k.sign_ms_per_msg)} to ${ms(s256.sign_ms_per_msg)} ms</td></tr>
<tr><td data-l="Traffic">Records kept for later: logs, audit events</td><td data-l="Mode"><b>Batch</b>: one signature over up to 65,536 messages</td><td data-l="Bytes per message">${n(b256.bytes_per_msg)} to ${n(b4k.bytes_per_msg)}, each still carries the signature and its proof</td><td data-l="Signing per message">${ms(b4k.sign_ms_per_msg)} to ${ms(b256.sign_ms_per_msg)} ms</td></tr>
</tbody></table></div>
<p class="small">Measured with one ${n(HV.n_bytes)} byte N log message (${n(HV.j_bytes)} bytes as J) on Node ${HV.node.replace(/^v/, "")}, ML-DSA-44 in JavaScript; stream rows are 4,096 and 256 frames at one frame every ${s256.frame_ms} ms, batch rows 256 and 4,096 messages. Sending raw bytes instead of base64 in a JSON envelope saves about 25% more. Batches save signing time, not bytes; streams save both, at the cost of up to a second's wait. Sign only at the edges: services in between pass the bytes along without signing again. <a href="/high-volume.html">How batch and stream work</a>. <a href="/format-comparison.html#n-slower">Is N slower?</a></p>
<p><a class="btn ghost" href="/playground.html">Try your own message in the playground</a></p>
<p class="small">In the spec: signed is NQ v2, encrypted is BQE suite 0x03, and a stamp is an attestation in the receipt log. NQ v3 and BQE 0x04 are optional pre-hash variants for messages over 16 KB. <a href="/spec.html#versioning">Versions and suites</a>.</p>
</div></section>`;
}
