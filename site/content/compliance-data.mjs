// Compliance framework guides: one data list feeds vernot.dev/compliance/ (how to use the open protocol)
// and cipherandrow.com/compliance/ (what VERNOT Cloud adds). Rules, test enforced (test/compliance.nodetest.mjs):
//  - Each row "supports evidence for" a requirement. Never say VERNOT makes anyone compliant, certified or
//    guaranteed; a denial ("does not make a system HIPAA compliant") is fine.
//  - Every page lists what the customer still owns and links the official text.
//  - Cloud claims name only what docs/launch/LIVE-TODAY.md says is live (blind stamps, receipt log, 7 year lock,
//    hourly anchoring, KMS keys) or what the site gates behind its own switch (agent controls).
//  - Rules move: CHECKED is the day every row and date was last read against its source.
export const CHECKED = "17 December 2026";

// Protocol building blocks. `code` is a line range of content/code/compliance.mts, which runs (npx tsx).
export const BLOCKS = {
  setup: { name: "Keys and model provenance", code: "7-13", what: "Each agent, and each person who approves, gets an ML-DSA-44 key made on your machines. Receivers trust key records they already hold, never a key sent with a message. Provider, model and a hash of the system prompt are signed into every message (spec 12.9); the prompt text is never signed or kept." },
  trail: { name: "A redactable trail", code: "15-18", what: "Every tool call and result is a signed record chained to the one before. With <code>redactable: true</code>, values are signed as salted SHA-256 digests and kept beside the record, so they can be removed later." },
  approval: { name: "A signed human approval", code: "20-26", what: "The approver's own key signs a decision on one exact call (spec 12.10). The reason is kept only as an unsalted hash, so write reasons that are not short and guessable." },
  seal: { name: "Record the result and seal", code: "28-30", what: "The closing record means nothing can be added after it or cut from the end unnoticed." },
  verify: { name: "Check the whole trail", code: "32-38", what: "One call checks every signature, the order, that the approval came before the result, and that each record names its model." },
  share: { name: "Share without the data", code: "40-43", what: "<code>redactTrail</code> drops the values. An auditor, a partner or a court checks the copy offline and never sees the data." },
  prove: { name: "Prove one value later", code: "45-49", what: "Hand over one record's value and salt. It is checked against the digest signed at the time; a changed value fails." },
  erase: { name: "Erase a value", code: "51-55", what: "Delete the kept value and its salt. The trail still verifies, and the value cannot be recovered from the salted digest. Key ids, tool names and times stay, so keep personal data out of them." },
  stamp: { name: "Stamp with VERNOT Cloud (optional)", code: "57-64", what: "A third party times each record and keeps a receipt. Blind by default: only the key id, a 64 byte digest and the signature leave your machine. The example uses <code>required</code>, which holds each call until its receipt is back; use the timing from the settings above." },
  encrypt: { name: "Encrypt a private message", code: "66-73", what: "Hybrid X-Wing (X25519 plus ML-KEM-768) and AES-256-GCM, signed with ML-DSA-44, to one recipient." },
};

// Every guide runs the same core, so each code block has what it needs; `recipe` adds the extras it lists.
export const CORE = ["setup", "trail", "approval", "seal", "verify"];
export const stepsFor = f => Object.keys(BLOCKS).filter(k => CORE.includes(k) || f.recipe.includes(k));

// What VERNOT Cloud adds, in the same words on every page. `gate` names a cipherandrow SITE switch.
export const CLOUD = {
  stamps: { name: "Stamps from a third party", what: "Each record is timed by our clock when we first see it, not the agent's, and put in an append only Merkle log with ML-DSA signed checkpoints. Receipts check offline, without us." },
  blind: { name: "Blind stamping by default", what: "New accounts take blind stamps only: we receive a key id, a 64 byte digest and a signature, never the message.", href: "/custody.html" },
  retention: { name: "A 7 year lock", what: "Receipts sit in storage with a 7 year lock (no delete, no overwrite), copied every hour to AWS S3.", href: "/trust.html" },
  anchoring: { name: "Hourly anchoring", what: "Log checkpoints are anchored every hour to DigiCert and FreeTSA (RFC 3161), OpenTimestamps and Sigstore Rekor, so our own log can be checked against outside services.", gate: "anchoring" },
  registry: { name: "Key registry and revocation", what: "Agent keys are registered and revoked in one place, signed by a key held in AWS KMS. A revoked key stops verifying from the time of revocation, and earlier stamped records still check.", href: "/control-map.html" },
  pack: { name: "Audit pack", what: "Owners and admins download a date range of receipts as one zip: a summary PDF, the signed bundle and a control map, ready to hand to an auditor. On Enterprise." },
  controls: { name: "Agent controls", what: "Approvals before risky tools run, budgets, a kill switch and soft undo, enforced beside your agent and recorded as signed records. On every plan; Free covers 3 agents.", href: "/agent-controls/index.html", gate: "agentControls" },
  access: { name: "Roles and two factor sign in", what: "Owner, admin, billing and viewer roles, authenticator codes, and a fresh code for destructive steps." },
};

// Settings a team chooses. content/code/settings-check.mts checks the seal and blind columns against the SDK.
export const LEVELS = [
  { name: "ML-DSA-44", call: "createIdentity()", strength: "NIST category 2", seal: true, blind: true, note: "The default. Use it unless a rule or a buyer asks for more." },
  { name: "ML-DSA-44 plus Ed25519", call: "createIdentity({ hybrid: true })", strength: "Category 2 plus a classical signature, both checked", seal: true, blind: false, note: "For partners who still want a classical signature beside the post quantum one." },
  { name: "ML-DSA-65", call: 'createIdentity({ alg: "ML-DSA-65" })', strength: "NIST category 3", seal: false, blind: false, note: "Signs only. Keep a separate ML-DSA-44 key for encrypted messages." },
  { name: "ML-DSA-87", call: 'createIdentity({ alg: "ML-DSA-87" })', strength: "NIST category 5, the CNSA 2.0 signature level", seal: false, blind: false, note: "For records kept for decades. Signs only, and does not make the rest of your system CNSA 2.0 ready." },
];

// Names match the custody page (site/cipherandrow/content/custody.mjs); `policy` is the dashboard's stamp policy choice.
export const STAMP_MODES = [
  { name: "No stamps", what: "Nothing. You sign, keep and check trails yourself.", policy: "No account needed", fits: "Records nobody outside needs to trust." },
  { name: "Blind Witness", what: "A key id, a 64 byte digest and the signature, never the message.", policy: "Blind Witness only (default)", fits: "Almost everyone, and most private data." },
  { name: "Encrypted Relay", what: "An encrypted message, with its type, both key ids and the time in clear. We hold no key to open the text.", policy: "Blind Witness or full stamps", fits: "Encrypted messages between companies." },
  { name: "Full stamps", what: "The signed message. We check it and keep its hash and key ids, not the message.", policy: "Blind Witness or full stamps", fits: "Keys that cannot stamp blind: ML-DSA-65, ML-DSA-87 and hybrid." },
];

