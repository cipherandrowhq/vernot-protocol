// Run from the root of the VERNOT reference repo: npx tsx use-cases.mts
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "./src/vernot/encoderNQ";
import { encodeVernotBQE } from "./src/vernot/encoderBQE";
import { xwingPublicKey } from "./src/vernot/xwingKeys";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "./src/vernot/verifier";
import { ReplayGuard } from "./src/vernot/replayGuard";
import { fromEnvelope, MCP_META_KEY, toolCallMessage, attachToolCall, bindToolCall,
  toolResultMessage, attachToolResult, bindToolResultChecked } from "./src/vernot/mcpEnvelope";
import { a2aMessageToVernot, attachA2AMessage, a2aEnvelopeWire, bindA2AMessage,
  type A2AMessage } from "./src/vernot/a2aEnvelope";
import { EXT_KEY, declareRequestReceipt, requestMessage, attachRequest, requestWire,
  bindRequest, responseMessage, attachResponse, responseInfo, bindResponse,
  type PaymentPayloadLike } from "./src/vernot/x402RequestReceipt";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "./src/vernot/receipts/log";
import { verifyReceipt } from "./src/vernot/receipts/attestation";

// Shared setup: each agent has an ML-DSA-44 key; receivers trust a registry, not the message.
type Agent = Awaited<ReturnType<typeof generateMLDSA44KeyPair>> & { name: string };
const records: KeyRecord[] = [];
async function agent(name: string): Promise<Agent> {
  const k = { ...(await generateMLDSA44KeyPair()), name };
  records.push({ key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: name,
    owner: "example-bank", registered_at: "2026-12-01T00:00:00Z", expires_at: null, revoked_at: null });
  return k;
}
const guard = new ReplayGuard();
const live = (wire: Uint8Array, to: Agent, extra = {}) => verifyVernot(wire,
  { resolver: keys, mode: "live", replayGuard: guard, recipientKeyIds: [to.keyId], ...extra });
const sign = (m: object, from: Agent, to: Agent) =>
  encodeVernotNQ2(m as any, from.secretKey, from.publicKey, to.keyId);
const msg = (id: string, type: string, content: string, metadata = {}, timestamp = new Date().toISOString()) =>
  ({ id, type, content, confidence: null, metadata, timestamp, signature: "" });
const te = new TextEncoder();
const find = (wire: Uint8Array, text: string) => { // byte offset of text in the wire, or -1
  const t = te.encode(text);
  for (let i = 0; i + t.length <= wire.length; i++) if (t.every((b, j) => wire[i + j] === b)) return i;
  return -1;
};
const swapText = (wire: Uint8Array, from: string, to: string) => { // what an attacker in the middle does
  const out = wire.slice(); out.set(te.encode(to), find(wire, from)); return out;
};
const [payments, approver, other, fraud, aml, trader, fx, triage, edr, provider, payer, reviewer,
  shipper, carrier, bot, desk, coder, ci, caseworker, registry] = await Promise.all(
  ["payments-agent", "approver-agent", "other-agent", "fraud-agent", "aml-agent", "treasury-agent",
   "fx-desk", "soc-triage", "edr-server", "provider-agent", "payer-agent", "review-agent",
   "shipper-agent", "carrier-agent", "support-bot", "billing-desk", "coding-agent", "ci-server",
   "caseworker-agent", "records-agent"].map(agent));
const keys = new StaticKeyResolver(records); // after every agent is registered

// A. Payment approval: the approver acts only on the exact request, once, if it was meant for it.
const req = await sign(msg("req_a1b2c3d4e5f6", "approval_request",
  "Pay $48,500.00 to Northwind Supply, invoice 7781"), payments, approver);
console.log("A tampered", (await live(swapText(req, "48,500", "84,500"), approver)).rejectReason);
console.log("A wrong recipient", (await live(req, other)).rejectReason);
const ok = await live(req, approver);
console.log("A verified", ok.verified, ok.agentId, ok.msg.content);
console.log("A replay", (await live(req, approver)).rejectReason);
const grant = await sign(msg("resp_b2c3d4e5f6a1", "approval_granted", "Approved.",
  { in_reply_to: "req_a1b2c3d4e5f6" }), approver, payments);
