// Format comparison page: VERNOT-N against JSON, TOON, Protobuf, CBOR and MessagePack.
// Bars are rendered at build time from content/data/format-bench.json (made by content/code/format-bench.ts).
import { readFileSync } from "node:fs";
import { SITE } from "./site.mjs";

const R = JSON.parse(readFileSync(new URL("./data/format-bench.json", import.meta.url), "utf8"));
const N = "VERNOT-N";
const SHORT = { "JSON (pretty)": "JSON pretty", "JSON (minified)": "JSON minified", "TOON": "TOON", "VERNOT-J": "VERNOT-J", "MessagePack": "MessagePack", "CBOR (deterministic)": "CBOR", "Protobuf": "Protobuf", "VERNOT-N": "VERNOT-N" };
const LOSSLESS = R.formats;
const SIGNED = ["JSON (minified)", "TOON", "CBOR (deterministic)", "MessagePack", "Protobuf", N];
const OH = R.signed_overhead_bytes;
const n = x => x.toLocaleString("en-US");
const pct = x => Math.max(0.6, x * 100).toFixed(1) + "%";
const M = R.messages;
const nSignedBody = m => m.nq2_wire - OH;
const signedTotal = (m, f) => f === N ? m.nq2_wire : m.sizes[f] + OH;

const winsUnsigned = M.filter(m => LOSSLESS.every(f => m.sizes[N] <= m.sizes[f])).length;
const winsSigned = M.filter(m => SIGNED.every(f => signedTotal(m, N) <= signedTotal(m, f))).length;
const spread = Math.max(...M.map(m => {
  const t = SIGNED.map(f => signedTotal(m, f));
  return (Math.max(...t) - Math.min(...t)) / Math.min(...t);
}));
const shareLo = Math.round(Math.min(...M.map(m => OH / m.nq2_wire)) * 100);
const shareHi = Math.round(Math.max(...M.map(m => OH / m.nq2_wire)) * 100);
const med = M.find(m => m.key === "medium");

const sizeCard = m => {
  const max = m.sizes["JSON (pretty)"];
  const best = Math.min(...LOSSLESS.map(f => m.sizes[f]));
  const rows = LOSSLESS.map(f => {
    const v = m.sizes[f];
    return `<div class="fb-row${f === N ? " n" : ""}${v === best ? " win" : ""}"><span>${SHORT[f]}</span><span class="fb-t"><span style="width:${pct(v / max)}"></span></span><span class="fb-v">${n(v)}</span></div>`;
  }).join("");
  return `<figure class="fb-card"><figcaption>${m.label}</figcaption>${rows}</figure>`;
};

const signedCard = m => {
  const max = Math.max(...SIGNED.map(f => signedTotal(m, f)));
  const rows = SIGNED.map(f => {
    const body = f === N ? nSignedBody(m) : m.sizes[f];
    return `<div class="fb-row${f === N ? " n" : ""}"><span>${SHORT[f]}</span><span class="fb-t fb-stk"><span style="width:${pct(body / max)}"></span><span class="sg" style="width:${pct(OH / max)}"></span></span><span class="fb-v">${n(signedTotal(m, f))}</span></div>`;
  }).join("");
  return `<figure class="fb-card"><figcaption>${m.label} <small>signing is ${Math.round(OH / m.nq2_wire * 100)}%</small></figcaption>${rows}</figure>`;
};


