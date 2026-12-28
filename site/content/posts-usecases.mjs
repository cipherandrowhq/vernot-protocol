// Use-case posts (draft, 4 Dec 2026). Each code block is cut from content/code/use-cases.mts, which runs
// against the release candidate (PR 76); the results quoted are from that run. No customers, certifications
// or regulatory compliance are claimed.
import { readFileSync } from "node:fs";
import { SITE } from "./site.mjs";
import { MORE_INDUSTRY_POSTS } from "./posts-industry-more.mjs";

const d = SITE.postDate;
const code = r => `<pre><code>__CODE:use-cases:${r}__</code></pre>`;
const NOT = `<p class="small">VERNOT proves who signed a message, that it was not changed, who it was for and when a third party saw it. It does not make an agent's decision correct, and it does not by itself make you compliant with any regulation. It is not yet at 1.0, has had internal review only, no outside audit yet, and has no customers in this sector yet. To set limits, hold a call for a person's yes or stop an agent, route its calls through your own gateway with VERNOT Cloud agent controls. Sample names and numbers are made up.</p>`;
const RECEIPT = `<p>A receipt is a third party's ML-DSA signed statement of the message's hash and the checks it passed, added to an append only Merkle log (RFC 9162). The log keeps hashes, never your text, and once a checkpoint is published a receipt in it can't be removed or backdated without it showing. Cipher &amp; Row runs the optional hosted log; you can run your own.</p>`;

const IND = JSON.parse(readFileSync(new URL("./data/industry-examples.json", import.meta.url), "utf8"));
const CRYPTO = IND.examples.find(e => e.key === "crypto");
const n = x => x.toLocaleString("en-US");
const CRYPTO_MSG = JSON.stringify(CRYPTO.message, null, 2).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const post = (o) => ({ date: d, ...o, body: `${o.body}\n${NOT}` });

