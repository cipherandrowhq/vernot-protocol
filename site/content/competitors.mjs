// "How VERNOT compares": VERNOT beside other agent trust tools. Every competitor cell comes from that
// project's own public page (COLS[i].src, or a cell's own link) and is shown as "per their docs".
// The VERNOT column lists only what ships. Gated cells: SITE.features (blind stamping, delegation
// grants) and SITE.v020 (items that land with the 0.2.0 release).
import { SITE } from "./site.mjs";
import { fold, dotMatrix } from "./fold.mjs";

export const CMP_CHECKED = "10 December 2026";

export const CMP_COLS = [
  { name: "VERNOT", src: "/spec.html" },
  { name: "asqav", src: "https://github.com/jagmarques/asqav-sdk" },
  { name: "Handshake", src: "https://handshake.ai/" },
  { name: "Agent Receipts", src: "https://agentreceipts.ai/" },
  { name: "Web Bot Auth", note: "used by Visa Trusted Agent Protocol and Mastercard Agent Pay", src: "https://blog.cloudflare.com/secure-agentic-commerce" },
  { name: "Okta for AI Agents", src: "https://www.okta.com/en-au/products/release-overview/" },
  { name: "Sigstore", src: "https://docs.sigstore.dev/logging/overview/" },
];

const F = SITE.features, V2 = SITE.v020;
const ASQ_PYPI = "https://pypi.org/project/asqav/0.5.0/";
const OMS = "https://blog.sigstore.dev/model-transparency-v1.0";
const SIG_ABOUT = "https://docs.sigstore.dev/about/overview/";
const AR_GH = "https://github.com/agent-receipts";
const WBA_WG = "https://datatracker.ietf.org/wg/webbotauth/documents/";

