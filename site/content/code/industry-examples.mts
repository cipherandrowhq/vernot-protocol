/**
 * Industry examples: one realistic agent message per industry, built and checked with the release candidate.
 * Each is signed as VERNOT-NQ v2 for one recipient, verified, decoded back and compared field by field.
 * Run from the reference repo root as benchmark/_industries.mts:
 *   npx tsx benchmark/_industries.mts site/vernot/content/data/industry-examples.json site/cipherandrow/content/data/industry-examples.json
 */
import { writeFileSync } from "node:fs";
import { encodeVernotN, decodeVernotN } from "../src/vernot/encoderN";
import { encodeVernotNQ2, decodeVernotNQ2, generateMLDSA44KeyPair, computeKeyId } from "../src/vernot/encoderNQ";
import { signMessage, type VernotJ } from "../src/vernot/core";

const ts = "2026-12-04T15:30:00.000Z";
const MESSAGES: Array<{ key: string; msg: Omit<VernotJ, "signature"> }> = [
  { key: "finance", msg: { id: "msg_4c1e8a07d2b9", type: "approval_granted", timestamp: ts, confidence: 0.97,
    content: "Approved: pay invoice INV-2291 to Acme Supply, $48,200.00, to the account on file ending 4417.",
    metadata: { invoice: "INV-2291", amount_usd: 48200, payee: "Acme Supply", account_last4: "4417", policy: "ap-approvals-v3" } } },
  { key: "freight", msg: { id: "msg_7f2d9b31c0aa", type: "deal_proposal", timestamp: ts, confidence: 0.9,
    content: "Offer for CHI to DAL, dry van, pickup Tuesday: $2.41 per mile plus fuel, NET-30.",
    metadata: { lane: "CHI-DAL", equipment_type: "dry_van", rate_per_mile: 2.41, fuel_surcharge: 0.58, payment_terms: "NET-30" } } },
  { key: "healthcare", msg: { id: "msg_2a90c4e1f5d3", type: "task_result", timestamp: ts, confidence: 0.88,
    content: "Prior authorization packet for request PA-55120 is complete: 4 documents attached by reference, ready for clinician review.",
    metadata: { request: "PA-55120", documents: 4, status: "ready_for_review", reviewer_role: "clinician" } } },
  { key: "defense", msg: { id: "msg_b81f03d6e7c2", type: "contract_response", timestamp: ts, confidence: null,
    content: "Response to solicitation W912-26-R-0041, CLIN 0001: unit price $1,240.00, delivery 90 days after award.",
    metadata: { contract_number: "W912-26-R-0041", clin_number: "0001", naics_code: "334511", period_of_performance: "90 days" } } },
  { key: "crypto", msg: { id: "msg_9d4b6e2a71c8", type: "approval_granted", timestamp: ts, confidence: 0.95,
    content: "Approved: move 250,000 USDC from the treasury wallet to the settlement wallet ending 9f3a on Base, before 16:00 UTC.",
    metadata: { asset: "USDC", amount: 250000, network: "base", to_address_last4: "9f3a", policy: "treasury-transfers-v2" } } },
  { key: "insurance", msg: { id: "msg_3e7a5c90d1b6", type: "approval_request", timestamp: ts, confidence: 0.91,
    content: "Claim CLM-30418, cargo water damage: 6 documents checked, recommend settling for $18,750.00 under policy CG-2207. Needs adjuster approval.",
    metadata: { claim: "CLM-30418", policy: "CG-2207", loss_type: "cargo_water_damage", amount_usd: 18750, documents: 6 } } },
  { key: "legal", msg: { id: "msg_6b2f8d41a9e3", type: "approval_granted", timestamp: ts, confidence: null,
    content: "Redline accepted for MSA-0912 section 7.2: liability cap set to 12 months of fees. Counterparty: Northwind Ltd.",
    metadata: { contract: "MSA-0912", clause: "7.2", change: "liability_cap_12_months_fees", counterparty: "Northwind Ltd" } } },
  { key: "supply-chain", msg: { id: "msg_0c9e4a7b2f15", type: "task_request", timestamp: ts, confidence: 0.93,
    content: "Release PO-77310 to Delta Components: 4,000 units of part 88-1042 at $3.15 each, deliver to plant 2 by 19 December.",
    metadata: { po: "PO-77310", supplier: "Delta Components", part: "88-1042", quantity: 4000, unit_price_usd: 3.15, deliver_by: "2026-12-19" } } },
  { key: "robotics", msg: { id: "msg_e5c7a2190b4f", type: "task_request", timestamp: ts, confidence: null,
    content: "Move to dock 3 at 0.4 m/s, then hold position.",
    metadata: { robot: "amr-12", target: "dock-3", max_speed_mps: 0.4, then: "hold" } } },
];

const same = (a: VernotJ, m: VernotJ) => a.id === m.id && a.type === m.type && a.content === m.content && a.timestamp === m.timestamp &&
  JSON.stringify(a.metadata) === JSON.stringify(m.metadata) && (a.confidence === null ? m.confidence === null : Math.abs(a.confidence - (m.confidence ?? NaN)) < 1e-4);

async function main() {
  const sender = await generateMLDSA44KeyPair();
  const receiver = await generateMLDSA44KeyPair();
  const to = await computeKeyId(receiver.publicKey);
  const out: any[] = [];
  for (const { key, msg } of MESSAGES) {
    const m = { ...msg, signature: "" } as VernotJ;
    m.signature = await signMessage(m.id, m.type, m.content, m.timestamp);
    const n = await encodeVernotN(m);
    const nq = await encodeVernotNQ2(m, sender.secretKey, sender.publicKey, to);
    const r = await decodeVernotNQ2(nq, sender.publicKey, { recipientKeyIds: [to] });
    const tampered = nq.slice(); tampered[20] ^= 1;
    const bad = await decodeVernotNQ2(tampered, sender.publicKey, { recipientKeyIds: [to] });
    const wrongTo = await decodeVernotNQ2(nq, sender.publicKey, { recipientKeyIds: ["0".repeat(63) + "2"] });
    const row = {
      key, message: msg,
      json_bytes: new TextEncoder().encode(JSON.stringify(msg)).length,
      n_bytes: n.length, nq_bytes: nq.length,
      n_round_trip: same(decodeVernotN(n), m),
      verified: r.verified && same(r.msg, m),
      tampered: bad.verified ? "accepted" : bad.rejectReason,
      wrong_recipient: wrongTo.verified ? "accepted" : wrongTo.rejectReason,
    };
    console.log(key, row.n_bytes, row.nq_bytes, row.verified, row.tampered, row.wrong_recipient);
    out.push(row);
  }
  const json = JSON.stringify({ generated_at: new Date().toISOString(), examples: out }, null, 1);
  for (const path of process.argv.slice(2)) writeFileSync(path, json); // vernot site, and the Cloud site copy
}
main().catch((e) => { console.error(e); process.exit(1); });