export const TIMINGS = [
  ["best_effort", "The default. Stamps run beside the agent."],
  ["required", "Each record waits for its receipt, and a failed stamp stops the action. For approvals and money."],
  ["ends", "Two stamps for the whole trail: the first record and the closing one, which chains to everything between."],
];

export const PROFILES = {
  privacy: { name: "Maximum privacy", why: "The least data leaves your network, and what you share can be redacted.", key: "ML-DSA-44", seal: "Encrypt every message that leaves your company", trail: "Redactable, with values kept in your own store", stamp: "Blind Witness only, on the trail. Encrypted messages are not stamped", timing: "<code>ends</code>: two stamps for each trail" },
  record: { name: "Strongest record", why: "Every action has a receipt before the next step, with a time from outside your systems.", key: "ML-DSA-44", seal: "Encrypt messages that carry personal or client data", trail: "Redactable wherever personal data appears", stamp: "Blind Witness", timing: "<code>required</code> on every action" },
  standard: { name: "Standard", why: "Full evidence with little added waiting.", key: "ML-DSA-44", seal: "Encrypt confidential messages between companies", trail: "Signed, and redactable where personal data appears", stamp: "Blind Witness", timing: "<code>best_effort</code>, the default" },
};
export const PROFILE_ROWS = [["key", "Signing key"], ["seal", "Encryption"], ["trail", "Trail"], ["stamp", "Stamps"], ["timing", "Stamp timing"]];

