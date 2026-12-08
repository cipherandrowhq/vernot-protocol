// Home page message explorer: one real approval message in every format, VERNOT-N first.
// Bytes come from content/data/format-side.json and speeds from format-bench.json, both made by the
// scripts in content/code, so nothing here is typed in by hand.
import { readFileSync } from "node:fs";

const S = JSON.parse(readFileSync(new URL("./data/format-side.json", import.meta.url), "utf8"));
const B = JSON.parse(readFileSync(new URL("./data/format-bench.json", import.meta.url), "utf8"));
const OH = B.signed_overhead_bytes;
const n = x => x.toLocaleString("en-US");
const esc = t => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const row = name => S.formats.find(f => f.name === name);
const bytes = name => Buffer.from(row(name).full, "hex");
const hex = b => [...b].map(x => x.toString(16).padStart(2, "0")).join(" ");

// VERNOT-N field layout for this message (spec section on the N wire). The build fails if it drifts.
const N_FIELDS = [
  ["fmt", "Format", 1, "0x0e means VERNOT-N"],
  ["type", "Type", 1, "approval_granted, one codebook byte"],
  ["conf", "Confidence", 2, "0.95 stored as 9,500"],
  ["id", "Message id", 7, "prefix code plus 12 hex digits, packed"],
  ["time", "Time", 8, "milliseconds since 1970"],
  ["len", "Text length", 2, "38 bytes"],
  ["text", "Text", 38, "UTF-8, exactly as written"],
  ["count", "Field count", 2, "2 metadata fields"],
  ["rate", "rate_per_mile", 10, "key code, type tag, 8 byte float"],
  ["terms", "payment_terms", 3, "key code, tag, NET-30 from the codebook"],
  ["sum", "Checksum", 32, "SHA-256 of everything before it"],
];
const N = bytes("VERNOT-N");
if (N_FIELDS.reduce((a, f) => a + f[2], 0) !== N.length) throw new Error("explorer: VERNOT-N field layout does not add up to the measured bytes");
if (N.readUInt16BE(19) !== S.message.content.length) throw new Error("explorer: VERNOT-N text length byte moved");

const spans = (buf, fields) => {
  let at = 0;
  return fields.map(([k, label, len, , cut]) => {
    const part = buf.subarray(at, at + len); at += len;
    const shown = cut ? part.subarray(0, cut) : part;
    const more = cut ? `<span class="mx-more"> … ${n(len - cut)} more bytes</span>` : "";
    return `<span class="mx-f f-${k}" title="${label}: ${len} byte${len > 1 ? "s" : ""}">${hex(shown)}${more}</span>`;
  }).join(" ");
};
const legend = fields => `<ol class="mx-legend">${fields.map(([k, label, len, what]) => `<li class="f-${k}"><i></i><b>${label}</b><span>${n(len)} B</span><small>${what}</small></li>`).join("")}</ol>`;

// VERNOT-NQ v2: N without its checksum (first byte 0x11), then recipient, key id and ML-DSA-44 signature.
const NQ = bytes("VERNOT-NQ (signed)");
const body = N.length - 32;
const NQ_FIELDS = [
  ["body", "Message (VERNOT-N body)", body, "the same bytes as N, minus the checksum"],
  ["to", "Recipient", 32, "key id of the one agent it is for"],
  ["kid", "Signer key id", 32, "SHA-256 of the signer's public key"],
  ["sig", "ML-DSA-44 signature", 2420, "NIST FIPS 204, quantum safe", 40],
];
if (NQ_FIELDS.reduce((a, f) => a + f[2], 0) !== NQ.length) throw new Error("explorer: NQ layout does not add up");

const textOf = name => esc(bytes(name).toString("utf8"));
const binView = name => `<pre class="mx-hex"><code>${hex(bytes(name))}</code></pre>`;