const g = await live(grant, payments);
console.log("A reply", g.keyId === approver.keyId && g.msg.metadata.in_reply_to === "req_a1b2c3d4e5f6");

// B. Fraud to AML handoff over A2A: the signed case cannot be moved to another case.
const handoff: A2AMessage = { messageId: "evt_c3d4e5f6a1b2", role: "ROLE_AGENT", taskId: "case-7781",
  parts: [{ text: "Escalate: 14 transfers under $10,000 in 48 hours." }, { data: { account: "acct-...4471", score: 0.91 } }] };
const sent = attachA2AMessage(handoff, await sign(await a2aMessageToVernot(handoff, { type: "handoff" }), fraud, aml));
const vb = await live(a2aEnvelopeWire(sent)!, aml);
console.log("B moved case", (await bindA2AMessage({ ...sent, taskId: "case-9999" }, vb.msg, vb.format!)));
console.log("B bound", (await bindA2AMessage(sent, vb.msg, vb.format!)).ok, vb.agentId);

// C. Treasury: the FX desk runs only the trade the treasury agent signed.
const trade = { pair: "EUR/USD", side: "buy", notional: 2000000 };
const call = await toolCallMessage("execute_fx_trade", trade, "req_d4e5f6a1b2c3");
const params = attachToolCall({ name: "execute_fx_trade", arguments: trade }, await sign(call, trader, fx));
const vc = await live(fromEnvelope(params._meta![MCP_META_KEY]), fx);
console.log("C changed notional", await bindToolCall({ ...params, arguments: { ...trade, notional: 20000000 } }, vc.msg, vc.format!));
console.log("C bound", (await bindToolCall(params, vc.msg, vc.format!)).ok);
const fill = { content: [{ type: "text", text: "Filled 2,000,000 EUR/USD at 1.0842" }] };
const res = attachToolResult(fill, await sign(await toolResultMessage(fill, call.id, "resp_e5f6a1b2c3d4"), fx, trader));
const vr = await live(fromEnvelope(res._meta![MCP_META_KEY]), trader);
console.log("C result for another order", await bindToolResultChecked(res, vr.msg, "req_000000000000", vr.format!, { signer: vr, expected: { keyIds: [fx.keyId] } }));

// D. Security operations: a containment command is live for 5 minutes, and only once.
const iso = await toolCallMessage("isolate_host", { host: "fin-ws-0142", reason: "ransomware beacon" }, "req_f6a1b2c3d4e5");
const isoWire = await sign(iso, triage, edr);
const vd = await live(isoWire, edr, { from: triage.keyId }); // only a named sender is actionable
console.log("D verified", vd.verified, vd.actionable, (await live(isoWire, edr)).rejectReason);
const oldWire = await sign({ ...iso, id: "req_0a1b2c3d4e5f", timestamp: new Date(Date.now() - 10 * 60_000).toISOString() }, triage, edr);
console.log("D 10 minutes old", (await live(oldWire, edr)).rejectReason);
const arch = await verifyVernot(oldWire, { resolver: keys, mode: "archive", recipientKeyIds: [edr.keyId] });
console.log("D archive", arch.verified, arch.actionable);

// E. Harvest now, decrypt later: encrypt the record to the auditor with X-Wing (X25519 + ML-KEM-768).
const auditSeed = crypto.getRandomValues(new Uint8Array(32)); // auditor's X-Wing secret
const statement = "Account 4471 statement, Nov 2026: closing balance $1,284,330.17";
const sealed = await encodeVernotBQE(msg("doc_1b2c3d4e5f6a", "agent_output", statement), payments.secretKey, payments.publicKey, xwingPublicKey(auditSeed));
console.log("E plaintext on the wire", find(sealed, "1,284,330") !== -1);
const ve = await verifyVernot(sealed, { resolver: keys, mode: "live", replayGuard: guard, recipientSecretKey: auditSeed });
console.log("E auditor", ve.verified, ve.decrypted, ve.msg.content === statement);
const wrong = await verifyVernot(sealed, { resolver: keys, mode: "live", replayGuard: new ReplayGuard(), recipientSecretKey: crypto.getRandomValues(new Uint8Array(32)) });
console.log("E wrong key", wrong.verified, wrong.rejectReason);