const S = JSON.parse(readFileSync(new URL("./data/format-side.json", import.meta.url), "utf8"));
const esc = t => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const SIDE_FACTS = {
  "JSON (pretty)": ["text", "no", "no", "no"],
  "JSON (minified)": ["text", "no", "no", "no"],
  "TOON": ["text", "no", "no", "no"],
  "VERNOT-J": ["text", "no", "no", "checksum"],
  "MessagePack": ["binary", "no", "no", "no"],
  "CBOR (deterministic)": ["binary", "yes", "no", "no"],
  "Protobuf": ["binary", "no", "yes", "no"],
  "VERNOT-N": ["binary", "yes", "built in", "checksum"],
  "VERNOT-NQ (signed)": ["binary", "yes", "built in", "ML-DSA-44"],
};
const fromHex = r => Buffer.from(r.full, "hex").toString("utf8");
const TEXT = { "JSON (pretty)": JSON.stringify(S.message, null, 2), "JSON (minified)": JSON.stringify(S.message), "TOON": fromHex(S.formats.find(f => f.name === "TOON")) };
const sideCard = r => {
  const max = Math.max(...S.formats.filter(f => !f.name.startsWith("VERNOT-NQ")).map(f => f.bytes)), nq = r.name.startsWith("VERNOT-NQ");
  const [kind, one, schema, sig] = SIDE_FACTS[r.name];
  const pairs = r.hex.match(/../g).join(" ");
  const more = r.bytes - r.hex.length / 2;
  const view = kind === "text"
    ? `<pre class="sx-txt"><code>${esc(TEXT[r.name] ?? (r.name === "VERNOT-J" ? JSON.stringify({ ...S.message, signature: "09fbbbe1…85f2" }) : ""))}</code></pre>`
    : `<pre class="sx-hex"><code>${pairs}${more > 0 ? `<span> + ${n(more)} more bytes${nq ? ", mostly the 2,420 byte signature" : ""}</span>` : ""}</code></pre>`;
  return `<figure class="sx${r.name.startsWith("VERNOT") ? " v" : ""}"><figcaption><b>${r.name.replace(" (deterministic)", "")}</b><span>${n(r.bytes)} bytes</span></figcaption>
${nq ? `<span class="sx-bar sx-sig"><span style="width:${pct((r.bytes - OH) / r.bytes)}"></span><span class="sg" style="width:${pct(OH / r.bytes)}"></span></span><span class="sx-note">Bar is its own scale: ${n(r.bytes - OH)} byte body, ${n(OH)} bytes of signing</span>` : `<span class="sx-bar"><span style="width:${pct(r.bytes / max)}"></span></span>`}${view}
<dl><div><dt>Form</dt><dd>${kind}</dd></div><div><dt>One encoding</dt><dd>${one}</dd></div><div><dt>Schema</dt><dd>${schema}</dd></div><div><dt>Signed</dt><dd>${sig}</dd></div></dl></figure>`;
};


// One chart for the top of the page: the typical message, every format, signed size split into body and signing.
const SIMPLE = ["JSON (minified)", "TOON", "MessagePack", "CBOR (deterministic)", "Protobuf", N];
const simpleChart = m => {
  const max = Math.max(...SIMPLE.map(f => signedTotal(m, f)));
  const rows = SIMPLE.map(f => {
    const body = f === N ? nSignedBody(m) : m.sizes[f];
    return `<div class="sc-row${f === N ? " n" : ""}"><span class="sc-name">${SHORT[f]}</span><span class="sc-bar"><span class="b" style="width:${pct(body / max)}"></span><span class="s" style="width:${pct(OH / max)}"></span></span><span class="sc-v"><b>${n(signedTotal(m, f))}</b><small>${n(m.sizes[f])} unsigned</small></span></div>`;
  }).join("");
  return `<figure class="sc"><figcaption>Size of one typical agent message, a 520 character answer, once signed. Bytes.</figcaption>${rows}<p class="sc-key"><span><i class="b"></i>the message</span><span><i class="s"></i>signature, key id and recipient (${n(OH)} bytes, the same in every format)</span></p></figure>`;
};

// Speed: median microseconds per message on the medium message, encode and decode, on one shared bar scale.
const SPEED = ["JSON (minified)", "TOON", "MessagePack", "CBOR (deterministic)", "Protobuf", N];
const speedChart = m => {
  const max = Math.max(...SPEED.map(f => m.encode_us[f] + m.decode_us[f]));
  const rows = SPEED.map(f => `<div class="sc-row${f === N ? " n" : ""}"><span class="sc-name">${SHORT[f]}</span><span class="sc-bar"><span class="b" style="width:${pct(m.encode_us[f] / max)}"></span><span class="d" style="width:${pct(m.decode_us[f] / max)}"></span></span><span class="sc-v"><b>${sp(m.encode_us[f] + m.decode_us[f])} µs</b><small>${sp(m.encode_us[f])} + ${sp(m.decode_us[f])}</small></span></div>`).join("");
  return `<figure class="sc"><figcaption>Time to encode and decode the same 520 character answer. Microseconds, lower is faster.</figcaption>${rows}<p class="sc-key"><span><i class="b"></i>encode</span><span><i class="d"></i>decode</span></p></figure>`;
};
const TOK = ["JSON (minified)", "TOON", "JSON (pretty)", "VERNOT-J"];
const tokenRow = m => `<tr><td>${m.label}</td>${TOK.map(f => `<td>${n(m.tokens_o200k[f])}</td>`).join("")}</tr>`;
const sp = v => v === undefined ? "n/a" : v < 10 ? v.toFixed(1) : String(Math.round(v));


