// Protocol comparison for signed handoffs. The same file lives in site/vernot/content and
// site/cipherandrow/content (a test keeps them identical), because each site is exported alone.
// Checked against the sources below on 6 December 2026. Change a cell only with a source.

export const HC_CHECKED = "6 December 2026";

export const HC_COLS = ["VERNOT", "Plain JSON", "JWT / JWS", "HTTP Message Signatures", "MCP", "A2A"];
const ORDER = [5, 0, 1, 2, 3, 4]; // rows below list VERNOT last; show it first

// Each cell: [level, text]. level: "yes", "part" or "no".
export const HC_ROWS = [
  ["Each message signed by its sender", [
    ["no", "No"],
    ["yes", "Yes"],
    ["yes", "Yes, each HTTP request (RFC 9421)"],
    ["no", "No. Access uses OAuth; messages are not signed"],
    ["part", "Agent Cards can be signed (JWS); messages are not"],
    ["yes", "Yes, every message, for one named recipient"],
  ]],
  ["Signature a third party can check later, offline", [
    ["no", "No"],
    ["yes", "Yes, keep the token"],
    ["part", "Partly: you must keep the exact request parts that were signed"],
    ["no", "No"],
    ["part", "Agent Cards only"],
    ["yes", "Yes. The signed message is the record"],
  ]],
  ["Signed handoff chain: a missing, changed or reordered step is caught", [
    ["no", "No"],
    ["part", "Only if you design the chain yourself"],
    ["no", "No. Each request stands alone"],
    ["no", "No"],
    ["no", "No. Tasks link messages by id, unsigned"],
    ["yes", "Yes. Each record carries the hash of the one before; open SDK drop-ins for LangChain and the OpenAI Agents SDK"],
  ]],
  ["Tamper-evident receipt log", [
    ["no", "No"],
    ["no", "No. Add your own log"],
    ["no", "No"],
    ["no", "No"],
    ["no", "No"],
    ["yes", "Optional: an RFC 9162 Merkle log with signed checkpoints, run by you or by VERNOT Cloud"],
  ]],
  ["Post-quantum signatures", [
    ["no", "No signatures"],
    ["part", "Possible: ML-DSA for JOSE is RFC 9964 (2026), if your library has it"],
    ["part", "Possible: ML-DSA is in the IANA registry (2026), if your library has it"],
    ["no", "No message signatures"],
    ["no", "No message signatures"],
    ["yes", "Yes, ML-DSA-44 (NIST FIPS 204) by default"],
  ]],
];

export const HC_SOURCES = [
  ["RFC 7515 (JWS)", "https://www.rfc-editor.org/rfc/rfc7515"],
  ["RFC 9964 (ML-DSA for JOSE and COSE)", "https://datatracker.ietf.org/doc/rfc9964/"],
  ["RFC 9421 (HTTP Message Signatures)", "https://www.rfc-editor.org/rfc/rfc9421"],
  ["IANA HTTP Signature Algorithms", "https://www.iana.org/assignments/http-message-signature/http-message-signature.xhtml"],
  ["MCP specification", "https://modelcontextprotocol.io/specification"],
  ["A2A specification", "https://a2a-protocol.org/latest/specification/"],
  ["RFC 9162 (Certificate Transparency 2.0, the log format)", "https://www.rfc-editor.org/rfc/rfc9162"],
];

const CLS = { yes: "yes", part: "part", no: "nope" };
const WORD = { yes: "Yes", part: "Partly", no: "No" };
const e = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** The table, with data-l labels so it stacks on phones. `cls` adds classes to the table. */
export function handoffCompareTable(cls = "") {
  return `<div class="scroll"><table class="hc-table${cls ? " " + cls : ""}">
<thead><tr><th>Property</th>${HC_COLS.map(c => `<th>${e(c)}</th>`).join("")}</tr></thead>
<tbody>${HC_ROWS.map(([p, cells]) => `<tr><td data-l="Property">${e(p)}</td>${ORDER.map(k => cells[k]).map(([lv, t], i) => `<td data-l="${e(HC_COLS[i])}"><span class="${CLS[lv]}" aria-label="${WORD[lv]}">${e(t)}</span></td>`).join("")}</tr>`).join("\n")}</tbody>
</table></div>`;
}

/** The note under the table: what VERNOT adds and where each cell comes from. */
export function handoffCompareNote() {
  return `<p class="small">VERNOT is not a rival to MCP or A2A: it signs their messages and leaves them as they are. "Partly" means possible with work you design yourself. Checked against each specification on ${HC_CHECKED}: ${HC_SOURCES.map(([t, u]) => `<a href="${u}">${e(t)}</a>`).join(", ")}.</p>`;
}