// F. Receipts: a third party logs the hash; the text never leaves you. Pass an anchor with requireAnchor to date it by outside TSAs.
const [attesterKey, logKey] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
const log = new ReceiptLog({ store: new MemoryLogStore(), origin: "log.example.test/receipts/v1", logKey,
  attester: new LocalAttester({ keyPair: attesterKey, resolver: keys }) });
const receipt = await log.attest(req);
const proof = await verifyReceipt(receipt, req, {
  resolver: new StaticKeyResolver([{ ...records[0], key_id: attesterKey.keyId, public_key: attesterKey.publicKey, agent_id: "attester" }]),
  logs: [{ publicKey: logKey.publicKey, origin: "log.example.test/receipts/v1" }], signerResolver: keys });
console.log("F receipt", proof.ok, JSON.stringify(receipt).includes("Northwind"));
// Years later the payments key is revoked; the receipt's time still proves the request came first.
const revoked = new StaticKeyResolver(records.map(r => r.agent_id === "payments-agent" ? { ...r, revoked_at: new Date(Date.now() + 60_000).toISOString() } : r));
const later = await verifyVernot(req, { resolver: revoked, mode: "archive", trustedTime: proof.ok ? proof.trustedTime : undefined, recipientKeyIds: [approver.keyId] });
console.log("F after revocation", later.verified, later.actionable);

// G. x402 procurement: the server signs a hash of the quote it delivered for the payment.
const declared = declareRequestReceipt({ keyId: fx.keyId, formats: ["NQ2"], required: true })[EXT_KEY];
const http = { method: "POST", url: "https://supplier.example/quote", body: new TextEncoder().encode('{"sku":"1182","qty":40}') };
const pay: PaymentPayloadLike = { x402Version: 2, accepted: { scheme: "exact", network: "eip155:84532", amount: "10000" }, payload: { signature: "0x2d" } };
const paid = attachRequest(pay, declared, await sign(await requestMessage(http, pay, "req_1c2d3e4f5a6b"), trader, fx));
const vx = await live(requestWire(paid)!, fx);
const body = { status: 200, body: new TextEncoder().encode('{"unit_price":12.5}') };
const settle = { success: true, transaction: "0x" + "12".repeat(32), network: "eip155:84532" };
const settled = attachResponse(settle, await sign(await responseMessage(body, settle, vx.msg.id, "resp_2d3e4f5a6b1c"), fx, trader));
const vs = await live(fromEnvelope(responseInfo(settled)!.response), trader);
const swapped = { ...body, body: new TextEncoder().encode('{"unit_price":15.0}') };
const fromFx = { signer: vs, expected: { keyIds: [fx.keyId] } }; // the response must come from the supplier's key
console.log("G", (await bindRequest(paid, http, vx.msg, vx.format!)).ok, await bindResponse(settled, body, vs.msg, vx.msg.id, fromFx), await bindResponse(settled, swapped, vs.msg, vx.msg.id, fromFx));

// Shared receipt helper for H to M.
const attestAndCheck = async (wire: Uint8Array) => {
  const r = await log.attest(wire);
  return verifyReceipt(r, wire, { resolver: new StaticKeyResolver([{ ...records[0], key_id: attesterKey.keyId,
    public_key: attesterKey.publicKey, agent_id: "attester" }]), logs: [{ publicKey: logKey.publicKey, origin: "log.example.test/receipts/v1" }], signerResolver: keys });
};

// H. Healthcare prior authorization: the request is encrypted to the payer; the answer is signed and tied to it.
const payerSeed = crypto.getRandomValues(new Uint8Array(32));
const pa = await encodeVernotBQE(msg("req_3e4f5a6b1c2d", "approval_request", "Prior auth: MRI lumbar spine, CPT 72148, member M-20931"),
  provider.secretKey, provider.publicKey, xwingPublicKey(payerSeed));