const FORMATS = [
  { id: "n", name: "VERNOT-N", group: "vernot", flag: "Flagship",
    what: "The compact binary wire. One exact byte form per message, no shared schema to agree first. Type, id and time are packed; your text is kept exactly as written.",
    view: `<pre class="mx-hex mx-ann"><code>${spans(N, N_FIELDS)}</code></pre>${legend(N_FIELDS)}` },
  { id: "nq", name: "VERNOT-NQ (signed)", label: "N, signed", group: "vernot", flag: "Signed",
    what: "VERNOT-N signed for one recipient with ML-DSA-44. The checksum goes; the recipient, the signer's key id and a quantum safe signature come in. This is what crosses the network.",
    view: `<pre class="mx-hex mx-ann"><code>${spans(NQ, NQ_FIELDS)}</code></pre>${legend(NQ_FIELDS)}` },
  { id: "j", name: "VERNOT-J", group: "vernot", flag: "For models",
    what: "The JSON form: what a model reads and what you log. Same fields, plus an integrity field. Signatures stay out of the prompt.",
    view: `<pre class="mx-txt"><code>${textOf("VERNOT-J")}</code></pre>` },
  { id: "json", name: "JSON (minified)", label: "JSON", group: "other", what: "Plain JSON, no whitespace. Readable everywhere; many byte forms for the same message, so signing it needs canonical rules.", view: `<pre class="mx-txt"><code>${textOf("JSON (minified)")}</code></pre>` },
  { id: "toon", name: "TOON", group: "other", what: "Token-Oriented Object Notation: a compact text form of JSON made for LLM prompts. Best on long lists of same shaped rows.", view: `<pre class="mx-txt"><code>${textOf("TOON")}</code></pre>` },
  { id: "pb", name: "Protobuf", group: "other", what: "Google's binary format. Small, but both sides must share the schema. Not signed.", view: binView("Protobuf") },
  { id: "cbor", name: "CBOR (deterministic)", label: "CBOR", group: "other", what: "Binary JSON (RFC 8949), sorted keys. Self describing. Not signed.", view: binView("CBOR (deterministic)") },
  { id: "mp", name: "MessagePack", group: "other", what: "Binary JSON, popular for RPC. Self describing. Not signed.", view: binView("MessagePack") },
];
const lab = f => f.label || f.name;
const sizeOf = f => row(f.name).bytes;
// Signed size: VERNOT-NQ is the real wire; any other format gets the same recipient, key id and signature added.
const signedOf = f => f.id === "nq" ? null : f.id === "n" ? NQ.length : f.id === "j" ? null : sizeOf(f) + OH;
const small = B.messages.find(m => m.key === "small");
const speedOf = f => f.id === "nq" ? null : f.id === "j" ? small.encode_us["VERNOT-J"] + small.decode_us["VERNOT-J"] : small.encode_us[f.name] + small.decode_us[f.name];

const chart = (key, val, unit, caption, note) => {
  const rows = FORMATS.map(f => [f, val(f)]).filter(([, v]) => v != null);
  const max = Math.max(...rows.map(([, v]) => v));
  const fmt = v => unit === "µs" ? (v < 10 ? v.toFixed(1) : Math.round(v)) + " µs" : n(v) + " B";
  return `<figure class="mx-chart" data-chart="${key}"${key === "size" ? "" : " hidden"}><figcaption>${caption}</figcaption>${rows.map(([f, v]) =>
    `<div class="mx-bar${f.group === "vernot" && f.id !== "j" ? " v" : ""}" data-for="${f.id}"><span>${lab(f)}</span><span class="mx-t"><span style="width:${Math.max(0.8, v / max * 100).toFixed(1)}%"></span></span><b>${fmt(v)}</b></div>`).join("")}<p class="small">${note}</p></figure>`;
};

export const explorer = `<section class="band mx" id="see-it" aria-labelledby="see-it-h"><div class="wrap">
<p class="kicker">See it</p>
<h2 id="see-it-h">What a VERNOT message looks like</h2>
<p class="lede mx-lede">One real approval, <q>${esc(S.message.content)}</q>, in each form. Pick a format to see its bytes, and compare it with the formats you use today.</p>
<div class="mx-pick" role="group" aria-label="Format">
<span class="mx-g">VERNOT</span>${FORMATS.filter(f => f.group === "vernot").map((f, i) => `<button type="button" data-fmt="${f.id}" aria-pressed="${i === 0}">${lab(f)}${f.flag ? `<small>${f.flag}</small>` : ""}</button>`).join("")}
<span class="mx-g">Compare</span>${FORMATS.filter(f => f.group === "other").map(f => `<button type="button" data-fmt="${f.id}" aria-pressed="false">${lab(f)}</button>`).join("")}
</div>
<div class="mx-grid">
<div class="mx-view">${FORMATS.map((f, i) => `<div class="mx-panel" data-panel="${f.id}"${i ? " hidden" : ""}><div class="mx-head"><b>${lab(f)}</b><span>${n(sizeOf(f))} bytes${f.id === "nq" ? ", signed" : ""}</span></div><p class="mx-what">${f.what}</p>${f.view}</div>`).join("")}</div>
<div class="mx-side">
<div class="mx-seg" role="group" aria-label="Chart"><button type="button" data-show="size" aria-pressed="true">Size</button><button type="button" data-show="signed" aria-pressed="false">Signed size</button><button type="button" data-show="speed" aria-pressed="false">Speed</button></div>
${chart("size", f => f.id === "nq" ? null : sizeOf(f), "B", "Bytes for this message, unsigned. Smaller is better.", "VERNOT-J is the readable form for your code and models, so it is not meant to be small; VERNOT-N is what goes on the wire. Protobuf needs a schema both sides share; VERNOT-N does not.")}
${chart("signed", signedOf, "B", "Bytes once signed with ML-DSA-44. Smaller is better.", `The signature, key id and recipient add ${n(OH)} bytes in any format, so signed sizes end up close. VERNOT-N signed is the real NQ wire.`)}
${chart("speed", speedOf, "µs", "Encode plus decode for a short approval. Lower is faster.", `Median of 5 runs, Node ${B.node}, shared cloud machine. VERNOT-N is slower to encode; signing itself takes about ${n(B.mldsa44_us.sign)} µs and dwarfs every format.`)}
<a class="mx-more-link" href="/format-comparison.html">Full comparison, five messages, tokens and method →</a>
</div>
</div>
</div></section>`;