export const USECASE_POSTS = [
post({
  slug: "ai-agents-banking-payment-approval",
  tldr: `<p>Sign every payment request and approval with ML-DSA-44, addressed to one recipient. In our run a changed amount failed with bad_signature, a misrouted request with recipient_mismatch and a resend with replay; the approval came back signed and tied to the request.</p>`,
  title: "Banking: signed payment approvals between AI agents",
  seoTitle: "Signed payment approvals for banking AI agents (quantum safe)",
  description: "How a bank's payments agent and approval agent can sign every request and approval with ML-DSA-44, so a changed amount, a misrouted request or a replay is refused. Tested code.",
  summary: "A changed amount, a misrouted request and a replay, each refused. Tested code.",
  usecase: "Banking and payments",
  body: `
<p>When a payments agent asks an approval agent to release $48,500, the approver needs four answers before it acts. Who asked? Is this the exact request? Was it meant for me? Have I seen it before? TLS answers none of them once the message leaves the connection.</p>

<h2>What goes wrong without signing?</h2>
<ul>
<li>A compromised service in the middle changes the amount or the payee.</li>
<li>A request meant for one approver is replayed to another with looser limits.</li>
<li>An old approved request is sent again, and the payment goes out twice.</li>
<li>Later, nobody can prove which agent asked, or when.</li>
</ul>

<h2>How does the flow work?</h2>
<ol>
<li>The payments agent signs the request with its ML-DSA-44 key, addressed to the approver's key id.</li>
<li>The approver looks the key up in a registry it trusts and verifies: signature, recipient, freshness (5 minutes by default) and replay.</li>
<li>It signs its approval back, carrying the request id in <code>in_reply_to</code>.</li>
<li>The payments agent checks the approval came from the approver and answers its own request.</li>
</ol>
${code("50-61")}

<h2>What happened when we ran it?</h2>
<ul>
<li>Amount changed from 48,500 to 84,500 in transit: <code>bad_signature</code>.</li>
<li>Same request delivered to a different agent: <code>recipient_mismatch</code>.</li>
<li>The genuine request: verified, signed by <code>payments-agent</code>.</li>
<li>Sent a second time: <code>replay</code>.</li>
<li>The approval: signed by the approver and tied to the request.</li>
</ul>

<h2>What does the receipt prove?</h2>
${RECEIPT}
<p>In the same run, the request's receipt verified offline, and the receipt did not contain the payee's name. After the payments key was revoked, the request still verified as a record (not as an instruction to act) because the receipt's time came before the revocation.</p>

<h2>Why quantum safe?</h2>
<p>Payment records are kept for years. A signature made today with RSA or ECDSA could be forged once a large quantum computer exists. ML-DSA-44 (NIST FIPS 204) is designed to resist that. See <a href="/blog/harvest-now-decrypt-later-ai-agents.html">harvest now, decrypt later</a>.</p>`,
}),

post({
  slug: "ai-agents-fraud-aml-handoffs",
  tldr: `<p>Send the handoff over A2A with VERNOT signing the parts and the case's task id. In our run, the same signed handoff relabelled to another case failed to bind; a receipt shows the alert existed by a given time.</p>`,
  title: "Fraud and AML: signed handoffs between investigation agents",
  seoTitle: "Signed fraud and AML agent handoffs over A2A",
  description: "A fraud agent hands a case to an AML agent over A2A. With VERNOT the handoff is signed and bound to its case, so it cannot be moved into another case, and a receipt shows it existed by a given time.",
  summary: "A signed A2A handoff that cannot be moved to another case, with a receipt for the timeline.",
  usecase: "Banking and payments",
  body: `
<p>Fraud and anti money laundering work is a chain of handoffs: a detection agent flags a pattern, an investigation agent picks it up, a person decides. Each hop is a place a finding can be altered, attached to the wrong case, or quietly dropped.</p>

<h2>What goes wrong without signing?</h2>
<ul>
<li>A finding about one account is pasted into another case.</li>
<li>The evidence (amounts, counts, scores) is edited between agents.</li>
<li>Nobody can show when the alert was first raised.</li>
</ul>

<h2>How does the flow work?</h2>
<p>The fraud agent sends an A2A message with the case as its <code>taskId</code>. VERNOT signs the parts and the A2A context (role, context id, task id), puts the envelope in <code>metadata["vernot/envelope"]</code>, and lists the <code>https://vernot.dev/ext/sign/v1</code> extension. The AML agent verifies the wire, then binds it to the message it received.</p>
${code("63-69")}

<h2>What happened when we ran it?</h2>
<ul>
<li>The same signed handoff relabelled as <code>case-9999</code>: <code>binding_mismatch</code>.</li>
<li>The genuine handoff: bound, signed by <code>fraud-agent</code>.</li>
</ul>

<h2>What does the receipt prove?</h2>
${RECEIPT}
<p>For a case file, that gives a timeline no party can rewrite: the alert existed, signed by this agent, by this time.</p>`,
}),

post({
  slug: "ai-agents-treasury-trading",
  tldr: `<p>Sign the MCP tool call so the desk runs only the signed arguments. In our run a 10x notional change failed to bind, and a fill checked against another order was refused.</p>`,
  title: "Treasury and trading: run only the trade the agent signed",
  seoTitle: "Signed MCP tool calls for treasury and trading agents",
  description: "A treasury agent asks an FX desk to trade through an MCP tool call. VERNOT signs the call, the desk runs only the signed arguments, and the fill comes back signed and tied to the order.",
  summary: "A 10x notional change refused, and a fill for another order refused. MCP, tested.",
  usecase: "Banking and payments",
  body: `
<p>Treasury agents move real money through tools: FX trades, sweeps, hedges. When the tool call travels through gateways, plugins and logs, the desk needs to know the arguments it runs are the ones the agent signed.</p>

<h2>What goes wrong without signing?</h2>
<ul>
<li>A notional of 2,000,000 becomes 20,000,000 somewhere between agent and desk.</li>
<li>A fill confirmation for one order is passed off as the answer to another.</li>
</ul>

<h2>How does the flow work?</h2>
<p>The treasury agent signs the tool name and arguments into MCP <code>params._meta["vernot/envelope"]</code>. The desk verifies the wire, then binds it to the plain call and runs only the signed arguments. The fill is signed back with <code>in_reply_to</code> set to the order's id.</p>
${code("71-81")}

<h2>What happened when we ran it?</h2>
<ul>
<li>Plain arguments changed to a 20,000,000 notional: <code>binding_mismatch</code>, so the desk does not run it.</li>
<li>The genuine call: bound, the desk runs the signed trade.</li>
<li>The fill checked against a different order id: <code>binding_mismatch</code>.</li>
</ul>

<h2>What does the receipt prove?</h2>
${RECEIPT}
<p>For a trade, that is the order as signed and the log's stamp time, kept as hashes for the 7 years the hosted log keeps receipts.</p>`,
}),

post({
  slug: "ai-agents-crypto-digital-assets",
  tldr: `<p>VERNOT signs the agent messages that lead up to a crypto transaction: the approval, the trading instruction, the paid request. It does not replace the chain's own signature. In our run a signed USDC transfer approval verified, one changed byte failed with <code>bad_signature</code>, and the same approval delivered to the wrong agent failed with <code>recipient_mismatch</code>.</p>`,
  title: "Crypto and digital assets: sign what the agent approved before it reaches the chain",
  seoTitle: "Quantum safe signed approvals for crypto trading, treasury and custody AI agents",
  description: "Where VERNOT fits around a blockchain: signed x402 agent payments, trading and treasury bot instructions, a quantum safe layer on agent messages, and custody audit trails. It does not replace on-chain signatures. Tested.",
  summary: "A signed USDC transfer approval: verified, a changed byte refused, a misrouted copy refused. Around the chain, not on it.",
  usecase: "Banking and payments",
  body: `
<p>An AI agent that manages a treasury, runs a trading strategy or pays for an API does not sign blockchain transactions with a model. Somewhere a wallet or custody system holds the keys and signs on chain. Before that, agents send each other instructions: move these funds, buy this, pay this invoice. Those messages are where VERNOT fits.</p>

<h2>Where does VERNOT fit around a chain?</h2>
<ul>
<li><strong>Agent payments (x402).</strong> When an agent pays for a resource, it can sign the request it pays for and keep the server's signed answer, so there is proof of what it agreed to buy and at what price. This is a <a href="/blog/x402-signed-agent-requests.html">draft x402 extension</a>, not yet a package.</li>
<li><strong>Trading and treasury bots.</strong> Each instruction from an agent to a trading bot or custody system is signed and addressed to one receiver. A changed, misrouted or replayed instruction is refused before anything is signed on chain.</li>
<li><strong>A quantum safe layer on agent messages.</strong> Bitcoin and Ethereum sign with ECDSA and Solana with Ed25519. A large enough quantum computer could forge both. VERNOT signs agent messages with ML-DSA-44 (NIST FIPS 204) today, without waiting for a chain to upgrade.</li>
<li><strong>Custody and compliance records.</strong> Custodians and exchanges need to show who told whom to move funds, and when. VERNOT Cloud receipts add the time it first saw each message, in an append only log.</li>
</ul>

<h2>What does a signed approval look like?</h2>
<p>A treasury agent approves a transfer, and a custody agent carries it out. Asset, amount, network and destination ride in the signed message:</p>
<pre><code>${CRYPTO_MSG}</code></pre>
<p>It is ${CRYPTO.json_bytes} bytes as JSON, ${CRYPTO.n_bytes} as VERNOT-N and ${n(CRYPTO.nq_bytes)} signed. The signature is most of that, and it never goes on chain.</p>

<h2>What happened when we ran it?</h2>
<ul>
<li>The genuine approval: ${CRYPTO.verified ? "verified, and decoded back field for field" : "FAILED"}.</li>
<li>One byte changed in transit: <code>${CRYPTO.tampered}</code>.</li>
<li>The same approval delivered to a different agent: <code>${CRYPTO.wrong_recipient}</code>.</li>
</ul>
<p>The run is <code>content/code/industry-examples.mts</code>. The receiver also keeps a replay list and refuses messages older than its window (5 minutes by default), so an old approval can't be sent again.</p>

<h2>What does it not do?</h2>
<ul>
<li>It does not replace the chain's own signatures, sign transactions or hold keys to funds. The wallet or custody system still signs on chain with the chain's algorithm.</li>
<li>It does not make a chain quantum safe. It protects the agent messages before the transaction, not the transaction itself.</li>
<li>A valid signature proves who approved a transfer and that nothing changed. It does not prove the transfer was a good idea. Keep your limits and policy checks.</li>
</ul>
<p>See the <a href="/industries.html#crypto">crypto example</a> and <a href="/high-volume.html">batches and streams</a> for high frequency bots.</p>`,
}),

post({
  slug: "ai-agents-security-operations-soc",
  tldr: `<p>Sign containment commands so they are accepted once and only within 5 minutes. In our run a resend failed with replay, a command 10 minutes old with stale, and the old command still verified as a record in archive mode.</p>`,
  title: "Security operations: signed containment commands for SOC agents",
  seoTitle: "Signed incident response tool calls for SOC AI agents",
  description: "A SOC triage agent tells an EDR server to isolate a host. With VERNOT the command is signed, accepted once, refused after 5 minutes, and still provable as a record later.",
  summary: "A containment command that works once, goes stale in 5 minutes, and stays provable.",
  usecase: "Security",
  body: `
<p>Security agents act fast and with power: isolate a host, disable an account, block a domain. An attacker who can replay or forge one of those commands can turn your own response tooling against you.</p>

<h2>What goes wrong without signing?</h2>
<ul>
<li>A captured "isolate host" command is replayed later to take a server offline.</li>
<li>An old command is replayed after the incident is closed.</li>
<li>After the incident, nobody can prove which agent ordered what.</li>
</ul>

<h2>How does the flow work?</h2>
<p>The triage agent signs an MCP tool call to the EDR server. The server verifies it live: signature, recipient, a 5 minute window and a replay check. Later, an auditor checks the same bytes in archive mode, which proves authorship but never authorizes an action.</p>
${code("83-91")}

<h2>What happened when we ran it?</h2>
<ul>
<li>The command: verified and actionable.</li>
<li>The same command again: <code>replay</code>.</li>
<li>A command signed 10 minutes ago: <code>stale</code>.</li>
<li>That old command in archive mode: verified, not actionable.</li>
</ul>

<h2>What does the receipt prove?</h2>
${RECEIPT}
<p>In a post incident review, signed commands plus receipts give a timeline of who ordered each action and when.</p>`,
}),

post({
  slug: "harvest-now-decrypt-later-financial-records",
  tldr: `<p>Encrypt records between agents with X-Wing (X25519 plus ML-KEM-768) and sign them with ML-DSA-44. In our run the balance was not readable in the wire, the auditor decrypted and verified it, and a different key was refused.</p>`,
  title: "Harvest now, decrypt later: protecting financial records agents send",
  seoTitle: "Harvest now, decrypt later risk for AI agent financial records",
  description: "Financial records sent between agents may be recorded today and decrypted later. VERNOT-BQE encrypts them with X-Wing (X25519 + ML-KEM-768) and signs them with ML-DSA-44. Tested.",
  summary: "An account statement encrypted to one auditor: no plaintext on the wire, wrong key refused.",
  usecase: "Banking and payments",
  body: `
<p>Statements, balances and transaction histories stay sensitive for years. Traffic recorded today could be decrypted once a large quantum computer exists. That risk is called harvest now, decrypt later, and it applies to agent traffic too.</p>

<h2>What goes wrong with classic encryption alone?</h2>
<ul>
<li>Key exchange with only X25519 or RSA could be broken later, opening recorded traffic.</li>
<li>Once TLS ends, the record sits in queues and logs with no encryption of its own.</li>
</ul>

<h2>How does the flow work?</h2>
<p>The bank's agent encrypts the record to the auditor's X-Wing key, a hybrid of X25519 and ML-KEM-768 (NIST FIPS 203), and signs it with ML-DSA-44. The message stays encrypted wherever it is stored. To read it, an attacker would need to break both X25519 and ML-KEM.</p>
${code("93-101")}

<h2>What happened when we ran it?</h2>
<ul>
<li>The balance in the encrypted wire: not found.</li>
<li>The auditor: verified, decrypted, text matches.</li>
<li>Someone with a different key: refused, <code>recipient_mismatch</code>.</li>
</ul>

<h2>What does the receipt prove?</h2>
${RECEIPT}
<p>The log stores the hash of the encrypted wire, so a receipt never exposes the record.</p>
<p>More on the threat: <a href="/blog/harvest-now-decrypt-later-ai-agents.html">harvest now, decrypt later for AI agents</a>.</p>`,
}),

post({
  slug: "ai-agents-healthcare-prior-authorization",
  tldr: `<p>Encrypt the request to the payer's agent and sign the answer with the request id inside. In our run the procedure code was not readable on the wire and the provider confirmed who answered.</p>`,
  title: "Healthcare: private, signed prior authorization requests between agents",
  seoTitle: "Signed and encrypted prior authorization between healthcare AI agents",
  description: "A provider's agent sends a prior authorization request to a payer's agent, encrypted and signed; the answer comes back signed and tied to the request. Tested code, no compliance claims.",
  summary: "Request encrypted to the payer, answer signed and tied to it.",
  usecase: "Healthcare",
  body: `
<p>Prior authorization is a back and forth between a provider and a payer, increasingly run by agents. Each request carries patient details; each answer decides care.</p>

<h2>How does the flow work?</h2>
<p>The provider's agent encrypts the request to the payer's X-Wing key and signs it. The payer's agent decrypts and verifies it, then signs its decision with the request id in <code>in_reply_to</code>.</p>
${code("138-144")}
<p>When we ran it, the procedure code was not readable in the wire, the payer verified the request, and the provider confirmed the answer came from the payer and answered its own request.</p>
<p>VERNOT covers the message. Who may see patient data, and for how long, is still your policy and your obligation.</p>`,
}),

post({
  slug: "ai-agents-legal-compliance-audit-trail",
  tldr: `<p>Sign the agent's finding and get a receipt: a third party's signed record of its hash in an append only log, so what was said and when cannot be changed later.</p>`,
  title: "Legal and compliance: an audit trail agents cannot rewrite",
  seoTitle: "Tamper evident audit trails for legal and compliance AI agents",
  description: "A contract-review agent's finding, signed and logged with a receipt, so what it said and when cannot be changed later. Tested code.",
  summary: "A signed finding plus a receipt: what the agent said, and when, from an independent clock.",
  usecase: "Legal and compliance",
  body: `
<p>When an agent reviews a contract or a filing, the question later is often "what did it say, and when?" Logs can be edited. A signed message with a receipt cannot be, without it showing.</p>
${code("146-149")}
<p>When we ran it, the receipt verified and carried a trusted time from the log's first checkpoint.</p>
${RECEIPT}`,
}),

post({
  slug: "ai-agents-freight-rate-confirmations",
  tldr: `<p>Sign the rate confirmation. In our run, changing $2.41 to $1.41 in transit failed with bad_signature.</p>`,
  title: "Freight: signed rate confirmations between shipper and carrier agents",
  seoTitle: "Signed rate confirmations for freight and logistics AI agents",
  description: "A shipper's agent confirms a rate with a carrier's agent. Signed with VERNOT, a changed rate is refused. Tested code.",
  summary: "Change $2.41 to $1.41 in transit and the signature fails.",
  usecase: "Logistics",
  body: `
<p>A rate confirmation is a promise: this lane, this rate, these terms. When agents negotiate it, both sides need the same text, signed.</p>
${code("151-154")}
<p>When we ran it, the rate changed from $2.41 to $1.41 in transit failed with <code>bad_signature</code>, and the genuine confirmation verified. As VERNOT-N the confirmation is about a hundred bytes before signing; see <a href="/blog/vernot-n-smaller-agent-messages.html">VERNOT-N</a>.</p>`,
}),

post({
  slug: "ai-agents-customer-support-handoffs",
  tldr: `<p>Sign the handoff over A2A; the chat's context id is inside the signature. In our run the same handoff moved to another chat failed to bind.</p>`,
  title: "Customer support: handoffs that stay in the right conversation",
  seoTitle: "Signed A2A handoffs for customer support AI agents",
  description: "A support bot hands a case to a billing desk agent over A2A. The signed summary is bound to its chat, so it cannot be replayed into another customer's conversation. Tested code.",
  summary: "A signed handoff refused when moved to another customer's chat.",
  usecase: "Customer support",
  body: `
<p>A handoff summary such as "customer verified, refund approved" is powerful. Moved into the wrong chat, it approves the wrong refund.</p>
${code("156-161")}
<p>When we ran it, the handoff moved to <code>chat-99999</code> failed to bind, and the genuine one bound. A2A context ids are inside the signature.</p>`,
}),

post({
  slug: "ai-coding-agents-signed-mcp-tool-calls",
  tldr: `<p>Sign the deploy call so CI runs only the signed arguments, and check the result's signer is CI. In our run staging changed to production failed to bind, and a result signed by another agent was caught by its key id.</p>`,
  title: "Coding and DevOps agents: deploy only what was signed",
  seoTitle: "Signed MCP tool calls for coding and DevOps AI agents",
  description: "A coding agent asks CI to deploy over MCP. VERNOT makes CI deploy only the signed arguments, and lets the agent reject a result signed by anyone but CI. Tested code.",
  summary: "Staging can't become production in transit, and a forged result is caught.",
  usecase: "Software and DevOps",
  body: `
<p>Coding agents call tools that change real systems: deploy, migrate, rotate keys. Two checks matter: the tool runs only what the agent asked, and the agent believes only the real tool's answer.</p>
${code("163-172")}
<p>When we ran it, changing <code>staging</code> to <code>production</code> failed to bind. A result signed by another registered agent verified as a signature, but its key id was not CI's, so the agent rejects it. That is why checking who signed a reply matters: see <a href="/how-to-use.html">How to use VERNOT</a>.</p>`,
}),

post({
  slug: "ai-agents-procurement-x402",
  tldr: `<p>With the draft x402 request-receipt extension, the agent signs the paid request and the server signs a hash of what it delivered. In our run a swapped quote no longer matched the server's signature.</p>`,
  title: "Procurement: proof of what a paid agent request delivered",
  seoTitle: "Signed x402 requests and receipts for procurement AI agents",
  description: "A buying agent pays for a supplier quote with x402. With the draft request-receipt extension, the request and the delivered quote are both signed and bound to the payment. Tested code.",
  summary: "Swap the delivered quote and the server's signature no longer matches.",
  usecase: "Commerce and procurement",
  body: `
<p>With x402, an agent pays per request. Disputes come down to two questions: what did the agent ask for, and what did the server deliver for the money?</p>
${code("117-129")}
<p>When we ran it, the signed request bound to the payment, the server's signed response matched the quote it sent, and a swapped quote ($15.00 instead of $12.50) did not match. The <code>request-receipt</code> extension is a private draft, not submitted to the x402 Foundation. More: <a href="/blog/x402-signed-agent-requests.html">x402 signed agent requests</a>.</p>`,
}),

post({
  slug: "ai-agents-government-records",
  tldr: `<p>Sign decisions and get receipts. In our run, with the key retired after the receipt, the decision still verified as a record; without a receipt it could not be proved.</p>`,
  title: "Government: decisions that stay provable after keys are retired",
  seoTitle: "Long lived, quantum safe records for government AI agents",
  description: "A caseworker agent's decision is signed and logged. Years later, after its key is retired, the receipt still proves the decision came first. Tested code.",
  summary: "After the key is retired, the receipt keeps the decision provable.",
  usecase: "Government",
  body: `
<p>Public records outlive the systems that made them. Keys get rotated and retired, and a decision has to stay provable long after.</p>
${code("174-180")}
<p>When we ran it, with the key retired after the receipt, the decision verified as a record (not actionable). Without a receipt, and with the key retired earlier, it did not verify: nothing could show the decision came first. That is the gap a receipt closes.</p>
${RECEIPT}`,
}),
];