const vh = await verifyVernot(pa, { resolver: keys, mode: "live", replayGuard: guard, recipientSecretKey: payerSeed });
const ans = await live(await sign(msg("resp_4f5a6b1c2d3e", "approval_granted", "Approved, ref PA-55120", { in_reply_to: vh.msg.id }), payer, provider), provider);
console.log("H", find(pa, "72148") === -1, vh.verified, ans.keyId === payer.keyId && ans.msg.metadata.in_reply_to === "req_3e4f5a6b1c2d");

// I. Legal and compliance: a review agent's finding, logged with a trusted time.
const finding = await sign(msg("doc_5a6b1c2d3e4f", "agent_output", "Clause 14.2 lowers the liability cap from $2,000,000 to $200,000."), reviewer, approver);
const fi = await attestAndCheck(finding);
console.log("I", fi.ok, fi.ok && fi.trustedTime.length > 0);

// J. Freight: a rate confirmation the carrier can hold the shipper to.
const rc = await sign(msg("deal_6b1c2d3e4f5a", "deal_accept", "Rate confirmed: $2.41/mile, CHI to DAL, pickup Dec 8.",
  { rate_per_mile: 2.41, payment_terms: "NET-30" }), shipper, carrier);
console.log("J", (await live(swapText(rc, "2.41/mile", "1.41/mile"), carrier)).rejectReason, (await live(rc, carrier)).verified);

// K. Customer support handoff over A2A: the bot's summary cannot be replayed into another customer's chat.
const ho: A2AMessage = { messageId: "evt_1c2d3e4f5a6b", role: "ROLE_AGENT", contextId: "chat-30417",
  parts: [{ text: "Customer verified by email. Refund of $49 approved by policy R-4." }] };
const hs = attachA2AMessage(ho, await sign(await a2aMessageToVernot(ho, { type: "handoff" }), bot, desk));
const vk = await live(a2aEnvelopeWire(hs)!, desk);
console.log("K", (await bindA2AMessage({ ...hs, contextId: "chat-99999" }, vk.msg, vk.format!)).ok, (await bindA2AMessage(hs, vk.msg, vk.format!)).ok);

// L. Coding agents over MCP: CI deploys only what the agent signed, and the agent trusts only CI's own result.
const dep = { service: "payments-api", ref: "a1b2c3d", env: "staging" };
const dc = await toolCallMessage("deploy", dep, "req_2d3e4f5a6b1c");
const dp = attachToolCall({ name: "deploy", arguments: dep }, await sign(dc, coder, ci));
const vl = await live(fromEnvelope(dp._meta![MCP_META_KEY]), ci);
const prodSwap = await bindToolCall({ ...dp, arguments: { ...dep, env: "production" } }, vl.msg, vl.format!);
const done = { content: [{ type: "text", text: "Deployed a1b2c3d to staging" }] };
const forged = attachToolResult(done, await sign(await toolResultMessage(done, dc.id, "resp_3e4f5a6b1c2d"), other, coder));
const vf = await live(fromEnvelope(forged._meta![MCP_META_KEY]), coder);
console.log("L", prodSwap.ok, (await bindToolCall(dp, vl.msg, vl.format!)).ok, vf.verified, vf.keyId === ci.keyId);

// M. Government records: a decision stays provable after the signing key is retired.
const dec = await sign(msg("doc_6b1c2d3e4f5a", "agent_output", "Permit P-2026-1183 approved under rule 7(b)."), caseworker, registry);
const dm = await attestAndCheck(dec);
const retired = new StaticKeyResolver(records.map(r => r.agent_id === "caseworker-agent" ? { ...r, revoked_at: new Date(Date.now() + 60_000).toISOString() } : r));
const vm = await verifyVernot(dec, { resolver: retired, mode: "archive", trustedTime: dm.ok ? dm.trustedTime : undefined, recipientKeyIds: [registry.keyId] });
const noTime = await verifyVernot(dec, { resolver: new StaticKeyResolver(records.map(r => r.agent_id === "caseworker-agent" ? { ...r, revoked_at: "2026-12-01T00:00:01Z" } : r)), mode: "archive", recipientKeyIds: [registry.keyId] });
console.log("M", vm.verified, vm.actionable, noTime.verified);
