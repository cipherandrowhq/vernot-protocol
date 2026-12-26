// Built on standards: every published standard VERNOT uses, what for, and its status in the code.
// Facts from src/vernot and docs/spec/VERNOT-SPEC.md (section 21 references). Never say the
// Internet-Draft is adopted or is an RFC (it is an individual draft, posted 10 Dec 2026); never claim FIPS validation or an outside audit.

import { SITE } from "./site.mjs";

// An identifier that must not wrap ("FIPS 204", "RFC 9162").
const id = s => `<span class="nw">${s}</span>`;
const draft = `<span class="dtag">Draft</span>`;
const row = (use, std, note) => `<tr><td data-l="Purpose">${use}</td><td data-l="Standard">${std}</td><td data-l="Notes">${note}</td></tr>`;
const table = rows => `<div class="scroll"><table class="std">
<thead><tr><th>Purpose</th><th>Standard</th><th>Notes</th></tr></thead>
<tbody>
${rows.join("\n")}
</tbody></table></div>`;

export const standards = {
  path: "standards.html", side: true,
  title: "VERNOT is built on standards: NIST ML-DSA, IETF RFCs, C2SP logs",
  seoTitle: "Built on standards: FIPS 204, RFC 9162, RFC 3161, C2SP | VERNOT",
  description: "VERNOT adds no new algorithms. It uses NIST FIPS 204 and 203, IETF RFCs and C2SP transparency logs, and signs inside MCP, A2A and x402.",
  schema: ["org", "techarticle"], crumbs: [["Built on standards"]],
  body: `
<h1>Built on standards</h1>
<p class="lede">VERNOT adds no new algorithms. Every algorithm, format and log below is a published standard, or is marked as a draft. The wire formats that join them are specified openly, with test vectors.</p>
<p class="note">Standard algorithms, not certification: no <span class=\"nw\">FIPS 140-3</span> module, no CAVP certificate and no outside audit yet. <a href="#limits">Details</a>.</p>
<h2 id="crypto">Cryptography</h2>
${table([
  row("Signatures", `<span class=\"nw\">ML-DSA-44</span>, NIST ${id("FIPS 204")}`, "Default. <span class=\"nw\">ML-DSA-65</span>, <span class=\"nw\">ML-DSA-87</span> and <span class=\"nw\">HashML-DSA</span> (for large messages) are optional."),
  row("Hybrid signature (optional)", `<span class=\"nw\">ML-DSA-44</span> with Ed25519 (${id("RFC 8032")}), composite form of ${id("RFC 10073")}`, "A forger would have to break both ML-DSA and Ed25519."),
  row("Encryption", `X-Wing ${draft} (X25519 with <span class=\"nw\">ML-KEM-768</span>, NIST ${id("FIPS 203")}), HKDF (${id("RFC 5869")}), <span class=\"nw\">AES-256-GCM</span> (NIST ${id("SP 800-38D")})`, `Joined as KEM, then HKDF, then <span class=\"nw\">AES-256-GCM</span>, as the spec defines (not HPKE). X-Wing is pinned to draft-connolly-cfrg-xwing-kem-11 and its test vectors.`),
  row("Hashes", `<span class=\"nw\">SHA-256</span>, NIST ${id("FIPS 180-4")}`, "Message digests, attachments, log leaves."),
])}
<h2 id="formats">Message formats</h2>
${table([
  row("Readable form", `JSON (${id("RFC 8259")}), I-JSON (${id("RFC 7493")})`, "The form models read and write."),
  row("Signed JSON", `JSON Canonicalization Scheme (${id("RFC 8785")})`, "The same JSON always signs to the same bytes."),
  row("Times and bytes", `Timestamps (${id("RFC 3339")}), base64url (${id("RFC 4648")})`, "Every timestamp and binary field."),
  row("Receipts over HTTP", `Structured Field Values (${id("RFC 9651")})`, "The receipt header."),
])}
<h2 id="logs">Receipts and transparency logs</h2>
${table([
  row("Receipt log", `Merkle tree hashing of ${id("RFC 9162")} (Certificate Transparency 2.0)`, "Inclusion and consistency proofs, checked offline."),
  row("Checkpoints", "C2SP signed-note and tlog-checkpoint", "C2SP note format. The <span class=\"nw\">ML-DSA-44</span> signature line is VERNOT's own: C2SP has no ML-DSA key type yet."),
  row("Outside witnesses", "C2SP tlog-witness and tlog-cosignature", "Built and tested against litewitness. Seven outside witnesses cosign our receipt log every hour. Their network is still in staging, so count them as extra evidence. They are Markovian Protocol, Mullvad's test witness, TrustFabric, Geomys, IPng Networks, GDB Security and idgipa. Six cosign with Ed25519 (classical) and one, idgipa, with <span class=\"nw\">ML-DSA-44</span>, as C2SP defines them."),
  row("Timestamp anchors", `${id("RFC 3161")} time-stamp authorities, OpenTimestamps (Bitcoin), Sigstore Rekor`, "The hosted log anchors its checkpoints every hour."),
])}
<h2 id="protocols">Agent protocols it signs inside</h2>
<p>VERNOT does not replace these. It signs inside them, in the fields each one already has. Status of each binding: <a href="/extensions.html">Extensions</a>.</p>
${table([
  row("Tool calls", "Model Context Protocol (MCP)", "Calls and results signed in <code>_meta</code>."),
  row("Agent to agent", "A2A 1.0", "Messages, artifacts and streamed events signed in <code>metadata</code>."),
  row("Paid requests", `x402 ${draft}`, "Our own draft extension, with a tested prototype. Not part of the x402 spec."),
  row("Agent payments", `AP2, UCP, ACP ${draft}`, "Bindings in the reference code for the Agent Payments Protocol, the Universal Commerce Protocol and the Agentic Commerce Protocol."),
  row("Workload identity", "SPIFFE", "Checks that the mTLS workload and the signing key match."),
])}
<h2 id="spec">The VERNOT spec itself</h2>
<div class="scroll"><table class="facts std-facts"><tbody>
<tr><th scope="row">Draft</th><td>Published as an IETF Internet-Draft, <a href="${SITE.ietf}">${id("draft-cipherandrow-vernot")}</a> (Informational, 10 December 2026). It is not an IETF standard or RFC.</td></tr>
<tr><th scope="row">Test vectors</th><td>Open, so any FIPS 204 library can check its own results. <a href="/test-vectors.html">Test vectors</a>.</td></tr>
<tr><th scope="row">Code</th><td>Reference code in TypeScript and Python under Apache 2.0.</td></tr>
<tr><th scope="row">Patents</th><td>Patent pending, with an irrevocable, royalty free pledge not to assert it against anyone who implements the spec. <a href="/spec.html#ipr">The pledge</a>.</td></tr>
</tbody></table></div>
<h2 id="limits">What this does not mean</h2>
<p>Using standard algorithms is not certification. The reference code is not a <span class=\"nw\">FIPS 140-3</span> validated module, has no CAVP certificate, is not CNSA 2.0 compliant and has not had an outside audit. <a href="/security.html">Security: threat model and limits</a>.</p>
<p class="next"><a href="/spec.html">Next: Specification →</a></p>`,
};
