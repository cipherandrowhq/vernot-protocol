// Examples by industry: one real message per industry, signed, verified and attacked by
// content/code/industry-examples.mts (data/industry-examples.json). Claims stay to what ships today.
import { readFileSync } from "node:fs";
import { esc } from "./site.mjs";

const D = JSON.parse(readFileSync(new URL("./data/industry-examples.json", import.meta.url), "utf8"));
const ex = k => D.examples.find(e => e.key === k);
const n = x => x.toLocaleString("en-US");

const INDUSTRIES = [
  { key: "finance", name: "Finance and payments",
    who: "An accounts payable agent asks a payments agent to release an invoice payment. The approval travels between two companies' systems.",
    proves: ["The payments agent knows which agent approved it, by a key it looked up in its own registry, not one taken from the message.", "Amount, payee and account are exactly what was approved. One changed byte and the message is refused.", "The approval was for this payments agent. Sent anywhere else, it is refused."],
    not: "VERNOT does not decide whether the payment should be made, and it does not move money. Your approval policy and payment rail still do that. Signatures prove who said it, not that it is right.",
    links: [["/blog/ai-agents-banking-payment-approval.html", "Payment approvals between bank agents"], ["/blog/x402-signed-agent-requests.html", "Signed x402 paid requests (draft)"], ["/blog/ap2-mandate-receipts.html", "Receipts for AP2 mandates"]] },
  { key: "freight", name: "Freight and logistics",
    who: "A shipper's agent sends a rate offer to a carrier's dispatch agent. Rate, lane, equipment and terms ride in the signed message.",
    proves: ["The rate the carrier sees is the rate the shipper's agent signed. Nobody in the middle can change $2.41 to $2.14.", "Counter offers link back with in_reply_to, so the whole negotiation is one signed thread.", "Freight fields like lane, rate per mile and payment terms pack into a few bytes in VERNOT-N."],
    not: "VERNOT does not check a carrier's operating authority, insurance or safety record. Keep your carrier vetting; VERNOT proves the messages, not the parties' standing.",
    links: [["/blog/ai-agents-freight-rate-confirmations.html", "Signed rate confirmations"], ["/format-comparison.html", "Message size by format"]] },
  { key: "healthcare", name: "Healthcare",
    who: "A prior authorization agent hands a finished packet to the review queue. Documents go by reference; the message carries status, not records.",
    proves: ["The review queue knows which agent assembled the packet and that the status was not altered on the way.", "Private messages can be encrypted to one recipient with hybrid X-Wing (X25519 plus ML-KEM-768).", "If you use hosted receipts, the log keeps a SHA-256 hash of the message (of its ML-DSA digest for a blind stamp), never its text."],
    not: "Using VERNOT does not make a system HIPAA compliant, and no healthcare certification is claimed. Keep patient data out of metadata, and keep the clinical decision with a person.",
    links: [["/blog/ai-agents-healthcare-prior-authorization.html", "Prior authorization handoffs"], ["/security.html", "Security: what VERNOT protects and what it does not"]] },
  { key: "defense", name: "Defense and government",
    who: "A contractor's proposal agent answers a solicitation line item. The codebook has fields for contract number, CLIN, NAICS and period of performance.",
    proves: ["The contracting office's agent knows which contractor key signed the response and that price and terms are unchanged.", "Signatures use ML-DSA-44 (NIST FIPS 204), so they stay unforgeable as quantum computers improve.", "Receipts show when VERNOT Cloud first saw a response."],
    not: "VERNOT is not for classified or national security systems today: CNSA 2.0 calls for ML-DSA-87 and ML-KEM-1024, and VERNOT uses ML-DSA-44 and ML-KEM-768. It has known answer tests from NIST's ACVP, which is not a NIST validation, and no outside audit yet.",
    links: [["/blog/ai-agents-government-records.html", "Government records and agents"], ["/blog/nsa-post-quantum-advisory-ai-agents.html", "The NSA post-quantum advisory"], ["/faq.html", "FAQ: CNSA 2.0"]] },
  { key: "crypto", name: "Crypto and digital assets",
    who: "A treasury agent approves a stablecoin transfer, and a custody agent carries it out. The approval travels as a signed message before anything is signed on chain.",
    proves: ["The custody agent knows which agent approved the transfer, by a key from its own registry, and that asset, amount, network and destination are exactly what was approved.", "Each approval is for one receiver and is accepted once, so a misrouted or replayed approval is refused.", "The signature is ML-DSA-44 (NIST FIPS 204), a quantum safe layer on the agent messages that lead up to a transaction, while chains still sign with ECDSA or Ed25519.", "If you use hosted receipts, the log gives custodians and exchanges a record of who told whom to move funds, with the time VERNOT Cloud first saw it."],
    not: "VERNOT does not replace the chain's own signatures, sign transactions or hold keys to funds, and it does not make a chain quantum safe. The wallet or custody system still signs on chain. A valid signature proves who approved a transfer, not that it was wise.",
    links: [["/blog/ai-agents-crypto-digital-assets.html", "Crypto and digital assets: around the chain, not on it"], ["/blog/x402-signed-agent-requests.html", "Signed x402 paid requests (draft)"], ["/blog/ai-agents-treasury-trading.html", "Treasury and trading agents"]] },
  { key: "robotics", name: "Robotics and IoT",
    who: "A fleet manager sends a move order to a warehouse robot. The robot runs only orders signed by an operator key it trusts.",
    proves: ["A replayed order, an unknown key and a tampered order are all refused before the robot moves.", "Each order is for one robot. A copy sent to another robot is refused.", "For telemetry, an opt in stream mode signs a channel instead of every reading (spec v0.1)."],
    not: "Shown in a browser lab and in simulation, not on a production fleet. VERNOT does not make motion safe; keep your safety controller and stop logic.",
    links: [["/robots.html", "Robots: signed ROS 2 commands, with a tamper lab"], ["/high-volume.html", "High volume: batches and streams"], ["/blog/receipts-for-robot-decisions.html", "Receipts for robot decisions"]] },
];