// Each cell: [level, text, optional source]. level: yes, part, no, unk (not stated in their docs).
export const CMP_ROWS = [
  ["Quantum safe signatures (ML-DSA, NIST FIPS 204)", [
    ["yes", "ML-DSA-44 on every signed message"],
    ["yes", "ML-DSA-65"],
    ["unk", "Algorithm not stated"],
    ["no", "Ed25519"],
    ["no", "Ed25519"],
    ["unk", "Not stated"],
    ["unk", "Not stated"],
  ]],
  ["Hybrid signature: quantum safe and classic together", [
    ["yes", "Optional ML-DSA-44 + Ed25519 composite"],
    ["unk", "Not described; ML-DSA-65, Ed25519 or ES256"],
    ["unk", "Not stated"],
    ["no", "Ed25519 only"],
    ["no", "Ed25519 only"],
    ["unk", "Not stated"],
    ["unk", "Not stated"],
  ]],
  ["Signing key stays with the signer", [
    ["yes", "Signs locally, offline; no account"],
    ["part", "ML-DSA signing runs on their service; local Ed25519 or ES256", ASQ_PYPI],
    ["yes", "Each agent holds its own key pair"],
    ["yes", "Signing daemon on your machine", AR_GH],
    ["yes", "Each agent signs its own requests"],
    ["unk", "Not stated"],
    ["yes", "Short lived key, discarded after one signing", SIG_ABOUT],
  ]],
  ["Signed record of each agent action", [
    ["yes", "Every message, tool call and result signed for one recipient"],
    ["yes", "Signed receipt per action"],
    ["yes", "Signed receipt per action"],
    ["yes", "Receipts as W3C Verifiable Credentials"],
    ["part", "Each HTTP request signed; no record kept"],
    ["part", "Audit trail of agent connections; signing not stated"],
    ["part", "Signs software and model artifacts, not agent actions"],
  ]],
  ["Tamper evident log with inclusion proofs", [
    ["yes", "RFC 9162 Merkle log with signed checkpoints, run by you or by VERNOT Cloud"],
    ["part", "Hash chained receipts"],
    ["part", "Optional registry; hosted beta planned"],
    ["part", "Hash chained log"],
    ["no", "None described"],
    ["unk", "Not stated"],
    ["yes", "Rekor transparency log with inclusion proofs"],
  ]],
  ["Independent outside timestamps", [
    SITE.anchoring ? ["yes", "VERNOT Cloud anchors the log hourly to two RFC 3161 authorities, OpenTimestamps and Rekor"] : ["part", "Stamp time from the receipt log"],
    ["yes", "RFC 3161 and OpenTimestamps", ASQ_PYPI],
    ["unk", "Not stated"],
    ["part", "Optional RFC 3161 timestamp"],
    ["no", "None described"],
    ["unk", "Not stated"],
    ["part", "Records kept in an append only public log", SIG_ABOUT],
  ]],
  ["Outside witnesses cosign the log", [
    ["no", "Planned"],
    ["part", "Says receipts are timestamped against independent witnesses"],
    ["unk", "Not stated"],
    ["unk", "Not stated"],
    ["no", "None described"],
    ["unk", "Not stated"],
    ["part", "Third party log auditing (omniwitness)"],
  ]],
  ...(F ? [["Hosted service never sees message content", [
    ["yes", "Blind stamps: the service gets a hash, not the message"],
    ["unk", "Not stated"],
    ["unk", "Not stated"],
    ["unk", "No hosted service"],
    ["no", "No hosted record"],
    ["unk", "Not stated"],
    ["yes", "Logs artifact digests", SIG_ABOUT],
  ]]] : []),
  ["Delegation: who acted for whom", [
    F ? ["yes", "Signed delegation grants, plus evidence for AP2, UCP and ACP mandates"] : ["part", "Evidence records for AP2, UCP and ACP mandates (draft)"],
    ["unk", "Not described"],
    ["yes", "Signed delegation tokens that narrow scope at each hop"],
    ["part", "Records the authorising person"],
    ["unk", "Not stated"],
    ["part", "Cross App Access (early access)"],
    ["no", "Not in scope"],
  ]],
  ["Human approval records", [
    V2 ? ["yes", "Signed approval records (0.2.0)"] : ["no", "Not yet"],
    ["yes", "Approvals, on a paid tier", ASQ_PYPI],
    ["part", "The person signs the delegation"],
    ["part", "Records the authorising person"],
    ["no", "None described"],
    ["unk", "Not stated"],
    ["no", "Not in scope"],
  ]],
  ["Model provenance", [
    V2 ? ["yes", "Model identity in the signed record (0.2.0)"] : ["no", "Not yet"],
    ["unk", "Not described"],
    ["yes", "Agent credential names deployer, model and version"],
    ["unk", "Not stated"],
    ["no", "None described"],
    ["unk", "Not stated"],
    ["yes", "OpenSSF model signing signs model files", OMS],
  ]],
  ["Runtime control of agents", [
    ["part", "Revoked keys stop working at once; no agent kill switch"],
    ["part", "Policy gates; 8 of 29 adapters can block an action"],
    ["part", "Refuses anything not granted upstream"],
    ["unk", "Not stated"],
    ["part", "Sites can allow or block signed agents"],
    ["yes", "Agent Gateway controls and audits agent access"],
    ["no", "Not in scope"],
  ]],
  ["MCP", [
    ["yes", "Signed tool calls and results"],
    ["yes", "MCP adapter"],
    ["yes", "Wraps MCP tool calls"],
    ["yes", "MCP proxy signs every tool call"],
    ["no", "Not in scope"],
    ["part", "Gateway for agent access to tools"],
    ["no", "Not in scope"],
  ]],
  ["A2A", [
    ["yes", "A2A 1.0 binding: messages signed in metadata"],
    ["part", "Own receipt header between agents; A2A not named"],
    ["yes", "Identity and delegation for A2A"],
    ["unk", "Not stated"],
    ["no", "Not in scope"],
    ["part", "Agent to agent connections in one audit trail"],
    ["no", "Not in scope"],
  ]],
  ["Agent payments", [
    ["part", "x402 draft extension; AP2, UCP and ACP draft bindings"],
    ["unk", "Not described"],
    ["part", "Attestation for AP2 mandates"],
    ["unk", "Not stated"],
    ["yes", "Visa and Mastercard agent payments build on it"],
    ["unk", "Not stated"],
    ["no", "Not in scope"],
  ]],
  ["Agent framework adapters", [
    ["part", "LangChain and the OpenAI Agents SDK"],
    ["yes", "29 listed, including CrewAI, LlamaIndex and Google ADK"],
    ["unk", "Python and TypeScript SDKs; adapters not listed"],
    ["part", "OpenClaw plugin, Go, TypeScript and Python SDKs", AR_GH],
    ["no", "Not in scope"],
    ["unk", "Not stated"],
    ["no", "Not in scope"],
  ]],
  ["Open license", [
    ["yes", "Apache 2.0 SDKs, royalty free patent pledge"],
    ["part", "Client SDK Elastic 2.0; verifier Apache 2.0"],
    ["yes", "MIT SDK, CC BY 4.0 spec"],
    ["yes", "Apache 2.0", AR_GH],
    ["yes", "Open IETF drafts", WBA_WG],
    ["no", "Commercial service"],
    ["yes", "Open source", SIG_ABOUT],
  ]],
  ["Standards status", [
    ["part", "Spec 0.1; individual Internet-Draft", SITE.ietf],
    ["part", "Individual Internet-Draft", ASQ_PYPI],
    ["no", "Submission planned"],
    ["unk", "Not stated"],
    ["yes", "IETF working group draft", WBA_WG],
    ["no", "Product"],
    ["part", "Open project, not a standard"],
  ]],
];