// Is N always slower? Data from content/code/n-speed.mts and content/code/thread-bytes.mts.
const NS = JSON.parse(readFileSync(new URL("./data/n-speed.json", import.meta.url), "utf8"));
const TB = JSON.parse(readFileSync(new URL("./data/thread-bytes.json", import.meta.url), "utf8"));
const nsRow = k => NS.rows.find(r => r.key === k);
const extraUs = r => r.unsigned_us.n_encode + r.unsigned_us.n_decode - r.unsigned_us.json_encode - r.unsigned_us.json_decode;
const breakEvenMbps = r => ((r.j_bytes - r.n_bytes) * 8) / extraUs(r);
// Where the time goes for one signed message: encode, sign, verify, decode, on one scale.
const timeChart = () => {
  const r = nsRow("medium"), u = r.unsigned_us, g = r.signed_us;
  const rows = [
    ["Signed J", u.json_encode, g.sj1_sign, g.sj1_verify, u.json_decode, false],
    ["Signed N", u.n_encode, g.nq2_sign, g.nq2_verify, u.n_decode, true],
  ];
  const max = Math.max(...rows.map(([, a, b, c, d]) => a + b + c + d));
  return `<figure class="sc"><figcaption>Where the time goes for one signed ${n(r.j_bytes)} byte message: encode, sign, verify, decode. Microseconds.</figcaption>${rows.map(([name, e, sg, v, d, isN]) => `<div class="sc-row${isN ? " n" : ""}"><span class="sc-name">${name}</span><span class="sc-bar"><span class="b" style="width:${pct((e + d) / max)}"></span><span class="s" style="width:${pct(sg / max)}"></span><span class="d" style="width:${pct(v / max)}"></span></span><span class="sc-v"><b>${n(Math.round(e + sg + v + d))} µs</b><small>codec ${sp(e + d)} µs</small></span></div>`).join("")}<p class="sc-key"><span><i class="b"></i>encode and decode</span><span><i class="s"></i>sign (ML-DSA-44)</span><span><i class="d"></i>verify</span></p></figure>`;
};
// Bytes per message as a run of messages grows, log scales, real totals from the encoders.
const LINES = [["json", "Plain JSON (not signed)", "var(--soft)", "4 3"], ["n", "Plain N (not signed)", "var(--faint)", "2 3"], ["signed", "Signed, one by one", "var(--ink)", ""], ["batch", "Batch", "color-mix(in srgb,var(--ink) 45%,transparent)", "6 3"], ["stream", "Stream", "var(--accent)", ""]];
const threadChart = () => {
  const W = 640, H = 300, L = 56, Rr = 16, T = 14, B = 40;
  const xs = TB.rows.map(r => r.messages), lx = v => L + (Math.log2(v) / Math.log2(xs[xs.length - 1])) * (W - L - Rr);
  const ymin = 100, ymax = 10000, ly = v => T + (1 - (Math.log10(v) - Math.log10(ymin)) / (Math.log10(ymax) - Math.log10(ymin))) * (H - T - B);
  const grid = [100, 300, 1000, 3000, 10000].map(v => `<line x1="${L}" x2="${W - Rr}" y1="${ly(v)}" y2="${ly(v)}" class="tg"/><text x="${L - 8}" y="${ly(v) + 4}" text-anchor="end">${n(v)}</text>`).join("");
  const xt = xs.map(v => `<text x="${lx(v)}" y="${H - B + 18}" text-anchor="middle">${n(v)}</text>`).join("");
  const lines = LINES.map(([k, , c, dash]) => `<polyline fill="none" stroke="${c}" stroke-width="${k === "stream" || k === "signed" ? 2.5 : 2}"${dash ? ` stroke-dasharray="${dash}"` : ""} points="${TB.rows.map(r => `${lx(r.messages).toFixed(1)},${ly(Math.min(ymax, r[k] / r.messages)).toFixed(1)}`).join(" ")}"/>`).join("");
  return `<figure class="sc tb"><figcaption>Bytes per message as a run of messages from one agent to another grows. Log scales.</figcaption>
<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Bytes per message against number of messages for plain JSON, plain N, signed one by one, batch and stream">${grid}${xt}<text x="${(W + L) / 2}" y="${H - 4}" text-anchor="middle">messages in the run</text>${lines}</svg>
<p class="sc-key">${LINES.map(([, label, c, dash]) => `<span><svg width="22" height="10" aria-hidden="true"><line x1="0" x2="22" y1="5" y2="5" stroke="${c}" stroke-width="2.5"${dash ? ` stroke-dasharray="${dash}"` : ""}/></svg> ${label}</span>`).join("")}</p></figure>`;
};
const tbAt = k => TB.rows.find(r => r.messages === k);
const streamBeatsJson = TB.rows.find(r => r.stream < r.json)?.messages;
const streamBeatsSigned = TB.rows.find(r => r.stream < r.signed)?.messages;