// The profile we suggest for each framework: privacy where the data is the risk, record where an examiner reads it.
export const PROFILE_OF = {
  "hipaa": "privacy", "fda-21-cfr-part-11": "record", "gdpr": "privacy", "ccpa": "privacy", "sec-17a-4-finra": "record", "sox": "record",
  "pci-dss": "privacy", "glba": "privacy", "nydfs-part-500": "record", "dora": "record", "eu-ai-act": "record", "colorado-ai-act": "standard",
  "iso-42001": "standard", "nist-ai-rmf": "standard", "soc-2": "standard", "iso-27001": "standard", "nis2": "standard",
  "cmmc-nist-800-171": "privacy", "legal-ediscovery": "privacy", "electronic-signatures": "record",
};
export const settingsTable = f => `<div class="scroll"><table><tbody>${PROFILE_ROWS.map(([k, l]) => `<tr><th scope="row">${l}</th><td>${(k === "seal" && f.seal) || PROFILES[PROFILE_OF[f.slug]][k]}</td></tr>`).join("")}</tbody></table></div>`;
// All three side by side, for "Choose your settings" on both sites. Stacks on phones (.req).
export const profilesTable = `<div class="scroll req"><table><thead><tr><th scope="col">Setting</th>${Object.values(PROFILES).map(p => `<th scope="col">${p.name}</th>`).join("")}</tr></thead><tbody>${PROFILE_ROWS.map(([k, l]) => `<tr><td><b>${l}</b></td>${Object.values(PROFILES).map(p => `<td data-l="${p.name}">${p[k]}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;

// Each framework. rows: [citation, what it asks, how the open protocol helps, what Cloud adds (keys of CLOUD) or null].
// recipe: extra BLOCKS beyond CORE. cloud: CLOUD keys that matter most. owns: what stays with the customer.
export const FRAMEWORKS = [
// ---------------- Healthcare ----------------
{
  slug: "hipaa", group: "Healthcare", name: "HIPAA", full: "HIPAA Security and Privacy Rules (45 CFR Parts 160 and 164)", region: "United States",
  who: "Covered entities (providers, health plans, clearinghouses) and their business associates that create, receive, keep or send electronic protected health information.",
  lede: "Agents now assemble prior authorization packets, update charts, schedule visits and answer patients. HIPAA asks you to know who touched protected health information, keep it unaltered, and send it safely.",
  rows: [
    ["§164.312(b) Audit controls", "Record and examine activity in systems that hold ePHI.", "Every tool call, result and handoff is a signed, chained record. A missing, reordered or edited record fails the check.", ["stamps", "retention"]],
    ["§164.312(c) Integrity", "Protect ePHI from improper change, and be able to show it was not changed.", "One changed byte and the signature fails. Redactable trails sign a digest of each value, so a kept value can be checked against it later.", ["stamps"]],
    ["§164.312(d) Person or entity authentication", "Confirm that a person or system is who it claims to be.", "Each agent and each approver signs with its own key, looked up in a registry you trust.", ["registry", "access"]],
    ["§164.312(e) Transmission security", "Guard ePHI sent over a network; encryption is addressable.", "Private messages can be encrypted to one recipient with hybrid post quantum encryption, on top of TLS.", null],
    ["§164.502(b) Minimum necessary", "Use and disclose only the PHI needed.", "Redactable trails keep PHI out of the signed record and out of any copy you share. Documents travel by reference, bound by hash.", ["blind"]],
    ["§164.308(a)(1)(ii)(D) Activity review", "Regularly review records of system activity.", "A trail can be checked in one call, offline, by your compliance team.", ["pack"]],
  ],
  recipe: ["encrypt", "share", "stamp"],
  cloud: ["blind", "stamps", "retention", "pack", "controls"],
  owns: [
    "Your risk analysis, policies, workforce training and breach notification.",
    "Business associate agreements with every vendor that handles PHI. If you need one from us, talk to us first. Either way, keep PHI out of anything VERNOT Cloud receives: use blind stamps and keep patient details out of agent ids, key names and metadata.",
    "Keeping the PHI itself, in your own systems, for as long as your rules require. VERNOT keeps proofs, not records.",
    "Clinical decisions, which stay with a licensed person.",
  ],
  notes: "HIPAA sets a 6 year retention for required documentation (§164.316(b)(2)), and does not set one for audit logs; many teams keep them 6 years to match. Receipts in VERNOT Cloud are kept at least 7.",
  faq: [
    ["Does VERNOT make an AI agent HIPAA compliant?", "No. No product does that on its own. VERNOT gives you signed, checkable evidence for audit controls, integrity and authentication. Your policies, risk analysis and agreements are what HIPAA judges."],
    ["Does VERNOT Cloud receive PHI?", "Not if you set it up as this guide says. A blind stamp sends a key id, a 64 byte digest and a signature, never the message. Keep PHI out of agent ids and metadata too, and if you need a business associate agreement, talk to us first."],
  ],
  sources: [["https://www.ecfr.gov/current/title-45/subtitle-A/subchapter-C/part-164/subpart-C", "45 CFR Part 164, Subpart C (Security Rule)"], ["https://www.ecfr.gov/current/title-45/subtitle-A/subchapter-C/part-164/subpart-E", "45 CFR Part 164, Subpart E (Privacy Rule)"], ["https://www.hhs.gov/hipaa/for-professionals/security/index.html", "HHS: the Security Rule"]],
  posts: ["audit-ai-agents-without-exposing-pii-phi", "ai-agents-healthcare-prior-authorization", "blind-stamping-only-a-fingerprint-leaves"],
},
{
  slug: "fda-21-cfr-part-11", group: "Healthcare", name: "FDA 21 CFR Part 11", full: "FDA 21 CFR Part 11: electronic records and electronic signatures", region: "United States",
  who: "Drug, biologic and device makers, CROs and labs whose electronic records an FDA rule requires, including records agents create or change in GxP work.",
  lede: "Agents are starting to draft batch records, triage deviations and compile submissions. Part 11 asks for secure, time stamped audit trails and signatures that stay linked to their records.",
  rows: [
    ["§11.10(e) Audit trails", "Secure, computer generated, time stamped audit trails of record creation, change and deletion, that never hide earlier entries, kept as long as the record.", "Each action is a signed record chained to the one before; an earlier entry cannot be edited or dropped without the check failing.", ["stamps", "retention"]],
    ["§11.10(c) Protection of records", "Records stay accurate and retrievable for their whole retention period.", "Signatures check offline, years later, with only public keys.", ["retention", "anchoring"]],
    ["§11.10(d), (g) Access and authority checks", "Only authorized people and systems act on records.", "A signed approval names who decided and which exact call it covers; delegation grants limit what a key may do.", ["registry", "access", "controls"]],
    ["§11.50 Signature manifestations", "A signed record shows the signer's printed name, the date and time, and the meaning (review, approval).", "A human approval carries the approver's key id (and an optional principal), the action, the decision and the time. Map the key id to the person's printed name in any view people read.", null],
    ["§11.70 Signature and record linking", "A signature cannot be cut off and copied to another record.", "An approval names the call record's hash as its target. Moved to another record, it fails.", null],
  ],
  recipe: ["stamp"],
  cloud: ["stamps", "retention", "anchoring", "pack"],
  owns: [
    "System validation (§11.10(a)), procedures and training.",
    "Whether a VERNOT approval counts as a Part 11 electronic signature. That depends on how each person signs in to use their key (§11.200), your letter to FDA (§11.100(c)) and your validation.",
    "The records themselves, in your validated systems.",
  ],
  notes: "Model provenance is useful here: it records which model and which system prompt produced a draft, without storing the prompt.",
  faq: [
    ["Is a VERNOT human approval a Part 11 electronic signature?", "It can carry what §11.50 and §11.70 ask for: who, when, what it means, and a link to one record that cannot be moved. Whether it counts as a Part 11 signature depends on your controls for the person's key and your validation."],
    ["Does VERNOT replace a validated system?", "No. It adds signed evidence beside the systems you validate."],
  ],
  sources: [["https://www.ecfr.gov/current/title-21/chapter-I/subchapter-A/part-11", "21 CFR Part 11"], ["https://www.fda.gov/regulatory-information/search-fda-guidance-documents/part-11-electronic-records-electronic-signatures-scope-and-application", "FDA guidance: Part 11 scope and application"]],
  posts: ["ai-agents-pharma-life-sciences-records", "human-approval-receipts-ai-agent-actions", "model-provenance-which-model-signed-ai-agent-messages"],
},
// ---------------- Privacy ----------------
{
  slug: "gdpr", group: "Privacy", name: "GDPR", full: "EU General Data Protection Regulation (Regulation (EU) 2016/679), and the UK GDPR", region: "European Union and United Kingdom",
  who: "Anyone processing personal data of people in the EU or UK, including through agents that read, decide on or send it.",
  lede: "Agents read inboxes, profiles and tickets full of personal data. GDPR asks you to keep less, protect what you keep, show who decided what, and erase on request. Proof and erasure pull in opposite ways; redactable trails are built for that.",
  rows: [
    ["Art. 5(1)(c) Data minimisation", "Keep only the personal data you need.", "Redactable trails sign salted digests, not the data. The values can be dropped while the proof stays.", ["blind"]],
    ["Art. 5(1)(f) and Art. 32 Integrity and security", "Protect personal data against change and loss, with measures such as encryption.", "Every message signed; private ones encrypted to one recipient.", ["stamps"]],
    ["Art. 5(2) Accountability", "Be able to show you comply.", "A sealed trail shows every action, its order and its approvals, and checks offline.", ["pack", "retention"]],
    ["Art. 17 Right to erasure", "Erase personal data on request.", "Delete a value and its salt. The trail still verifies, and the digest left cannot be tested against guesses.", null],
    ["Art. 22 Automated decisions", "A right not to be subject to decisions based solely on automated processing, with safeguards such as human intervention (Art. 22(3)). In the UK, Arts. 22A to 22D now apply.", "A signed approval shows which approver key signed off on that exact decision.", ["controls"]],
    ["Art. 25 Data protection by design", "Build data protection into the system from the start.", "Blind by default: only fingerprints need leave your systems.", ["blind"]],
  ],
  recipe: ["encrypt", "share", "erase", "prove", "stamp"],
  cloud: ["blind", "stamps", "retention", "pack", "controls"],
  owns: [
    "Your lawful basis, privacy notices, records of processing (Art. 30) and data protection impact assessments.",
    "Answering data subject requests across all your systems.",
    "Transfers: VERNOT Cloud runs in the United States. Our data processing agreement is part of the terms and covers every account; with blind stamps we receive no message content.",
  ],
  notes: "A salted digest of personal data can still count as personal data (pseudonymous) while you hold the salt. Once the value and salt are deleted, the value cannot be recovered from the digest; other fields such as key ids and times may still identify someone. Ask your DPO how your organisation treats it.",
  faq: [
    ["How can a tamper evident log respect the right to erasure?", "Sign digests, not data. With a redactable trail the personal data sits beside the signed record. Delete it and its salt, and the record still verifies with nothing personal left in it."],
    ["Does VERNOT Cloud store personal data?", "With blind stamps, no message content reaches us: a key id, a digest and a signature. Account details for your team are personal data and are covered in our privacy policy."],
  ],
  sources: [["https://eur-lex.europa.eu/eli/reg/2016/679/oj", "GDPR, Official Journal"], ["https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/", "ICO: UK GDPR guidance"]],
  posts: ["audit-ai-agents-without-exposing-pii-phi", "python-agent-frameworks-signed-trails", "custody-modes-what-vernot-cloud-sees"],
},
{
  slug: "ccpa", group: "Privacy", name: "CCPA and CPRA", full: "California Consumer Privacy Act, as amended by the CPRA, and the CPPA regulations", region: "California, United States",
  who: "Businesses covered by the CCPA that collect personal information of California residents, including through agents.",
  lede: "California adds security duties, deletion rights and, through the privacy agency's regulations, rules on automated decisionmaking technology, risk assessments and cybersecurity audits.",
  rows: [
    ["§1798.100(e) Reasonable security", "Reasonable security procedures for personal information.", "Signed messages, encryption for private ones, and trails that show any change.", ["stamps"]],
    ["§1798.105 Right to delete", "Delete personal information on request.", "Delete a kept value and its salt; the trail still verifies.", null],
    ["§1798.150 Breach liability", "Exposure for breaches of personal information that is not encrypted or redacted.", "Redactable trails and blind stamps keep personal information out of the evidence you share and send.", ["blind"]],
    ["CPPA regulations: automated decisionmaking technology", "Notice, access and opt out rights for significant decisions made with automated decisionmaking technology, phased in from 2027.", "Model provenance and signed approvals show which model acted and whether a person reviewed the decision.", ["controls"]],
    ["CPPA regulations: risk assessments and cybersecurity audits", "Document risky processing and, for some businesses, an annual cybersecurity audit.", "A sealed trail is evidence you can attach to both.", ["pack"]],
  ],
  recipe: ["encrypt", "erase", "share", "stamp"],
  cloud: ["blind", "stamps", "pack", "controls"],
  owns: ["Notices, opt outs, contracts with service providers and your risk assessments.", "Deciding which of your agent uses are significant decisions under the regulations."],
  notes: "The regulations phase in over several years. Check the agency's current dates for each part.",
  faq: [["Does VERNOT help with California's automated decisionmaking rules?", "It gives you the record: which model acted, on what, and whether a person approved it. The notices and opt outs are yours to run."]],
  sources: [["https://cppa.ca.gov/regulations/", "California Privacy Protection Agency: regulations"], ["https://oag.ca.gov/privacy/ccpa", "California Attorney General: CCPA"]],
  posts: ["model-provenance-which-model-signed-ai-agent-messages", "human-approval-receipts-ai-agent-actions"],
},
// ---------------- Finance ----------------
{
  slug: "sec-17a-4-finra", group: "Finance", name: "SEC 17a-4 and FINRA 4511", full: "SEC Rule 17a-4 and FINRA Rules 4511 and 3110: broker dealer records and supervision", region: "United States",
  who: "Broker dealers whose agents talk to customers, route orders or draft communications that must be kept and supervised.",
  lede: "Business communications must be kept, unaltered and retrievable, and supervised. When agents write them, you also need to show which agent wrote what, under which model, and who signed off.",
  rows: [
    ["17a-4(b)(4) Communications", "Keep business communications for 3 years, the first 2 easily accessible.", "Every agent message is signed, so its sender and content are provable for as long as you keep it.", ["retention"]],
    ["17a-4(f) Electronic records", "Keep electronic records either in non rewriteable form or with an audit trail that can recreate the original after any change or deletion.", "A sealed, chained trail shows that a change or deletion happened. Recreating the original stays with your archive.", ["stamps", "anchoring"]],
    ["FINRA 4511 Books and records", "Preserve required records, 6 years where no other period applies.", "Signatures check offline with public keys, for as long as you keep the record.", ["retention"]],
    ["FINRA 3110 Supervision", "Supervise associated persons and their communications.", "A signed approval shows which principal approved which agent output, before it went out.", ["controls"]],
  ],
  recipe: ["stamp"],
  cloud: ["stamps", "retention", "anchoring", "pack", "controls"],
  owns: [
    "Your books and records system. VERNOT Cloud keeps receipts, not the communications, so it is not your 17a-4 recordkeeper and does not give a third party undertaking.",
    "Supervisory procedures, review and FINRA filings.",
  ],
  notes: "FINRA has said its rules apply to generative AI the same as any other tool (Regulatory Notice 24-09). Receipts are kept at least 7 years, but a receipt is a proof about a record, not the record.",
  faq: [["Can VERNOT Cloud be our 17a-4 archive?", "No. It keeps receipts that prove what was sent and when, not the messages themselves. Keep the messages in your archive; VERNOT makes them provable."]],
  sources: [["https://www.ecfr.gov/current/title-17/section-240.17a-4", "17 CFR 240.17a-4"], ["https://www.finra.org/rules-guidance/rulebooks/finra-rules/4511", "FINRA Rule 4511"], ["https://www.finra.org/rules-guidance/notices/24-09", "FINRA Regulatory Notice 24-09"]],
  posts: ["ai-agents-treasury-trading", "keep-agent-receipts-longer-than-7-years", "non-repudiation-for-ai-agents"],
},
{
  slug: "sox", group: "Finance", name: "SOX", full: "Sarbanes Oxley Act: internal control over financial reporting (§302, §404) and record integrity (§802)", region: "United States",
  who: "US public companies, and their auditors, where agents prepare journal entries, reconcile accounts, approve invoices or run steps of the close.",
  lede: "When an agent posts an entry or approves a payment, the control still has to be evidenced: who did it, who approved it, that duties were separate, and that nothing changed afterward.",
  rows: [
    ["§404 Internal control over financial reporting", "Management assesses, and auditors test, controls over financial reporting.", "Each control step an agent performs is a signed record; each review is a signed approval of that exact step.", ["pack"]],
    ["Segregation of duties", "The person or agent that prepares is not the one that approves.", "Preparer and approver sign with different keys, and the approval is bound to the request it answers.", ["controls", "registry"]],
    ["§802 and 18 U.S.C. §1519 Record integrity", "Do not alter, destroy or falsify records (§802); auditors keep workpapers 7 years (18 U.S.C. §1520).", "Changes and gaps fail the check. Receipts, which prove records but are not the records, are locked 7 years.", ["stamps", "retention"]],
    ["IT general controls: access and change", "Show who could act, and when access changed.", "The key registry and revocation log show which keys were valid at the time of each record.", ["registry", "access"]],
  ],
  recipe: ["share", "stamp"],
  cloud: ["stamps", "retention", "registry", "pack", "controls"],
  owns: ["Control design, testing and the assessment.", "What your auditor accepts as evidence. Hand them the audit pack and the public keys, and let them check it themselves."],
  notes: "",
  faq: [["Will auditors accept VERNOT records?", "That is their call. What they get is evidence they can check without trusting you or us: signatures, receipts and log proofs, verifiable offline."]],
  sources: [["https://www.law.cornell.edu/uscode/text/15/7262", "15 U.S.C. §7262 (SOX §404)"], ["https://www.law.cornell.edu/uscode/text/18/1519", "18 U.S.C. §1519"], ["https://pcaobus.org/oversight/standards/auditing-standards/details/AS2201", "PCAOB AS 2201"]],
  posts: ["ai-agents-banking-payment-approval", "human-approval-receipts-ai-agent-actions", "ai-agents-hr-payroll-change-requests"],
},
{
  slug: "pci-dss", group: "Finance", name: "PCI DSS", full: "PCI DSS v4.0.1: the Payment Card Industry Data Security Standard", region: "Worldwide",
  who: "Merchants and service providers that store, process or send cardholder data, including agents that take payments or touch payment flows.",
  lede: "Agents that buy, refund or take payments sit near cardholder data. The safest design keeps card numbers out of agent messages entirely and signs everything around the payment.",
  rows: [
    ["Req. 3 Protect stored account data", "Render stored card numbers unreadable; hashes of PAN must be keyed.", "Do not put card numbers in agent messages. Use tokens. A salted digest is not the keyed hash Req. 3.5.1.1 asks for, so do not rely on it for PAN.", null],
    ["Req. 4 Strong cryptography in transit", "Protect cardholder data with strong cryptography over open networks.", "Private messages can be encrypted to one recipient, on top of TLS.", null],
    ["Req. 8 Identify and authenticate", "Each user and system has a unique id.", "One key per agent; signatures name the key.", ["registry", "access"]],
    ["Req. 10 Log and monitor", "Audit logs of access and actions, protected from change; keep 12 months, 3 immediately available.", "Signed, chained trails show any change or gap.", ["stamps", "retention"]],
  ],
  recipe: ["encrypt", "stamp"],
  cloud: ["blind", "stamps", "retention"],
  owns: ["Your cardholder data environment, scope and assessment.", "Tokenization. VERNOT Cloud is not a PCI assessed service provider; with blind stamps it never receives cardholder data, so keep it that way."],
  notes: "For agent payments, VERNOT has draft bindings for the main agent payment protocols (AP2, UCP, ACP and x402) that sign mandates and checkouts without card data.",
  faq: [["Should card numbers go in a VERNOT message?", "No. Send tokens or references. Sign the order, the mandate and the approval; leave the card number to your payment provider."]],
  sources: [["https://www.pcisecuritystandards.org/document_library/", "PCI SSC document library"]],
  posts: ["vernot-for-agent-payments", "ap2-mandate-receipts", "x402-signed-agent-requests"],
},
{
  slug: "glba", group: "Finance", name: "GLBA Safeguards Rule", full: "FTC Safeguards Rule under the Gramm Leach Bliley Act (16 CFR Part 314)", region: "United States",
  who: "Non bank financial institutions under FTC jurisdiction: lenders, brokers, tax preparers, auto dealers and fintechs, and their agents.",
  lede: "The Safeguards Rule asks for encryption, logging of user activity and oversight of service providers. Agents that read customer files count as users.",
  rows: [
    ["§314.4(c)(1) Access controls", "Limit who can see customer information.", "Each agent acts under its own key, and delegation grants limit what it may do.", ["registry", "access"]],
    ["§314.4(c)(3) Encryption", "Encrypt customer information in transit and at rest.", "Private agent messages encrypted to one recipient.", null],
    ["§314.4(c)(8) Activity logging", "Monitor and log the activity of authorized users.", "Every agent action is a signed, chained record.", ["stamps", "retention"]],
    ["§314.4(f) Service providers", "Oversee service providers that touch customer information.", "Blind stamps mean the stamping service never touches customer information.", ["blind"]],
  ],
  recipe: ["encrypt", "stamp"],
  cloud: ["blind", "stamps", "retention", "pack"],
  owns: ["Your written security program, qualified individual and risk assessment.", "Breach notice to the FTC where the rule requires it."],
  notes: "",
  faq: [["Is an AI agent an authorized user under the Safeguards Rule?", "Treat it as one. Give it its own key, log what it does, and limit what it may reach."]],
  sources: [["https://www.ecfr.gov/current/title-16/chapter-I/subchapter-C/part-314", "16 CFR Part 314"], ["https://www.ftc.gov/business-guidance/resources/ftc-safeguards-rule-what-your-business-needs-know", "FTC: what your business needs to know"]],
  posts: ["ai-agents-fraud-aml-handoffs", "delegation-grants-signed-limits-for-agents"],
},
{
  slug: "nydfs-part-500", group: "Finance", name: "NYDFS Part 500", full: "New York DFS Cybersecurity Regulation (23 NYCRR Part 500)", region: "New York, United States",
  who: "Banks, insurers and other entities licensed by the New York Department of Financial Services.",
  lede: "Part 500 asks for audit trails that can rebuild material financial transactions, access limits, multi factor authentication and encryption of nonpublic information.",
  rows: [
    ["§500.6 Audit trail", "Audit trails that can reconstruct material financial transactions (kept 5 years) and detect cybersecurity events (kept 3 years).", "A sealed trail rebuilds what each agent did, in order, with its approvals.", ["stamps", "retention"]],
    ["§500.7 Access privileges", "Limit access and review it.", "One key per agent, delegation grants with limits and expiry, and revocation: a revoked key stops verifying from the time of revocation.", ["registry", "controls"]],
    ["§500.12 Multi factor authentication", "MFA for every individual accessing any information system (since 1 November 2025).", "Approvers' keys can live behind your own MFA or hardware.", ["access"]],
    ["§500.15 Encryption", "Encrypt nonpublic information in transit and at rest.", "Private messages encrypted to one recipient.", null],
  ],
  recipe: ["encrypt", "stamp"],
  cloud: ["stamps", "retention", "registry", "pack", "controls"],
  owns: ["Your CISO, program, risk assessment and annual certification.", "Third party service provider policy (§500.11)."],
  notes: "",
  faq: [["How long does VERNOT Cloud keep receipts?", "At least 7 years, under a storage lock, longer than §500.6's 5 years."]],
  sources: [["https://www.dfs.ny.gov/industry_guidance/cybersecurity", "NYDFS: cybersecurity resource center"]],
  posts: ["ai-agents-banking-payment-approval", "keep-agent-receipts-longer-than-7-years"],
},
{
  slug: "dora", group: "Finance", name: "DORA", full: "EU Digital Operational Resilience Act (Regulation (EU) 2022/2554)", region: "European Union",
  who: "EU banks, insurers, investment firms, payment and crypto asset firms, and their critical ICT providers.",
  lede: "DORA asks financial entities to protect the integrity of ICT systems, detect anomalies, manage incidents and manage third party ICT risk. Agents are ICT, and so are the services they call.",
  rows: [
    ["Art. 9 Protection and prevention", "Keep data and systems intact and authentic; use encryption and strong authentication.", "Signed, recipient bound messages; private ones encrypted.", ["registry"]],
    ["Art. 10 Detection", "Detect anomalous activity promptly.", "Refused messages (bad signature, replay, wrong recipient) are clear signals.", ["controls"]],
    ["Art. 17 ICT incident management", "Record and investigate incidents.", "A sealed trail rebuilds what agents did before and during an incident.", ["stamps", "pack"]],
    ["Art. 28 ICT third party risk", "Manage risk from ICT providers.", "Blind stamps limit what a provider ever sees; receipts check without trusting the provider.", ["blind", "anchoring"]],
  ],
  recipe: ["encrypt", "stamp"],
  cloud: ["blind", "stamps", "anchoring", "pack"],
  owns: ["Your ICT risk framework, register of information and incident reporting.", "Contract terms DORA requires with ICT providers (Art. 30). Ask us for our draft terms."],
  notes: "",
  faq: [["Is VERNOT Cloud a critical ICT third party provider?", "No such designation applies to us. Treat us as an ICT provider in your register; blind stamping keeps what we see to fingerprints."]],
  sources: [["https://eur-lex.europa.eu/eli/reg/2022/2554/oj", "DORA, Official Journal"]],
  posts: ["ai-agent-audit-pack-eu-ai-act-dora-soc-2-evidence"],
},
// ---------------- AI rules ----------------
{
  slug: "eu-ai-act", group: "AI rules", name: "EU AI Act", full: "EU Artificial Intelligence Act (Regulation (EU) 2024/1689), as amended by the AI Omnibus (Regulation (EU) 2026/1744)", region: "European Union",
  who: "Providers and deployers of AI systems placed on the EU market, with the heaviest duties for high risk systems (credit, hiring, insurance, essential services and others).",
  lede: "High risk systems must log events automatically, keep those logs, and allow human oversight. The AI Omnibus moved high risk duties for Annex III systems to 2 December 2027; logging is cheaper to build in now than to bolt on later.",
  rows: [
    ["Art. 12 Record keeping", "High risk systems automatically log events over their lifetime.", "The trail logs every call, result and handoff as it happens, signed and chained.", ["stamps"]],
    ["Art. 19 and Art. 26(6) Keeping logs", "Providers and deployers keep the logs at least 6 months.", "Logs check offline for as long as you keep them.", ["retention"]],
    ["Art. 14 Human oversight", "People can oversee, override and stop the system.", "Signed approvals show a person reviewed a decision; a refused or held call is on the record too.", ["controls"]],
    ["Art. 13 Transparency to deployers", "Deployers can understand and use the output properly.", "Model provenance shows which model, and a hash of which system prompt, produced each message.", null],
    ["Art. 73 Serious incidents", "Report serious incidents and investigate them.", "A sealed trail rebuilds what happened, in order.", ["pack"]],
  ],
  recipe: ["stamp"],
  cloud: ["stamps", "retention", "pack", "controls"],
  owns: ["Classifying your system, conformity assessment, risk management and data governance.", "What your logs must contain for your use case, and the notices to people affected."],
  notes: "Signed model provenance is not a watermark of generated content (Art. 50(2)); it records which model produced a message between systems.",
  faq: [["When do the high risk rules apply?", "After the AI Omnibus, high risk duties for Annex III systems apply from 2 December 2027, and for AI in regulated products from 2 August 2028. Check the Official Journal for your case."], ["Does VERNOT meet Article 12?", "It gives you automatic, signed, tamper evident logs. Whether they record the events Art. 12(2) requires for your system is part of your conformity assessment."]],
  sources: [["https://eur-lex.europa.eu/eli/reg/2024/1689/oj", "EU AI Act, Official Journal"]],
  posts: ["eu-ai-act-logging-agent-receipts", "ai-agent-audit-pack-eu-ai-act-dora-soc-2-evidence", "model-provenance-which-model-signed-ai-agent-messages"],
},
{
  slug: "colorado-ai-act", group: "AI rules", name: "Colorado AI law", full: "Colorado's AI law: SB 24-205, repealed and replaced by SB 26-189 (automated decisionmaking technology in consequential decisions)", region: "Colorado, United States",
  who: "Businesses that use automated decisionmaking technology in consequential decisions about Colorado residents: jobs, lending, housing, insurance, education, health care, legal and government services.",
  lede: "Notice, an explanation of adverse decisions, and human review each need a record of what the system did.",
  rows: [
    ["Notice", "Tell people when automated decisionmaking technology is used in a consequential decision.", "Model provenance records, per message, which model was used.", null],
    ["Explanation of adverse decisions", "Explain the principal reasons for an adverse decision.", "A sealed trail shows the inputs (as digests or values), steps and output behind a decision.", ["stamps"]],
    ["Correction and human review", "Let people correct data and ask for human review.", "A signed approval shows which approver key signed off on the decision, and when.", ["controls"]],
  ],
  recipe: ["stamp"],
  cloud: ["stamps", "retention", "controls"],
  owns: ["Deciding which decisions are consequential, the notices and the review process.", "Tracking the law: attorney general rules were still being written when we last checked."],
  notes: "Older guides cite 1 February or 30 June 2026 dates; those belong to the repealed 2024 law.",
  faq: [["Is the Colorado AI Act still in force?", "No. SB 26-189, signed 14 May 2026, repealed and replaced it with a narrower law built on notice, explanation and human review, for decisions from 1 January 2027."]],
  sources: [["https://leg.colorado.gov/bills/sb26-189", "Colorado General Assembly: SB 26-189"]],
  posts: ["human-approval-receipts-ai-agent-actions", "ai-agents-hr-payroll-change-requests"],
},
{
  slug: "iso-42001", group: "AI rules", name: "ISO/IEC 42001", full: "ISO/IEC 42001:2023, AI management systems", region: "Worldwide",
  who: "Organisations building or using AI that want a certifiable AI management system.",
  lede: "42001 asks you to run AI under a management system: roles, risk, lifecycle controls and records. Agents need event logs and clear accountability for each action.",
  rows: [
    ["Annex A.6.2.8 Event logs", "Decide when AI systems record event logs, and keep them.", "Signed, chained trails for every agent run.", ["stamps", "retention"]],
    ["Annex A.9 Responsible use", "Use AI systems as intended, with human oversight where needed.", "Signed approvals and delegation grants show who allowed what.", ["controls"]],
    ["Annex A.10 Third parties", "Manage suppliers and customers in the AI lifecycle.", "Signed handoffs between companies' agents show who said what to whom.", null],
    ["Clause 9 Performance evaluation", "Monitor, measure and audit the system.", "Trails check in one call; the audit pack bundles a date range.", ["pack"]],
  ],
  recipe: ["stamp"],
  cloud: ["stamps", "retention", "pack", "controls"],
  owns: ["Your AI policy, risk and impact assessments, and the certification audit."],
  notes: "",
  faq: [["Is VERNOT ISO 42001 certified?", "No. Certification is for an organisation's management system. VERNOT gives you records your own system can use."]],
  sources: [["https://www.iso.org/standard/42001", "ISO/IEC 42001:2023"]],
  posts: ["model-provenance-which-model-signed-ai-agent-messages", "ai-agent-observability-logs-dispute-signed-receipts"],
},
{
  slug: "nist-ai-rmf", group: "AI rules", name: "NIST AI RMF", full: "NIST AI Risk Management Framework (AI 100-1) and the Generative AI Profile (AI 600-1)", region: "United States (voluntary)",
  who: "Any organisation that wants a common way to govern, map, measure and manage AI risk; often asked for in US federal and enterprise procurement.",
  lede: "The framework is voluntary, but buyers ask for it. Its Generative AI Profile calls out provenance and information integrity, which is what signed agent records give you.",
  rows: [
    ["GOVERN", "Accountability: who is responsible for what the system does.", "Every action is signed by a key tied to an agent and an owner.", ["registry"]],
    ["MEASURE", "Track how the system behaves in use.", "Trails record every call and result, with refusals.", ["stamps"]],
    ["MANAGE", "Respond to and recover from incidents.", "A sealed trail rebuilds an incident; revocation stops a compromised key.", ["controls", "registry"]],
    ["AI 600-1: provenance and information integrity", "Know where content came from and that it was not changed.", "Model provenance and signatures on every message.", null],
  ],
  recipe: ["stamp"],
  cloud: ["stamps", "registry", "pack"],
  owns: ["Your profile, risk tolerances and governance."],
  notes: "",
  faq: [["Is the NIST AI RMF mandatory?", "No, it is voluntary. Many buyers and agencies ask for it."]],
  sources: [["https://www.nist.gov/itl/ai-risk-management-framework", "NIST AI RMF"], ["https://doi.org/10.6028/NIST.AI.600-1", "NIST AI 600-1"]],
  posts: ["model-provenance-which-model-signed-ai-agent-messages", "in-toto-provenance-signed-agent-messages"],
},
// ---------------- Security frameworks ----------------
{
  slug: "soc-2", group: "Security frameworks", name: "SOC 2", full: "SOC 2: AICPA Trust Services Criteria", region: "Worldwide (US standard)",
  who: "Service companies whose customers ask for a SOC 2 report, including AI products whose agents act for customers.",
  lede: "Your auditor tests whether your controls work. Agents add new things to evidence: what each one did, who approved it, and that the logs were not edited.",
  rows: [
    ["CC6.1 Logical access", "Restrict access to systems and data.", "One key per agent; delegation grants with scope and expiry.", ["registry", "access"]],
    ["CC6.7 Transmission", "Protect data moving between systems.", "Signed and, where needed, encrypted messages.", null],
    ["CC7.2 and CC7.3 Monitoring and evaluating events", "Detect and evaluate anomalies and security events.", "Refusals (bad signature, replay, wrong recipient) and trails to investigate them.", ["controls"]],
    ["PI1.5 Stored output", "Stored output stays complete and accurate.", "Sealed trails show any cut, edit or gap.", ["stamps", "retention"]],
  ],
  recipe: ["stamp"],
  cloud: ["stamps", "retention", "pack", "controls"],
  owns: ["Your controls, policies and the audit itself."],
  notes: "VERNOT Cloud itself has no SOC 2 report yet. Our control map shows each control and the code behind it.",
  faq: [["Does VERNOT Cloud have a SOC 2 report?", "Not yet. Our control map lists every control, whether it is live, and the code that runs it."]],
  sources: [["https://www.aicpa-cima.com/topic/audit-assurance/audit-and-assurance-greater-than-soc-2", "AICPA: SOC 2"]],
  posts: ["ai-agent-audit-pack-eu-ai-act-dora-soc-2-evidence", "security-control-map-every-claim-linked-to-code"],
},
{
  slug: "iso-27001", group: "Security frameworks", name: "ISO/IEC 27001", full: "ISO/IEC 27001:2022, information security management", region: "Worldwide",
  who: "Organisations certified to ISO 27001, or working toward it, that now run agents inside their scope.",
  lede: "Agents fall inside your ISMS scope like any other system. Several Annex A controls map straight to signed agent records.",
  rows: [
    ["A.8.15 Logging", "Produce, keep, protect and analyse logs.", "Signed, chained trails; tampering shows.", ["stamps", "retention"]],
    ["A.8.17 Clock synchronisation", "Use reliable time.", "An agent's own clock is its word. A stamp adds a time from a third party.", ["stamps", "anchoring"]],
    ["A.8.24 Use of cryptography", "Define and use cryptography properly.", "ML-DSA (NIST FIPS 204) signatures, and ML-KEM (FIPS 203) combined with X25519 in X-Wing for encryption.", null],
    ["A.5.33 Protection of records", "Protect records from loss, change and unauthorised access.", "Records check offline for years.", ["retention"]],
    ["A.5.23 Cloud services", "Manage the security of cloud services you use.", "Blind stamps limit what a cloud service sees.", ["blind"]],
  ],
  recipe: ["encrypt", "stamp"],
  cloud: ["blind", "stamps", "anchoring", "retention"],
  owns: ["Your ISMS, statement of applicability and certification audit."],
  notes: "VERNOT Cloud is not ISO 27001 certified.",
  faq: [["Is VERNOT Cloud ISO 27001 certified?", "No. See the trust center for what we have done and not done."]],
  sources: [["https://www.iso.org/standard/27001", "ISO/IEC 27001:2022"]],
  posts: ["what-a-vernot-stamp-proves-and-what-it-does-not", "receipt-log-anchored-hourly-outside-timestamps"],
},
{
  slug: "nis2", group: "Security frameworks", name: "NIS2", full: "EU NIS2 Directive (Directive (EU) 2022/2555)", region: "European Union",
  who: "Essential and important entities in the EU (energy, transport, health, digital infrastructure, ICT services and more), under national laws that transpose NIS2.",
  lede: "NIS2 asks for risk measures including supply chain security, cryptography policies, access control and MFA, plus fast incident reporting.",
  rows: [
    ["Art. 21(2)(d) Supply chain security", "Secure relations with suppliers and service providers.", "Signed handoffs between companies' agents; receipts check without trusting the other side.", ["anchoring"]],
    ["Art. 21(2)(h) Cryptography", "Policies on cryptography and encryption.", "ML-DSA (FIPS 204) signatures, and ML-KEM (FIPS 203) combined with X25519 in X-Wing for encryption.", null],
    ["Art. 21(2)(i), (j) Access control and MFA", "Control access; use MFA where appropriate.", "One key per agent; approvers behind your own MFA.", ["registry", "access"]],
    ["Art. 23 Reporting", "Report significant incidents quickly, with details.", "A sealed trail rebuilds what agents did.", ["pack"]],
  ],
  recipe: ["encrypt", "stamp"],
  cloud: ["stamps", "anchoring", "registry", "pack"],
  owns: ["Your national registration, risk measures and reporting."],
  notes: "Each EU country writes its own NIS2 law; check yours.",
  faq: [["Does NIS2 mention AI agents?", "Not by name. Agents are part of your network and information systems, so its risk measures apply to them."]],
  sources: [["https://eur-lex.europa.eu/eli/dir/2022/2555/oj", "NIS2, Official Journal"]],
  posts: ["harvest-now-decrypt-later-ai-agents", "spiffe-mtls-signed-agent-messages"],
},
// ---------------- Government ----------------
{
  slug: "cmmc-nist-800-171", group: "Government", name: "CMMC and NIST 800-171", full: "CMMC 2.0 and NIST SP 800-171: protecting Controlled Unclassified Information", region: "United States (defense contractors)",
  who: "Defense contractors and subcontractors that handle Controlled Unclassified Information (CUI) or Federal Contract Information.",
  lede: "800-171's audit and identification controls fit signed agent records well. Its cryptography control does not fit VERNOT today, and this page says so plainly.",
  rows: [
    ["3.3.1 and 3.3.2 Audit records", "Create and keep audit records, and trace actions to users.", "Every agent action signed by its own key, in a chained trail.", ["stamps", "retention"]],
    ["3.3.8 Protect audit information", "Protect audit logs from change and deletion.", "Edits and gaps fail the check.", ["retention", "anchoring"]],
    ["3.5 Identification and authentication", "Identify and authenticate users and devices.", "Keys per agent, revocable.", ["registry", "access"]],
    ["3.13.11 FIPS validated cryptography", "Use FIPS validated cryptography to protect CUI.", "VERNOT's code is not FIPS 140-3 validated. Do not use VERNOT encryption to protect CUI; use it for signed evidence beside your validated stack.", null],
  ],
  seal: "Use your FIPS validated encryption for CUI. Do not use VERNOT encryption for it", // overrides the profile
  recipe: ["stamp"],
  cloud: ["blind", "stamps", "retention", "anchoring"],
  owns: ["Your system security plan, assessment and CMMC level.", "Keeping CUI out of VERNOT Cloud: it is not FedRAMP authorized. Blind stamps send no content; keep CUI out of ids and metadata too."],
  notes: "VERNOT signs with ML-DSA-44 and encrypts with ML-KEM-768; CNSA 2.0 for national security systems asks for ML-DSA-87 and ML-KEM-1024. Optional ML-DSA-87 keys exist for signing.",
  faq: [["Can we use VERNOT on CUI?", "For signatures and audit evidence beside your validated systems, yes, with blind stamps and no CUI in ids or metadata. Not as the encryption that protects CUI: it is not FIPS validated, and VERNOT Cloud is not FedRAMP authorized."]],
  sources: [["https://csrc.nist.gov/pubs/sp/800/171/r2/upd1/final", "NIST SP 800-171 Rev. 2"], ["https://dodcio.defense.gov/CMMC/", "DoD CIO: CMMC"]],
  posts: ["ai-agents-defense-contractors-post-quantum", "nsa-post-quantum-advisory-ai-agents", "ml-dsa-44-vs-65-vs-87"],
},
// ---------------- Legal ----------------
{
  slug: "legal-ediscovery", group: "Legal", name: "Legal: evidence and e-discovery", full: "Agents in legal work: Federal Rules of Evidence 901 and 902, FRCP 37(e), and ABA Model Rules", region: "United States",
  who: "Law firms, legal departments and legal tech companies whose agents review documents, draft, redline or handle matter records.",
  lede: "Legal agents need three things: records that authenticate in court, confidentiality that keeps privilege intact, and a trail showing a lawyer supervised the work.",
  rows: [
    ["FRE 901(b)(9) and 902(13) Records from a process", "Authenticate a record by showing the process produces an accurate result; 902(13) needs a certification from a qualified person.", "Signatures and a sealed trail show exactly what each agent produced, checkable by the other side.", ["stamps"]],
    ["FRE 902(14) Data identified by hash", "Self authenticate copied data by hash, with a certification from a qualified person and notice under 902(11).", "Every record carries a SHA-256 hash; receipts and log proofs add a third party's time.", ["stamps", "anchoring"]],
    ["FRCP 37(e) Preserving ESI", "Take reasonable steps to preserve electronically stored information.", "Sealed trails show nothing was cut. Receipts are locked 7 years; keep the records themselves in your own preservation system.", ["retention"]],
    ["ABA Model Rule 1.6(c) Confidentiality", "Reasonable efforts against unauthorised disclosure.", "Blind stamps and redactable trails keep client content inside your systems.", ["blind"]],
    ["ABA Model Rules 5.1 and 5.3, Formal Opinion 512 Supervision", "Lawyers supervise the AI tools and people they use.", "A signed approval shows which lawyer reviewed which output.", ["controls"]],
  ],
  recipe: ["encrypt", "share", "prove", "stamp"],
  cloud: ["blind", "stamps", "retention", "anchoring", "controls"],
  owns: ["Judgment about admissibility, privilege and ethics in your jurisdiction.", "Your engagement terms with clients about AI use."],
  notes: "VERNOT is not legal advice. A signed agent message does not replace how your contracts are executed.",
  faq: [["Does sending a stamp to VERNOT Cloud risk privilege?", "With blind stamps we receive a key id, a digest and a signature, never the content, so nothing privileged reaches us. Ask your ethics counsel how your jurisdiction views it."], ["Will a VERNOT trail be admissible?", "Courts decide. A trail gives a qualified person the facts to certify under Rules 902(13) and 902(14): a hash for every record, signatures, and a third party time."]],
  sources: [["https://www.law.cornell.edu/rules/fre/rule_902", "Federal Rule of Evidence 902"], ["https://www.law.cornell.edu/rules/frcp/rule_37", "FRCP 37"], ["https://www.americanbar.org/content/dam/aba/administrative/professional_responsibility/ethics-opinions/aba-formal-opinion-512.pdf", "ABA Formal Opinion 512"]],
  posts: ["aba-formal-opinion-512-ai-review-record", "ai-generated-evidence-in-court", "ai-agents-legal-compliance-audit-trail"],
},
{
  slug: "electronic-signatures", group: "Legal", name: "ESIGN, UETA and eIDAS", full: "Electronic signatures and agreements made by agents: the US ESIGN Act and UETA, and EU eIDAS (Regulation (EU) No 910/2014)", region: "United States and European Union",
  who: "Companies whose agents make offers, accept terms or sign agreements with other companies.",
  lede: "US law already accepts that a contract can be formed by an electronic agent. In a dispute the question is attribution: whose agent agreed to what, and under whose authority.",
  rows: [
    ["ESIGN, 15 U.S.C. §7001(h) Electronic agents", "A contract is not denied effect only because an electronic agent helped form it, if the agent's act is legally attributable to the person to be bound.", "Each message is signed by the agent's own key, and a delegation grant names who it acts for and its limits.", ["registry"]],
    ["UETA §9 Attribution", "An electronic record is attributable to a person if it was that person's act, which may be shown in any manner, including a security procedure.", "Signatures, grants and signed approvals show which key acted and who allowed it.", ["registry", "stamps"]],
    ["UETA §14 Automated transaction", "Electronic agents can form a contract even if no person reviewed the terms.", "Each side signs its own messages. Your sealed trail shows what your agent sent and accepted, and in what order. Keep the other side's signed message with it.", ["stamps"]],
    ["eIDAS Art. 26 and Art. 36 Advanced signatures and seals", "Uniquely linked to the signer or creator, able to identify them, made with a key under their control (sole control for a signature), and able to show any later change.", "One changed byte and the signature fails, and the key stays on the signer's machine.", ["registry"]],
  ],
  recipe: ["stamp"],
  cloud: ["stamps", "registry", "retention", "anchoring", "controls"],
  owns: ["Whether your agent had the authority to bind you, and the terms both sides agreed to.", "Consumer disclosures and consent under ESIGN §7001(c), and any document the law keeps out of electronic form.", "A qualified signature or seal, where EU or national law asks for one. VERNOT is not a qualified trust service."],
  notes: "UETA is adopted state by state, so check the version in your state.",
  faq: [["Is a VERNOT signature a qualified electronic signature under eIDAS?", "No. That needs a qualified certificate and a qualified signature creation device. A VERNOT signature can support an argument for an advanced signature or seal; your counsel decides."], ["Can two agents form a contract?", "ESIGN and UETA say a contract is not refused only because electronic agents formed it. Whether yours binds you depends on authority, terms and local law. VERNOT keeps the proof of who agreed to what."]],
  sources: [["https://www.law.cornell.edu/uscode/text/15/7001", "15 U.S.C. §7001 (ESIGN)"], ["https://www.uniformlaws.org/committees/community-home?CommunityKey=2c04b76c-2b7d-4399-977e-d5876ba7e034", "Uniform Law Commission: UETA"], ["https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32014R0910", "Regulation (EU) No 910/2014 (eIDAS)"]],
  posts: ["human-approval-receipts-ai-agent-actions"], checked: "27 December 2026",
},
];

export const GROUPS = [...new Set(FRAMEWORKS.map(f => f.group))];

// Words the guides must never use about VERNOT itself. A denial ("does not make ... compliant") is allowed.
export const BANNED = [/\b(?:VERNOT(?: Cloud)?|this guide|it) (?:makes?|keeps?) (?:you|your \w+|a system|agents?) (?:\w+ )?(?:compliant|certified)\b/i,
  /\bguarantee[sd]? (?:compliance|you)\b/i, /\b(?:HIPAA|GDPR|SOC ?2|PCI|ISO \d+|CMMC|FedRAMP)[ -](?:compliant|certified|approved)\b/i];