export const usecases = {
  path: "use-cases.html", // published as part of industries.html (content/industries-page.mjs)
  title: "VERNOT use cases: signed AI agent messages by industry",
  description: "How VERNOT's quantum safe signed messages and receipts apply to AI agents in banking, security, healthcare, legal, logistics, support, software, procurement and government. Every example is tested code.",
  schema: ["org"], crumbs: [["Use cases"]],
  body: `
<h1>Use cases</h1>
<p class="lede">Where AI agents act on each other's messages, the same questions come up: who sent this, was it changed, was it for me, have I seen it, and can I prove it later? Each post below answers them for one industry, with code we ran.</p>
${[...new Set(USECASE_POSTS.map(p => p.usecase))].map(u => `<h2>${u}</h2><ul>${USECASE_POSTS.filter(p => p.usecase === u).map(p => `<li><a href="/blog/${p.slug}.html">${p.title}</a>: ${p.summary}</li>`).join("")}</ul>`).join("\n")}
<h2 class="small">More industries</h2>
<p class="small">${MORE_INDUSTRY_POSTS.map(p => `<a href="/blog/${p.slug}.html">${p.industry}</a>`).join(" · ")}</p>
<p class="small">No customers, certifications or regulatory compliance are claimed. VERNOT is not at 1.0 yet and has had internal review only. Sample names and numbers are made up.</p>`,
};
