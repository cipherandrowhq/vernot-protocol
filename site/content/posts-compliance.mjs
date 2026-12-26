// Compliance evidence map: the launch post for cipherandrow.com/compliance.html (21 Dec 2026).
// Facts follow docs/compliance/control-map.json (live rows only). Regulation clauses and dates were read from the
// official texts on 21 Dec 2026 (links in the post); competitor lines come from each project's own public pages.
// Wording rules: "supports evidence", never compliant, certified, notarized or first; Cipher and Row has no SOC 2 report.
import { SITE } from "./site.mjs";

const page = `${SITE.cloud}/compliance.html`;

export const COMPLIANCE_POSTS = [
{
  slug: "ai-agent-compliance-evidence-eu-ai-act-soc-2-gdpr",
  title: "What evidence VERNOT gives for the EU AI Act, SOC 2 and GDPR",
  seoTitle: "AI agent compliance evidence: mapping signed receipts to EU AI Act, SOC 2, GDPR and ISO controls",
  description: "Which VERNOT Cloud feature supports evidence for which control: EU AI Act Articles 12, 14, 19 and 26, GDPR, SOC 2, ISO 27001 and 42001, NIST AI RMF, DORA. With what each one does not show.",
  summary: "A control by control map from signed receipts, the log, outside timestamps and agent controls to the rules auditors ask about. It supports evidence. It does not make anyone compliant.",
  date: SITE.postDate,
  tldr: `<p>Auditors and regulators ask the same three things about AI agents: what did the agent do, who approved it, and can the record be trusted. VERNOT answers with signed messages, an append only receipt log with proofs, outside timestamps on paid plans, and agent controls that record each hold and approval. We mapped each feature to the control it can support, and to what it does not show. VERNOT supports evidence. It does not make a system compliant, it is not a certification, and Cipher &amp; Row has no SOC 2 report. <a href="${page}">The full map is on cipherandrow.com</a>.</p>`,
  faq: [
    ["Does VERNOT make us compliant?", "No. It gives records that can support specific controls. Compliance depends on your whole system and on your auditor or regulator. This is not legal advice."],
    ["Does Cipher & Row have a SOC 2 report?", "No. We have no SOC 2 report, no outside penetration test and no FIPS 140 validation of our own code. The SOC 2 rows describe evidence your own auditor may find useful. We're aiming to start our Type 1 audit in Q1 2027, and we're happy to share our security documentation now."],
    ["When do the EU AI Act high risk duties apply?", "2 December 2027 for Annex III systems and 2 August 2028 for Annex I systems, under Regulation (EU) 2026/1744, in force since 27 July 2026."],
    ["Does VERNOT store our messages?", "Not by default. New accounts send blind stamps: the log holds a key id, a digest and a signature. You keep the content, and the duty to keep it as long as a rule asks."],
  ],
  body: `
<h2>The three questions</h2>
<p>Whatever the framework, the evidence request for an AI agent comes down to: what did it do, who approved it, and can we rely on the record. A log file answers the first and sometimes the second, but anyone with write access can edit it. A signed, append only record that a third party can check answers the third.</p>

<h2>What maps to what</h2>
<table><thead><tr><th>Rule</th><th>What VERNOT can support</th><th>What it does not show</th></tr></thead><tbody>
<tr><td><a href="https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-12">EU AI Act Art. 12</a></td><td>Each stamped agent message is logged with its hash, signer key id, check results and time in a log that shows edits.</td><td>What the model did internally, or events never stamped.</td></tr>
<tr><td><a href="https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-14">EU AI Act Art. 14(4)(d), (e)</a></td><td>Held calls wait for a signed answer from an approver key you list; a kill switch stops calls through your gateway; each decision is recorded.</td><td>That your oversight design is adequate.</td></tr>
<tr><td><a href="https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-19">EU AI Act Art. 19 and 26(6)</a></td><td>Receipts kept 7 years; an audit pack is a copy you hold that checks offline.</td><td>The content of your messages. You keep that.</td></tr>
<tr><td>GDPR Art. 5(1)(c), 17</td><td>Blind stamps send a digest, never the message, so erasing your copy removes the content.</td><td>That the digest and key id left in the append only log are anonymous. A regulator may treat them as personal data.</td></tr>
<tr><td>SOC 2 CC6.1, CC6.7, CC7.2, CC7.3, PI1.5</td><td>Key status checked at stamping; signatures checked; failed checks recorded; log proofs reveal an edit or removal between checkpoints.</td><td>Any attestation about us.</td></tr>
<tr><td>ISO 27001 A.8.15, ISO 42001 A.6.2.8</td><td>A signed, append only record of what an agent system sent and received.</td><td>Which life cycle phases you decide to log.</td></tr>
<tr><td>DORA Art. 9, 10, 17, 28</td><td>Integrity, anomaly records, incident timeline, and records that check offline if you leave a provider.</td><td>Your ICT risk framework.</td></tr>
</tbody></table>
<p>The page also covers NIST AI RMF, Colorado SB 26-189 and HIPAA 164.312(b). <a href="${page}">See every row, with official sources</a>, and try three of the controls in your browser.</p>

<h2>Dates that moved</h2>
<ul>
<li>The Digital Omnibus on AI (Regulation (EU) 2026/1744, in force 27 July 2026) moved the EU AI Act high risk duties to 2 December 2027 (Annex III) and 2 August 2028 (Annex I). Check the current text with the Commission's AI Act Service Desk.</li>
<li>Colorado repealed and replaced its AI Act with SB 26-189, signed 14 May 2026. It is narrower, centred on consumer notice, adverse outcome explanations within 30 days, human review on request and 3 years of records, per the <a href="https://leg.colorado.gov/bills/sb26-189">bill page</a>.</li>
</ul>

<h2>How this compares with other tools</h2>
<p>These tools solve neighbouring problems and most combine well with VERNOT. This is what each project says in its own public pages, as of 21 December 2026. We have not tested them.</p>
<ul>
<li><b>Logs and audit trails</b>: <a href="https://docs.datadoghq.com/account_management/audit_trail/">Datadog Audit Trail</a> and <a href="https://workos.com/docs/audit-logs">WorkOS Audit Logs</a> record your application and admin events. Their docs do not describe the records as signed or tamper evident.</li>
<li><b>Governance platforms</b>: <a href="https://www.credo.ai/">Credo AI</a> manages policy packs, risk assessments and a catalogue of AI systems. VERNOT does none of that; it records what agents did.</li>
<li><b>Agent receipts</b>: <a href="https://agentlair.dev">AgentLair</a> issues Ed25519 agent tokens and shows SCITT receipts. An <a href="https://datatracker.ietf.org/doc/html/draft-noa-scitt-ai-agent-receipt-01">IETF draft</a> (individual, -01, August 2026) profiles SCITT for agent action receipts, with Ed25519.</li>
<li><b>Undo</b>: <a href="https://www.rubrik.com/blog/company/26/11/agent-rewind-undo-agent-action-keep-everyones-work">Rubrik Agent Rewind</a>, in early access since 28 October 2026, undoes what an agent changed in Salesforce, Microsoft 365 and Google Workspace. VERNOT is not a backup product, and its soft undo covers supported writes only.</li>
<li><b>Transparency logs</b>: <a href="https://docs.sigstore.dev/logging/overview/">Sigstore Rekor</a> is a public append only log for software artifacts.</li>
</ul>
<p>What VERNOT combines in one record: ML-DSA-44 signatures, receipts that check offline with public keys and no account, content kept out of the log by default, and controls that act before a call runs. Where others are ahead: governance workflows, restoring data, and years in production. For a feature table of agent trust tools, see <a href="${SITE.cloud}/how-vernot-compares.html">How VERNOT compares</a>.</p>

<h2>Limits</h2>
<ul>
<li>VERNOT records what was stamped. It cannot show what an agent did that was never stamped, or why.</li>
<li>With blind stamps, Cloud holds digests only. Keeping the content for as long as a rule asks is your job.</li>
<li>Controls act only on calls routed through your gateway. Cloud does not stop an agent by itself.</li>
<li>The audit pack is part of Enterprise today.</li>
<li>Cipher &amp; Row has no SOC 2 report, no outside penetration test and no FIPS 140 validation of its own code. All three are listed on the trust page.</li>
</ul>
<p>Related: <a href="/blog/eu-ai-act-logging-agent-receipts.html">EU AI Act logging</a> and <a href="/blog/ai-agent-audit-pack-eu-ai-act-dora-soc-2-evidence.html">the audit pack</a>. Not legal advice.</p>
`,
},
];
