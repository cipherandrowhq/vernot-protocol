// Posts for industries outside the featured four (Jack, 6 Dec 2026). Linked quietly from the
// "More industries" list on use-cases.html. No customers, certifications or compliance claimed.
import { SITE } from "./site.mjs";

const d = SITE.postDate;
const CLOUD = SITE.cloud;

const LIMITS = `<p class="small">VERNOT proves which key signed a message, that it was not changed, who it was for and, with a stamp, when VERNOT Cloud first saw it. It does not make an agent's decision correct and does not by itself make you compliant with any rule. It is not yet at 1.0, has had internal reviews only and no outside audit, and has no customers in this sector yet. To set limits, hold a call for a person's yes or stop an agent, route its calls through your own gateway with VERNOT Cloud agent controls. It signs with ML-DSA-44. Sample names and numbers are made up.</p>`;

const post = (o) => ({ date: d, moreIndustry: true, ...o, body: `${o.body}\n${LIMITS}` });

export const MORE_INDUSTRY_POSTS = [
post({
  slug: "ai-agents-energy-utilities-signed-instructions",
  industry: "Energy and utilities",
  title: "Energy and utilities: signed instructions between grid and plant agents",
  seoTitle: "AI agents in energy and utilities: signed, checkable instructions",
  description: "Utilities are adding AI agents to scheduling, outage response and field work. How signing each instruction with ML-DSA lets the receiver refuse a changed, misrouted or replayed order, and what it leaves to NERC CIP controls.",
  summary: "A changed setpoint, a misrouted work order or a replayed instruction, refused before anyone acts on it.",
  tldr: `<p>When a scheduling agent tells a plant or field agent what to do, the receiver should know who sent the instruction, that it was not changed, that it was meant for it and that it is not an old one sent again. Signing each instruction with the sender's ML-DSA-44 key gives the receiver all four checks. It sits alongside NERC CIP controls and network segmentation, not in place of them.</p>`,
  faq: [
    ["Does signing agent messages help with NERC CIP?", "It can support it, not satisfy it. NERC CIP standards cover access, change management, logging and more for bulk electric system cyber assets. A signed instruction gives you a record of which key sent which order, which helps with investigations and change records. Your compliance program decides how it fits."],
    ["Why post-quantum for utility systems?", "Grid equipment and its records stay in service for decades. A signature made with a classic key today could be forged once a large quantum computer exists, so instructions that need to stay provable for years are better signed with a post-quantum algorithm such as ML-DSA."],
  ],
  body: `
<h2>Where agents send orders</h2>
<ul>
<li>A forecasting agent sends a dispatch schedule to a plant's control agent.</li>
<li>An outage agent creates work orders for field crews and their assistants.</li>
<li>A demand response agent tells building or battery agents to cut load.</li>
</ul>
<p>Each hop is a place where a message can be changed, sent to the wrong site or sent twice.</p>

<h2>What signing adds</h2>
<ol>
<li>The sending agent signs the instruction with its own key and addresses it to one receiver's key id.</li>
<li>The receiver checks the signature, the recipient, freshness and replay before it acts. A changed value fails with <code>bad_signature</code>, a misrouted one with <code>recipient_mismatch</code> and a resend with <code>replay</code>.</li>
<li>It signs its acknowledgement back, tied to the instruction, so both sides hold the same record.</li>
</ol>
<p>Add a <a href="${CLOUD}/how-it-works.html">stamp</a> and the pair also gets the time VERNOT Cloud first saw it, useful when an event review asks who knew what, and when.</p>

<h2>What it does not do</h2>
<ul>
<li>It does not check that an instruction is safe. Interlocks and operator rules still decide that.</li>
<li>It does not secure the control network. Segmentation and access control are still yours.</li>
<li>It covers the messages you sign. Anything sent unsigned is ordinary traffic.</li>
</ul>
<p>The pattern is the same one robots use: see the <a href="/robots.html">robots demo</a>.</p>`,
}),
post({
  slug: "ai-agents-telecom-network-operations",
  industry: "Telecom",
  title: "Telecom: signed change requests for network operations agents",
  seoTitle: "AI agents in telecom network operations: signed change requests",
  description: "Operators are moving toward autonomous networks, with agents proposing and applying changes. How signed, addressed change requests stop a forged or replayed change, and why post-quantum matters for long-lived telecom records.",
  summary: "Which agent asked for a network change, and proof it was not altered on the way.",
  tldr: `<p>As operators let agents propose and apply network changes, the system that applies a change should check who asked for it and that it is the exact change approved. A signed change request, addressed to one executor and checked for freshness and replay, gives it that. A signed result coming back makes the change record two-sided. VERNOT signs with ML-DSA-44, a NIST post-quantum standard.</p>`,
  faq: [
    ["Why do telecom agents need signed messages if the network is private?", "A private network stops outsiders, not a compromised internal service or a wrong route. A signature lets the executor check the request came from the planning agent's key and was not changed, wherever it travelled."],
    ["Is the telecom industry moving to post-quantum cryptography?", "Yes. The GSMA has run a post-quantum telco network taskforce since 2022 and published guidance for operators. Signing agent messages with ML-DSA keeps new automation in step with that move."],
  ],
  body: `
<h2>Where agents act</h2>
<ul>
<li>An assurance agent spots congestion and asks a planning agent for a fix.</li>
<li>The planning agent sends a change request to the agent that applies configuration.</li>
<li>A ticketing agent records the outcome for the operations team.</li>
</ul>

<h2>What signing adds</h2>
<ol>
<li>The planning agent signs the change request, naming the executor as recipient.</li>
<li>The executor checks signature, recipient, freshness and replay, and refuses anything that fails.</li>
<li>It signs the result, quoting the request id, so the ticket holds both halves.</li>
</ol>
<p>For long-running investigations, a <a href="${CLOUD}/how-it-works.html">stamp</a> adds the time VERNOT Cloud first saw it, so the order of events does not rest on one system's clock.</p>

<h2>What it does not do</h2>
<ul>
<li>It does not judge whether a change is a good idea. Your approval policy does.</li>
<li>It does not replace transport security between sites.</li>
<li>A valid signature proves which key signed. Keep agent keys under your own control and rotate them.</li>
</ul>`,
}),
post({
  slug: "ai-agents-hr-payroll-change-requests",
  industry: "HR and payroll",
  title: "HR and payroll: signed change requests stop forged bank detail updates",
  seoTitle: "AI agents in HR and payroll: signed bank detail and pay changes",
  description: "A forged request to change an employee's bank details is a common payroll fraud. When HR and payroll agents pass changes between them, signing each request shows who asked and that nothing changed on the way.",
  summary: "Pay and bank detail changes that the payroll agent can check before it applies them.",
  tldr: `<p>Payroll diversion, where someone asks for an employee's pay to go to a new account, is a well known fraud. As HR assistants and payroll agents start passing these changes to each other, the payroll side should check the request came from the right agent, is unchanged and is not an old one replayed. Signing each change request gives it that check, and a signed confirmation gives HR a record of what was applied. It does not prove the employee asked; your sign-in and confirmation step does that.</p>`,
  faq: [
    ["Can signed messages stop payroll diversion fraud?", "They stop one part of it: a change request forged or altered between your own systems. They do not stop an attacker who takes over the employee's account and asks through the normal channel. Keep a second confirmation, such as a notice to the old address, for bank changes."],
    ["Does this help with rules on AI in hiring?", "Only as a record. Rules such as New York City's Local Law 144 on automated employment decision tools ask for bias audits and notices. A signed record of what a screening agent recommended, and when, can help show what happened. It is not a bias audit."],
  ],
  body: `
<h2>Where agents pass changes</h2>
<ul>
<li>An HR assistant takes a bank detail change from an employee and sends it to payroll.</li>
<li>A compensation agent sends an approved raise to the payroll system.</li>
<li>A screening agent sends a shortlist to a recruiter's assistant.</li>
</ul>

<h2>What signing adds</h2>
<ol>
<li>The HR agent signs the change with its key, addressed to the payroll agent.</li>
<li>The payroll agent checks the signature, recipient, freshness and replay. A changed account number fails with <code>bad_signature</code>.</li>
<li>Payroll signs a confirmation of what it applied, quoting the request id.</li>
</ol>

<h2>What it does not do</h2>
<ul>
<li>It does not prove a person asked. A signature proves which key signed.</li>
<li>It does not check that a pay change is allowed. Your approval rules do.</li>
<li>Personal data rules still apply to anything you send. Signing does not encrypt by default; sign and encrypt if the message carries personal data across systems.</li>
</ul>`,
}),
post({
  slug: "ai-agents-real-estate-wire-instructions",
  industry: "Real estate",
  title: "Real estate: signed wiring instructions between closing agents",
  seoTitle: "AI agents in real estate closings: signed wiring instructions",
  description: "Wire fraud in real estate closings usually starts with changed wiring instructions. When title, escrow and lender agents exchange them, signing each message lets the receiver refuse a changed or spoofed one.",
  summary: "Wiring instructions the receiving agent can check before money moves.",
  tldr: `<p>Closing wire fraud usually works by sending changed wiring instructions that look like they came from the title or escrow company. When agents pass those instructions, the receiver can check the signature against the sender's published key: a changed account number fails, and a message from a key it does not trust is refused. That covers the agent-to-agent hop. It does not replace calling a known number to confirm before sending funds.</p>`,
  faq: [
    ["Can signing stop real estate wire fraud?", "It stops changed or spoofed instructions between agents that check signatures. It does not help if a person is talked into using new details sent by email outside that flow, so keep the phone confirmation step."],
    ["What should a signed wiring instruction contain?", "The closing or file number, the receiving account details, the amount, the recipient's key id and a time. Signing all of it means changing any one field breaks the signature."],
  ],
  body: `
<h2>Where agents pass money details</h2>
<ul>
<li>A title company's agent sends wiring instructions to a lender's or buyer's assistant.</li>
<li>An escrow agent confirms funds received to the other side.</li>
<li>A transaction coordinator agent sends document packages for signing.</li>
</ul>

<h2>What signing adds</h2>
<ol>
<li>The title agent signs the instructions with its key, addressed to the buyer's assistant.</li>
<li>The assistant checks the key against the title company's published keys, then checks signature, recipient and freshness.</li>
<li>Any change to the account or amount fails with <code>bad_signature</code>, and the assistant stops and flags it.</li>
</ol>
<p>A <a href="${CLOUD}/how-it-works.html">stamp</a> adds the time VERNOT Cloud first saw it, useful if a dispute turns on which instructions we saw first.</p>

<h2>What it does not do</h2>
<ul>
<li>It does not stop a person acting on an unsigned email. Train for it and confirm by phone.</li>
<li>It proves which key signed, not that the company's staff approved. Guard the keys.</li>
<li>It does not move or hold money.</li>
</ul>`,
}),
post({
  slug: "ai-agents-pharma-life-sciences-records",
  industry: "Pharma and life sciences",
  title: "Pharma and life sciences: signed agent records for GxP teams",
  seoTitle: "AI agents in pharma and life sciences: signed records and 21 CFR Part 11",
  description: "Life sciences teams using AI agents in labs, trials and quality need records they can trust. What signed agent messages add to a GxP record, and why they are not Part 11 electronic signatures.",
  summary: "Which agent produced a result or recommendation, unchanged since, with a stamp time.",
  tldr: `<p>In regulated labs, trials and quality systems, records have to be attributable and unchanged. When an agent produces a result summary or a deviation recommendation, signing it with the agent's key ties the record to that agent and shows any change. A stamp shows when VERNOT Cloud first saw it. These are machine signatures. They are not 21 CFR Part 11 electronic signatures, which link a record to a named person.</p>`,
  faq: [
    ["Are VERNOT signatures 21 CFR Part 11 electronic signatures?", "No. Part 11 electronic signatures are a person's signature, with identity checks and a stated meaning such as review or approval. VERNOT signs as an agent's key. It can sit inside a validated system as part of its record, but the person's Part 11 signature is still made through that system."],
    ["How do signed agent messages relate to ALCOA+?", "They help with two of its principles, attributable and original, for what agents produce: each message names the signing key and any change breaks the signature. The rest, such as contemporaneous entry and availability, depend on your system."],
  ],
  body: `
<h2>Where agents produce records</h2>
<ul>
<li>A lab agent summarises instrument results for a reviewer.</li>
<li>A trial monitoring agent flags protocol deviations to a study team.</li>
<li>A quality agent drafts a CAPA recommendation.</li>
</ul>

<h2>What signing adds</h2>
<ol>
<li>The agent signs its output, including the hashes of the inputs it used.</li>
<li>The reviewer's system checks the signature and keeps the signed message with the record.</li>
<li>A <a href="${CLOUD}/how-it-works.html">stamp</a> adds the time VERNOT Cloud first saw it and a log entry, so the time does not rest on the system that holds the record.</li>
</ol>

<h2>What it does not do</h2>
<ul>
<li>It is not computer system validation. Your validated system still has to be validated.</li>
<li>It does not make an agent's result correct.</li>
<li>It does not replace a person's Part 11 signature for review or approval.</li>
</ul>`,
}),
post({
  slug: "ai-agents-manufacturing-work-orders",
  industry: "Manufacturing",
  title: "Manufacturing: signed work orders and setpoint changes from AI agents",
  seoTitle: "AI agents in manufacturing: signed work orders and setpoint changes",
  description: "Factories are adding agents that schedule jobs, change recipes and raise maintenance orders. How signing each instruction lets the line refuse a changed or replayed one, and how it fits next to IEC 62443.",
  summary: "Work orders and recipe changes the line can check before it runs them.",
  tldr: `<p>When a planning or maintenance agent sends a work order, recipe or setpoint change toward the line, the receiving system should check who sent it, that it is unchanged and that it is not a replay. Signing each instruction with the agent's ML-DSA-44 key gives it those checks and leaves a record of what was asked. It works alongside IEC 62443 zones and conduits, not instead of them.</p>`,
  faq: [
    ["Does VERNOT make a plant IEC 62443 compliant?", "No. IEC 62443 covers the whole security program for industrial systems. Signed messages are one control that can support message integrity and authentication between agents and the systems they instruct."],
    ["Can PLCs check ML-DSA signatures?", "Usually not directly. Check signatures in the gateway or edge service in front of the controller, then pass on only instructions that verified."],
  ],
  body: `
<h2>Where agents give orders</h2>
<ul>
<li>A scheduling agent releases jobs to a production cell.</li>
<li>A process agent proposes a recipe or setpoint change.</li>
<li>A maintenance agent raises a work order and locks out a machine.</li>
</ul>

<h2>What signing adds</h2>
<ol>
<li>The agent signs the instruction, addressed to the edge gateway for that cell.</li>
<li>The gateway checks signature, recipient, freshness and replay, and passes on only what verified.</li>
<li>It signs back what it applied, so both sides hold the same record.</li>
</ol>
<p>This is the same pattern as <a href="/robots.html">the robots demo</a> and <a href="/blog/receipts-for-robot-decisions.html">Receipts for robot decisions</a>.</p>

<h2>What it does not do</h2>
<ul>
<li>It does not check that a setpoint is safe. Safety systems and limits still decide.</li>
<li>It does not secure the plant network.</li>
<li>Signing adds several milliseconds and a 2,420-byte signature per message, so it suits orders and changes, not high-rate sensor data.</li>
</ul>`,
}),
post({
  slug: "ai-agents-retail-ecommerce-supplier-orders",
  industry: "Retail and e-commerce",
  title: "Retail and e-commerce: signed orders, price changes and refunds between agents",
  seoTitle: "AI agents in retail and e-commerce: signed orders, prices and refunds",
  description: "Retailers are adding agents for buying, pricing and returns. How signing each order, price change and refund approval stops a changed or replayed one, and gives both sides the same record.",
  summary: "Purchase orders, price changes and refunds both sides can check and keep.",
  tldr: `<p>Inside a retailer, agents now reorder stock from suppliers, change prices and approve refunds. Each is a message someone could alter or replay. Signing each one with the sending agent's key, addressed to one receiver, lets the receiver refuse a changed price, quantity or refund amount, and a signed reply gives both sides the same record. For agent checkout and payments, see <a href="/blog/vernot-for-agent-payments.html">VERNOT for agent payments</a>.</p>`,
  faq: [
    ["How is this different from AP2 or other agent payment protocols?", "Those cover a shopper's agent paying a merchant. This post covers the agents running the business itself: buying from suppliers, setting prices and handling returns. VERNOT can sign both; see the agent payments post for checkout."],
    ["Will a supplier need to use VERNOT too?", "To check your signatures, yes, but checking is open and free with the open kit. If they sign their confirmations back, both sides get the full record."],
  ],
  body: `
<h2>Where agents move money and stock</h2>
<ul>
<li>A buying agent sends purchase orders to a supplier's order agent.</li>
<li>A pricing agent pushes price changes to the store and marketplace listings.</li>
<li>A returns agent approves refunds to the payments system.</li>
</ul>

<h2>What signing adds</h2>
<ol>
<li>The sending agent signs the order, price change or refund, addressed to one receiver.</li>
<li>The receiver checks signature, recipient, freshness and replay. A changed quantity fails with <code>bad_signature</code>; a refund sent twice fails with <code>replay</code>.</li>
<li>It signs a confirmation tied to the request id.</li>
</ol>
<p>When a supplier disputes an order, a <a href="${CLOUD}/how-it-works.html">stamp</a> gives both sides the time VERNOT Cloud first saw it.</p>

<h2>What it does not do</h2>
<ul>
<li>It does not decide whether a price or refund is sensible. Your rules do.</li>
<li>It does not process payments.</li>
<li>It proves which key signed, not that a person approved.</li>
</ul>`,
}),
post({
  slug: "ai-agents-education-student-records",
  industry: "Education",
  title: "Education: signed grades and record changes from AI agents",
  seoTitle: "AI agents in education: signed grades and student record changes",
  description: "Schools and universities are trying agents for grading support, advising and records. How signing each grade or record change shows which agent sent it and that nothing changed before it reached the record.",
  summary: "Grade and record changes the student system can check before it saves them.",
  tldr: `<p>When an agent suggests a grade, updates a student record or sends a transcript request, the receiving system should know which agent sent it and that it is unchanged. Signing each change with the agent's key gives the receiver that check, and a signed confirmation gives the school a record of what was applied. It does not decide grades, and student privacy rules such as FERPA still apply to what you send.</p>`,
  faq: [
    ["Does signing help with FERPA?", "Not directly. FERPA governs who may see and change student education records. Signing shows which agent sent a change and that it was not altered, which helps you keep an accurate record of changes. Access control and consent are still yours."],
    ["Should an agent's grade be final?", "That is a policy choice for the school. A signed suggestion and a separate signed approval from the instructor's account keep the two steps distinct in the record."],
  ],
  body: `
<h2>Where agents touch records</h2>
<ul>
<li>A grading assistant sends suggested marks to an instructor.</li>
<li>An advising agent updates a student's plan in the records system.</li>
<li>A registrar agent sends transcript data to another institution.</li>
</ul>

<h2>What signing adds</h2>
<ol>
<li>The agent signs the change, addressed to the records system.</li>
<li>The system checks signature, recipient, freshness and replay before saving.</li>
<li>The instructor's approval is a separate signed message naming the exact suggestion.</li>
</ol>

<h2>What it does not do</h2>
<ul>
<li>It does not make a grade fair or correct.</li>
<li>Signing does not encrypt by default; sign and encrypt student data sent between systems.</li>
<li>It proves which key signed. Tie each person's key to their own sign-in.</li>
</ul>`,
}),
];