export const compare = {
  path: "format-comparison.html", side: true,
  title: "Agent message size and speed: VERNOT-N vs TOON, Protobuf, CBOR, MessagePack and JSON",
  description: `The ML-DSA-44 signature adds ${n(OH)} bytes in any format, so signed agent messages end up within ${Math.ceil(spread * 100)}% of each other. Measured sizes and speeds for JSON, TOON, Protobuf, CBOR, MessagePack and VERNOT-N.`,
  schema: ["org", "techarticle"], crumbs: [["Format comparison"]],
  body: `
<h1>Message size and speed by format</h1>
<p class="lede">The quantum safe signature adds ${n(OH)} bytes whatever format you use, so once a message is signed the format barely changes its size. Use the format you like; VERNOT-N is usually the smallest signed.</p>
${simpleChart(med)}
<h2>What this means for you</h2>
<ul class="takeaways">
<li><b>Signed messages are about ${n(med.nq2_wire)} bytes</b> for a typical agent answer. Most of that is the signature, and it is the same size in every format.</li>
<li><b>Not signing, and both sides share a schema?</b> Protobuf is usually the smallest. It won ${5 - winsUnsigned} of our 5 test messages unsigned.</li>
<li><b>Signing?</b> VERNOT-N was the smallest on ${winsSigned} of 5, gives every message exactly one byte form, and needs no shared schema. All the formats ended up within ${Math.ceil(spread * 100)}% of each other.</li>
<li><b>Long text?</b> Every format converges. Compress instead of switching format.</li>
<li><b>Speed?</b> VERNOT-N is the slowest codec here: about ${sp(med.encode_us[N])} µs to encode a typical answer, against ${sp(med.encode_us["JSON (minified)"])} µs for JSON. Signing with ML-DSA-44 takes about ${n(R.mldsa44_us.sign)} µs and verifying ${n(R.mldsa44_us.verify)} µs, so the format is a small part of the time either way. <a href="#n-slower">Is N always slower?</a></li>
</ul>

<h2 id="speed">How fast is each format?</h2>
${speedChart(med)}
<p>Plain JSON and the binary formats encode and decode in a few microseconds. TOON takes a little longer to write and longer to read. VERNOT-N packs ids, times and codebook values, which costs time on encode. None of this is close to the cost of the signature: a whole signed NQ v2 message takes about ${n(R.mldsa44_us.sign)} µs to make and ${n(R.mldsa44_us.verify)} µs to check on the same machine. Median of 5 timed runs after a warm up, on a shared cloud machine, Node ${R.node}; your numbers will differ, the order should not.</p>

<h2 id="n-slower">Is VERNOT-N always slower?</h2>
<p>As a codec, yes: on every message we measured, N takes tens of microseconds to encode and decode where JSON takes one or two. But once a message is signed, the codec is a sliver of the work. Signing with ML-DSA-44 costs milliseconds in either form:</p>
${timeChart()}
<ul class="takeaways">
<li><b>Signing is the cost, not the encoding.</b> For this message N's codec adds ${sp(extraUs(nsRow("medium")))} µs; signing and verifying take about ${n(Math.round(nsRow("medium").signed_us.nq2_sign + nsRow("medium").signed_us.nq2_verify))} µs. In our JavaScript run signed J verified faster (${n(Math.round(nsRow("medium").signed_us.sj1_verify))} µs against ${n(Math.round(nsRow("medium").signed_us.nq2_verify))} µs); signed N is the smaller wire.</li>
<li><b>On slow links N wins end to end.</b> Its smaller bytes pay back its extra codec time below about ${Math.round(Math.min(...NS.rows.map(breakEvenMbps)))} to ${Math.round(Math.max(...NS.rows.map(breakEvenMbps)))} Mbps per hop for these messages (small ${n(nsRow("small").j_bytes)} B, medium ${n(nsRow("medium").j_bytes)} B, large ${n(nsRow("large").j_bytes)} B). On a fast data center link JSON is quicker.</li>
<li><b>Sign at the edges.</b> The sender signs once and the receiver verifies once. Queues, gateways and services in between pass the bytes along without decoding or signing again.</li>
<li><b>Batch to cut signing time.</b> One signature over a batch brings signing to under 0.1 ms per message. <a href="/index.html#optimized">Optimized for volume</a>.</li>
</ul>

<h2 id="thread-bytes">What happens as messages add up?</h2>
<p>Signed one by one, every message carries its own ${n(OH)} bytes of signing, so signed traffic stays about ${Math.round(tbAt(256).signed / tbAt(256).json)} times the size of plain JSON however long the run. A stream signs a checkpoint over many frames instead, so its cost per message falls as the run grows:</p>
${threadChart()}
<ul class="takeaways">
<li><b>Streams cross over.</b> A stream is smaller than signing one by one from ${n(streamBeatsSigned)} messages, and smaller than plain unsigned JSON from ${n(streamBeatsJson)}: about ${n(Math.round(tbAt(4096).stream / 4096))} bytes a message at ${n(4096)}, against ${n(Math.round(tbAt(4096).json / 4096))} for JSON and ${n(Math.round(tbAt(4096).signed / 4096))} signed one by one.</li>
<li><b>Batches do not save bytes.</b> Each batched message still carries the signature and its proof, about ${n(Math.round(tbAt(4096).batch / 4096))} bytes. Batches save signing time.</li>
<li><b>The catch:</b> streams fit a fast, ordered channel to one receiver (here a frame every ${TB.frame_ms} ms). With a message every few seconds, as in a chat between agents, each one gets its own checkpoint and there is no saving. Actions are always signed one by one.</li>
</ul>
<p class="small">Same ${n(TB.message_j_bytes)} byte log message repeated, totals from the real encoders (<code>content/code/thread-bytes.mts</code>); timings from <code>content/code/n-speed.mts</code>, medians of 5 runs on Node ${NS.node.replace(/^v/, "")}. Your numbers will differ.</p>

<h2 id="tokens">Does VERNOT save LLM tokens?</h2>
<p>No. It costs a few. Models read VERNOT-J, the JSON form. We tested a mix of 1,000 agent messages: 40% A2A messages, 30% MCP tool calls and 30% MCP tool results, with signatures kept out of the model's context. VERNOT-J used 34% to 37% more tokens than the same traffic as plain MCP and A2A JSON-RPC, with the o200k and cl100k tokenizers. VERNOT-N saves bytes on the wire and on disk, not tokens. Keep the signed envelope out of the prompt and hand the model only the fields it needs.</p>
<p>What about <a href="https://toonformat.dev">TOON</a>? TOON saves tokens on long lists of objects that share the same fields, like table rows. Single agent messages are not shaped like that, and on our five test messages TOON came out within a few tokens of minified JSON either way (o200k tokenizer):</p>
<div class="scroll"><table><thead><tr><th>Message</th>${TOK.map(f => `<th>${SHORT[f]}</th>`).join("")}</tr></thead><tbody>${M.map(tokenRow).join("")}</tbody></table></div>
<p class="small">VERNOT-J includes its integrity field, which a model never needs. If you hand a model a list of records, TOON is worth a look; it can sit beside VERNOT, since VERNOT signs the message, not the prompt.</p>

<details class="deep"><summary>All five messages, byte by byte, and how we measured</summary>
<h2>What does one message look like in each?</h2>
<p>One real approval, side by side in every lossless format: what you would see on the wire, and its size. Text formats are shown in full; binary formats show their first 64 bytes. Each bar is scaled to the largest, VERNOT-J. On this message VERNOT-N is the smallest; across the five messages below, Protobuf wins ${5 - winsUnsigned} of 5 unsigned.</p>
<div class="sx-grid">${S.formats.map(sideCard).join("")}</div>
<p class="small">Pretty and minified JSON leave out VERNOT's integrity field; VERNOT-J carries it (shortened here). The signed VERNOT-NQ card is a real NQ v2 wire: N without its checksum, plus recipient, key id and ML-DSA-44 signature. Made by <code>content/code/format-side.ts</code>.</p>
<p>The same message in VERNOT-N, byte by byte. In unsigned form the last field is an integrity checksum, not a signature.</p>
<div class="scroll"><table>
<thead><tr><th>Field</th><th>Bytes</th><th>How</th></tr></thead>
<tbody>
<tr><td>Format</td><td>1</td><td><code>0e</code></td></tr>
<tr><td>Type</td><td>1</td><td>approval_granted is code <code>39</code></td></tr>
<tr><td>Confidence</td><td>2</td><td>0.95 as 9,500 (<code>25 1c</code>)</td></tr>
<tr><td>Id</td><td>7</td><td>prefix code plus 12 hex digits packed</td></tr>
<tr><td>Time</td><td>8</td><td>milliseconds since 1970</td></tr>
<tr><td>Text length</td><td>2</td><td>38</td></tr>
<tr><td>Text</td><td>38</td><td>UTF-8, unchanged</td></tr>
<tr><td>Field count</td><td>2</td><td>2</td></tr>
<tr><td>rate_per_mile</td><td>10</td><td>key code, type tag, 8 byte float</td></tr>
<tr><td>payment_terms</td><td>3</td><td>key code, tag, NET-30 from the codebook</td></tr>
<tr><td>Checksum</td><td>32</td><td>SHA-256</td></tr>
<tr class="hl"><td>Total</td><td>106</td><td></td></tr>
</tbody></table></div>
<p>Signed as VERNOT-NQ, the checksum goes and 2,484 bytes of recipient, key id and signature come in.</p>

<h2>Which format is smallest before signing?</h2>
<p>Protobuf, on ${5 - winsUnsigned} of 5 messages: the short approval, the MCP tool call and the A2A reply. Plain VERNOT-N carries a 32 byte integrity checksum, and on small messages that is the gap. VERNOT-N is smallest on the medium agent answer (${n(med.sizes[N])} vs ${n(med.sizes.Protobuf)} bytes for Protobuf) and, by 2 bytes, on the 8 KB report. Bytes on the wire; each bar is scaled to that message's pretty JSON; ★ marks the smallest.</p>
<div class="fb-grid">${M.map(sizeCard).join("")}</div>

<h2>What happens once the message is signed?</h2>
<p>Signing adds ${n(OH)} bytes: the recipient (32), the key id (32) and the ML-DSA-44 signature (2,420). VERNOT-N signed is the real NQ v2 wire, which drops the checksum because the signature covers it. The other formats get the same ${n(OH)} bytes added. VERNOT-N is then the smallest on ${winsSigned} of 5; Protobuf wins the MCP call by 3 bytes. The gap between any two lossless formats is under ${Math.ceil(spread * 100)}%.</p>
<div class="fb-grid">${M.map(signedCard).join("")}</div>
<p class="small fb-legend"><i class="n"></i>VERNOT-N body <i></i>other body <i class="sg"></i>recipient, key id and signature</p>

<h2>What does each format promise?</h2>
<p>Every lossless format came back equal in this run. "One encoding" means a message has exactly one valid byte form, which is what makes a format <a href="/how-it-works.html#drift-proof">drift proof</a>. Deterministic CBOR has it too; VERNOT-N adds a fixed agent message shape and signing on top.</p>
<div class="scroll"><table>
<thead><tr><th>Format</th><th>Lossless</th><th>One encoding</th><th>Needs a shared schema</th></tr></thead>
<tbody>
<tr><td>JSON, VERNOT-J</td><td>yes</td><td>no</td><td>no</td></tr>
<tr><td>MessagePack</td><td>yes</td><td>no</td><td>no</td></tr>
<tr><td>CBOR (deterministic)</td><td>yes</td><td>yes</td><td>no</td></tr>
<tr><td>Protobuf</td><td>yes</td><td>no</td><td>yes</td></tr>
<tr class="hl"><td>VERNOT-N</td><td>yes</td><td>yes</td><td>no</td></tr>
</tbody></table></div>

<h2>How was this measured?</h2>
<p>Five messages: a short approval, a 520 character agent answer with freight metadata, an 8,000 character report, an MCP <code>tools/call</code> and an A2A reply with a text part and a data part. Protobuf uses one shared schema with the same tricks as VERNOT-N: type as a number, time in milliseconds, confidence to 4 decimals, metadata as <code>google.protobuf.Struct</code>. A schema written for one message type would be smaller, but every pair of agents would need it. CBOR is cbor-x with sorted keys; MessagePack is @msgpack/msgpack with sorted keys; TOON is @toon-format/toon with its defaults. Run on the release candidate, Node ${R.node}, ${R.generated_at.slice(0, 10)}. Speeds are the median of 5 timed runs on a shared cloud machine. Tokens are counted with js-tiktoken o200k_base. ${SITE.launch ? "The script is in the reference repo: <code>site/content/code/format-bench.ts</code>." : "The script ships with the reference repo at launch."}</p>
</details>
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
};
