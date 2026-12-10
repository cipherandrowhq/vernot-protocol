// Run from the root of the VERNOT reference repo: npx tsx how-to-use.mts
import { encodeVernotN, decodeVernotN } from "./src/vernot/encoderN";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "./src/vernot/encoderNQ";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "./src/vernot/verifier";
import { ReplayGuard } from "./src/vernot/replayGuard";
import { toEnvelope, fromEnvelope, MCP_META_KEY, toolCallMessage, attachToolCall, bindToolCall,
  toolResultMessage, attachToolResult, bindToolResultChecked } from "./src/vernot/mcpEnvelope";
import { a2aMessageToVernot, attachA2AMessage, a2aEnvelopeWire, bindA2AMessage,
  type A2AMessage } from "./src/vernot/a2aEnvelope";
import { EXT_KEY, declareRequestReceipt, requestMessage, attachRequest, requestWire, echoMatches,
  bindRequest, responseMessage, attachResponse, responseInfo, bindResponse,
  type PaymentPayloadLike } from "./src/vernot/x402RequestReceipt";

// Setup: one key pair per agent. Receivers look keys up in a registry they trust.
const [buyer, seller] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
const rec = (k: typeof buyer, agent_id: string): KeyRecord => ({
  key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id, owner: "acme",
  registered_at: "2026-12-01T00:00:00Z", expires_at: null, revoked_at: null,
});
const keys = new StaticKeyResolver([rec(buyer, "buyer-bot"), rec(seller, "seller-bot")]);
const guard = new ReplayGuard(); // production: one shared store with expiry
const verify = (wire: Uint8Array, me: string, from = me === seller.keyId ? buyer.keyId : seller.keyId) => // the expected sender
  verifyVernot(wire, { resolver: keys, mode: "live", replayGuard: guard, recipientKeyIds: [me], from });
const sign = (m: object, from: typeof buyer, to: typeof buyer) =>
  encodeVernotNQ2(m as any, from.secretKey, from.publicKey, to.keyId);
const now = () => new Date().toISOString();

// 1. J and N are two views of one message.
const j = {
  id: "resp_3f9a0c12be44", type: "approval_granted",
  content: "Approved. Book the load at $2.41/mile.", confidence: 0.95,
  metadata: { rate_per_mile: 2.41, payment_terms: "NET-30" }, timestamp: now(), signature: "",
};
const n = await encodeVernotN(j);   // bytes, for the wire and storage
const back = decodeVernotN(n);      // the same message, as JSON again
console.log(JSON.stringify(j).length, n.length, back.metadata.rate_per_mile === 2.41);

// 2. Sign once. Signed bytes are the N body plus recipient, key id and signature.
const signed = await sign({ ...j, id: "req_5b20c9e1f377", type: "task_request" }, buyer, seller);
const envelope = toEnvelope(signed); // JSON form: { vernot, format, key_id, wire }
console.log(signed.length, envelope.format, JSON.stringify(envelope).length);

// 3. Verify either form. Give the model r.msg, never the envelope.
const r = await verify(fromEnvelope(envelope), seller.keyId);
console.log(r.verified, r.actionable, r.agentId, r.msg.content);

// 4. A reply: check who signed it and that it answers your message.
const reply = await sign({
  id: "resp_9c41d2e07a15", type: "task_result", content: "Booked.", confidence: null,
  metadata: { in_reply_to: "req_5b20c9e1f377" }, timestamp: now(), signature: "",
}, seller, buyer);
const rr = await verify(reply, buyer.keyId);
console.log(rr.verified && rr.keyId === seller.keyId && rr.msg.metadata.in_reply_to === "req_5b20c9e1f377");

// 5. MCP: sign a tools/call into params._meta, check it on the server, sign the result back.
const args = { load: "L-2201", rate: 2.41 };
const call = await toolCallMessage("book_load", args, "req_7d1e0b44a2c9");
const params = attachToolCall({ name: "book_load", arguments: args }, await sign(call, buyer, seller));
const vc = await verify(fromEnvelope(params._meta![MCP_META_KEY]), seller.keyId);
const run = await bindToolCall(params, vc.msg, vc.format!); // run.arguments are what was signed
const out = { content: [{ type: "text", text: "Booked L-2201" }] };
const result = attachToolResult(out,
  await sign(await toolResultMessage(out, call.id, "resp_1a2b3c4d5e6f"), seller, buyer));
const vr = await verify(fromEnvelope(result._meta![MCP_META_KEY]), buyer.keyId);
const ok = (await bindToolResultChecked(result, vr.msg, call.id, vr.format!, { signer: vr, expected: { keyIds: [seller.keyId] } })).ok;
console.log(run.ok, ok);

// 6. A2A: sign the message into metadata["vernot/envelope"].
const msg: A2AMessage = {
  messageId: "evt_0c9f3a1b2d4e", role: "ROLE_AGENT", contextId: "ctx-88",
  parts: [{ text: "Load L-2201 is booked." }],
};
const sent = attachA2AMessage(msg, await sign(await a2aMessageToVernot(msg), seller, buyer));
const va = await verify(a2aEnvelopeWire(sent)!, buyer.keyId);
console.log(sent.extensions, (await bindA2AMessage(sent, va.msg, va.format!)).ok);

// 7. x402 (draft request-receipt): the buyer signs the paid request,
//    the server signs what it delivered.
const declared = declareRequestReceipt({ keyId: seller.keyId, formats: ["NQ2"], required: true })[EXT_KEY];
const http = { method: "POST", url: "https://api.example.com/rates?lane=CHI-DAL",
  body: new TextEncoder().encode('{"lane":"CHI-DAL"}') };
const pay: PaymentPayloadLike = { x402Version: 2,
  accepted: { scheme: "exact", network: "eip155:84532", amount: "10000" }, payload: { signature: "0x2d" } };
const paid = attachRequest(pay, declared,
  await sign(await requestMessage(http, pay, "req_e4f5a6b7c8d9"), buyer, seller));
const vx = await verify(requestWire(paid)!, seller.keyId);
const bound = echoMatches(paid, declared) && (await bindRequest(paid, http, vx.msg, vx.format!)).ok;
const res = { status: 200, body: new TextEncoder().encode('{"rate":2.41}') };
const settle = { success: true, transaction: "0x" + "12".repeat(32), network: "eip155:84532" };
const settled = attachResponse(settle,
  await sign(await responseMessage(res, settle, "req_e4f5a6b7c8d9", "resp_0f1e2d3c4b5a"), seller, buyer));
const vs = await verify(fromEnvelope(responseInfo(settled)!.response), buyer.keyId);
console.log(bound, await bindResponse(settled, res, vs.msg, "req_e4f5a6b7c8d9", { signer: vs, expected: { keyIds: [seller.keyId] } }));