const card = i => {
  const e = ex(i.key);
  if (!e.verified || !e.n_round_trip || e.tampered !== "bad_signature" || e.wrong_recipient !== "recipient_mismatch") throw new Error(`industries: ${i.key} example did not pass its checks`);
  return `<section class="ind" id="${i.key}">
<h2>${i.name}</h2>
<p>${i.who}</p>
<div class="ind-grid">
<figure class="ind-msg"><figcaption><b>${esc(e.message.type)}</b><span>VERNOT-J, what a model reads</span></figcaption><pre><code>${esc(JSON.stringify(e.message, null, 2))}</code></pre>
<dl class="ind-sizes"><div><dt>JSON</dt><dd>${n(e.json_bytes)} B</dd></div><div><dt>VERNOT-N</dt><dd>${n(e.n_bytes)} B</dd></div><div><dt>Signed (NQ)</dt><dd>${n(e.nq_bytes)} B</dd></div></dl>
<ul class="ind-checks"><li class="ok">Signed, sent, verified and decoded back unchanged</li><li class="no">One byte changed: refused, <code>${e.tampered}</code></li><li class="no">Sent to the wrong agent: refused, <code>${e.wrong_recipient}</code></li></ul></figure>
<div><h3>What the receiver can rely on</h3><ul class="ind-proves">${i.proves.map(p => `<li>${p}</li>`).join("")}</ul>
<h3>What it does not cover</h3><p class="soft">${i.not}</p>
<p class="ind-links">${i.links.map(([h, t]) => `<a href="${h}">${t} →</a>`).join("")}</p></div>
</div></section>`;
};

export const industries = {
  path: "industries.html", side: true,
  title: "VERNOT examples by industry: finance, freight, healthcare, defense, crypto, robotics",
  description: "One real signed agent message for each industry: finance and payments, freight, healthcare, defense and government, crypto and digital assets, robotics and IoT. Each was signed, verified and tampered with by a script, with honest limits.",
  schema: ["org", "techarticle"], crumbs: [["Examples by industry"]],
  body: `
<h1>Examples by industry</h1>
<p class="lede">The same protocol, six places it fits. Each example is a real message: a script signed it with ML-DSA-44 for one recipient, verified it, changed one byte, and sent it to the wrong agent. Every result below comes from that run.</p>
<nav class="ind-jump" aria-label="Industries">${INDUSTRIES.map(i => `<a href="#${i.key}">${i.name}</a>`).join("")}</nav>
<section class="ind-handoffs" id="handoffs">
<h2>Finance, freight and insurance: proof of every handoff</h2>
<p>In these three, one job passes through several agents and several companies before money moves. When a payment, a load or a claim is disputed, the question is always the same: which agent did what, in what order, with what numbers. A <a href="/handoff-chains.html">signed handoff chain</a> answers it with evidence the key holder cannot later deny, and that any outsider can check offline.</p>
<div class="cols3">
<div><h3>Finance and payments</h3><p>Every step from invoice intake to payment release is signed and chained: who prepared it, who approved it, what amount and payee were approved. A changed amount or a skipped approval is caught.</p></div>
<div><h3>Freight and logistics</h3><p>Rate offers, counters, tenders and handoffs between shipper, broker and carrier agents form one signed thread. The rate the carrier accepted is the rate the shipper's agent signed.</p></div>
<div><h3>Insurance</h3><p>Intake, document checks, adjuster handoffs and the settlement decision become one tamper-evident record. When a claim decision is challenged, the insurer can show each step, and a cargo insurer can check a freight trail it did not write.</p></div>
</div>
<p class="small">Non-repudiation covers what each agent signed. It does not prove the content was true, or that an agent recorded every step it took. Stamps into a receipt log add a time from a party other than the sender. No customers, certifications or regulatory requirements are claimed.</p>
</section>
${INDUSTRIES.map(card).join("\n")}
<p class="small">Sample names, numbers and ids are made up. No customers, certifications or regulatory compliance are claimed. VERNOT is at v0.1, not yet 1.0, with internal review only. Made by <code>content/code/industry-examples.mts</code> on the release candidate, ${D.generated_at.slice(0, 10)}. More in <a href="/use-cases.html">Use cases</a>.</p>`,
};