// Where others are ahead today, said plainly.
export const CMP_LEADS = [
  ["asqav", "more framework adapters (29 listed), human approvals today, and its own Internet-Draft."],
  ["Handshake", "a delegation chain that narrows scope at each hop, and an agent credential that names the model and version."],
  ["Web Bot Auth", "backing from Visa, Mastercard and Cloudflare, and an IETF working group."],
  ["Okta for AI Agents", "a gateway that controls agent access inside companies that already run Okta."],
  ["Sigstore", "years of production use, and model signing through OpenSSF."],
];

const LEVEL = { yes: ["yes", "Yes"], part: ["part", "Partly"], no: ["nope", "No"], unk: ["unk", "Not stated"] };
const e = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

export function compareTable() {
  return `<div class="scroll"><table class="hc-table cmp-agents">
<thead><tr><th>Capability</th>${CMP_COLS.map(c => `<th><a href="${e(c.src)}">${e(c.name)}</a></th>`).join("")}</tr></thead>
<tbody>${CMP_ROWS.map(([p, cells]) => `<tr><td data-l="Capability">${e(p)}</td>${cells.map(([lv, t, src], i) => {
    const [cls, word] = LEVEL[lv];
    const txt = src ? `<a href="${e(src)}">${e(t)}</a>` : e(t);
    return `<td data-l="${e(CMP_COLS[i].name)}"><span class="${cls}" aria-label="${word}">${txt}</span></td>`;
  }).join("")}</tr>`).join("\n")}</tbody>
</table></div>`;
}

export const competitors = {
  path: "how-vernot-compares.html", side: true,
  title: "How VERNOT compares to other agent trust tools",
  description: `VERNOT beside asqav, Handshake, Agent Receipts, Web Bot Auth, Okta for AI Agents and Sigstore: quantum safe signatures, receipt logs, timestamps, delegation, MCP, A2A and payments. As of ${CMP_CHECKED}.`,
  schema: ["org", "techarticle"], crumbs: [["How VERNOT compares"]],
  body: `
<h1>How VERNOT compares</h1>
<p class="lede">Other projects sign agent actions, prove agent identity or keep transparency logs. Here is what each does, from its own public pages, as of ${CMP_CHECKED}. Where another project is ahead, we say so.</p>
<h2>What VERNOT does differently</h2>
<ul><li>Quantum safe signing with ML-DSA-44 on every message, with an optional hybrid that adds Ed25519.</li><li>Keys stay with the signer: signing and verifying run locally and are free.</li><li>A public receipt log with inclusion proofs${SITE.anchoring ? ", anchored every hour to outside timestamp services" : ""}.</li><li>One signed format across MCP, A2A and draft bindings for x402, AP2, UCP and ACP.</li><li>Open: Apache 2.0 SDKs and a royalty free patent pledge.</li></ul>
<h2>Capabilities side by side</h2>
<p class="small">Yes, Partly and No follow each project's docs. "Not stated" means its public pages don't say. We have not tested the other projects; each column header links to the page we read, and some cells link to a second page.</p>
${dotMatrix(CMP_COLS.map(c => c.name), CMP_ROWS.map(([p, cells]) => [e(p), cells.map(([lv]) => lv)]), { vertical: true })}
<p class="small dotm-key" aria-hidden="true">✓ Yes · <i class="dotm-part"><i></i></i> Partly · – No · ? Not stated</p>
${fold("Show the full table", compareTable())}
<h2>Where others are ahead</h2>
<ul>${CMP_LEADS.map(([n, t]) => `<li><strong>${e(n)}</strong>: ${t}</li>`).join("")}</ul>
<h2>Use them together</h2>
<p>Most of these are not either or. VERNOT signs MCP and A2A messages and leaves them as they are; a Web Bot Auth agent can carry a VERNOT record of what it bought; Sigstore can sign the model an agent runs. Pick by the question you need answered: who sent this, what did the agent do, or who was allowed to.</p>
<h2>How we checked</h2>
<p class="small">Read on ${CMP_CHECKED} from each project's public site, repository or package page: ${CMP_COLS.slice(1).map(c => `<a href="${e(c.src)}">${e(c.name)}</a>`).join(", ")}. Products change quickly; if a cell is wrong or out of date, write to <a href="mailto:${SITE.contact}">${SITE.contact}</a> with a link and we will fix it. For signing within MCP and A2A themselves, see <a href="/handoff-chains.html">signed handoff chains</a>.</p>`,
};
