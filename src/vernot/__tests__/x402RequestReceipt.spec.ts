import { describe, expect, it } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { encodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import { ReplayGuard } from "../replayGuard";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "../verifier";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../receipts/log";
import { verifyReceipt } from "../receipts/attestation";
import { fromEnvelope } from "../mcpEnvelope";
import {
  EXT_KEY, declareRequestReceipt, requestMessage, attachRequest, requestWire, bindRequest, echoMatches,
  responseMessage, attachResponse, responseInfo, bindResponse, toHeader, fromHeader,
  type PaymentPayloadLike, type HttpRequestFacts, type SettlementLike,
} from "../x402RequestReceipt";

type Kp = Awaited<ReturnType<typeof generateMLDSA44KeyPair>>;
const rec = (k: Kp): KeyRecord => ({
  key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null,
});

const te = new TextEncoder();
const URL_ = "https://api.example.com/premium-data?q=lane";
const httpReq = (body = '{"lane":"CHI-DAL"}'): HttpRequestFacts => ({ method: "POST", url: URL_, body: te.encode(body) });

// Field shapes copied from x402 v2 spec section 5.2.1 (exact scheme, EVM).
const accepted = {
  scheme: "exact", network: "eip155:84532", amount: "10000",
  asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", payTo: "0x209693Bc6afc0C5328bA36FaF03C514EF312287C",
  maxTimeoutSeconds: 60, extra: { name: "USDC", version: "2" },
};
const evmPayload = (nonce = "0xf3746613c2d920b5fdabc0856f2aeb2d4f88ee6037b8cc5d04a71a4462f13480") => ({
  signature: "0x" + "2d".repeat(65),
  authorization: {
    from: "0x857b06519E91e3A54538791bDbb0E22373e36b66", to: accepted.payTo, value: "10000",
    validAfter: "1740672089", validBefore: "1740672154", nonce,
  },
});
const settlement = (): SettlementLike => ({
  success: true, transaction: "0x" + "12".repeat(32), network: "eip155:84532", payer: "0x857b06519E91e3A54538791bDbb0E22373e36b66",
});

const newId = (p: string) => `${p}_${crypto.randomUUID().replace(/-/g, "")}`;

async function parties() {
  const [agent, server] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
  const resolver = new StaticKeyResolver([rec(agent), rec(server)]);
  const declared = declareRequestReceipt({ keyId: server.keyId, formats: ["NQ2"], required: true, log: "log.vernot.invalid/receipts/v1" })[EXT_KEY];
  return { agent, server, resolver, declared };
}
type P = Awaited<ReturnType<typeof parties>>;

/** Client: build the PaymentPayload and sign the request into it. */
async function clientPays(p: P, req = httpReq(), payload = evmPayload()): Promise<PaymentPayloadLike> {
  const base: PaymentPayloadLike = { x402Version: 2, resource: { url: URL_ }, accepted, payload, extensions: {} };
  const m = await requestMessage(req, base, newId("req"));
  const wire = await encodeVernotNQ2(m, p.agent.secretKey, p.agent.publicKey, p.declared.info.keyId);
  return attachRequest(base, p.declared, wire);
}

/** Server, before verify: what an onBeforeVerify hook would run. */
async function serverChecks(p: P, payment: PaymentPayloadLike, req: HttpRequestFacts, guard = new ReplayGuard()) {
  const wire = requestWire(payment);
  if (!wire) return { ok: false as const, reason: "request_missing" };
  if (!echoMatches(payment, p.declared)) return { ok: false as const, reason: "request_invalid" };
  const v = await verifyVernot(wire, { resolver: p.resolver, mode: "live", replayGuard: guard, recipientKeyIds: [p.server.keyId] });
  if (!v.verified) return { ok: false as const, reason: v.rejectReason! };
  const b = await bindRequest(payment, req, v.msg, v.format!);
  return b.ok ? { ...b, signer: v.keyId } : b;
}

describe("x402 request-receipt: HTTP round trip", () => {
  it("signs the request into PAYMENT-SIGNATURE and the response into PAYMENT-RESPONSE", async () => {
    const p = await parties();
    const sigHeader = toHeader(await clientPays(p));
    const payment = fromHeader<PaymentPayloadLike>(sigHeader);

    // The client echoed the server's declaration and only appended `request`.
    const echoed = (payment.extensions![EXT_KEY] as { info: Record<string, unknown> }).info;
    expect({ ...echoed, request: undefined }).toEqual({ ...p.declared.info, request: undefined });

    const checked = await serverChecks(p, payment, httpReq());
    expect(checked).toMatchObject({ ok: true, signer: p.agent.keyId });
    const requestId = (checked as { requestId: string }).requestId;

    // Handler ran, payment settled. Server signs what it delivered to the agent's key.
    const res = { status: 200, body: te.encode('{"rate":"2.10"}') };
    const s0 = settlement();
    const rw = await encodeVernotNQ2(await responseMessage(res, s0, requestId, newId("res")), p.server.secretKey, p.server.publicKey, checked.ok ? checked.signer : "");
    const respHeader = toHeader(attachResponse(s0, rw));

    // Client checks it.
    const s = fromHeader<SettlementLike>(respHeader);
    const info = responseInfo(s)!;
    const v = await verifyVernot(fromEnvelope(info.response), { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [p.agent.keyId] });
    expect(v.verified).toBe(true);
    expect(v.keyId).toBe(p.server.keyId);
    expect(await bindResponse(s, res, v.msg, requestId, { signer: v, expected: { keyIds: [v.keyId] } })).toBe(true);

    // Sizes for the proposal (base64 header values, NQ2, small bodies). Many proxies cap one header near 8 KB.
    console.log(`PAYMENT-SIGNATURE ${sigHeader.length} bytes, PAYMENT-RESPONSE ${respHeader.length} bytes`);
    expect(sigHeader.length).toBeLessThan(8192);
    expect(respHeader.length).toBeLessThan(8192);
  });
});

describe("x402 request-receipt: server refuses", () => {
  it("a request that differs from the one signed", async () => {
    const p = await parties();
    const payment = await clientPays(p);
    const mm = { ok: false, reason: "binding_mismatch" };
    expect(await serverChecks(p, payment, httpReq('{"lane":"CHI-LAX"}'))).toEqual(mm);
    expect(await serverChecks(p, payment, { ...httpReq(), method: "PUT" })).toEqual(mm);
    expect(await serverChecks(p, payment, { ...httpReq(), url: URL_ + "&all=1" })).toEqual(mm);
    expect(await serverChecks(p, payment, { ...httpReq(), body: null })).toEqual(mm);
  });

  it("a signed request moved onto other payment terms or another authorization", async () => {
    const p = await parties();
    const payment = await clientPays(p);
    const mm = { ok: false, reason: "binding_mismatch" };
    expect(await serverChecks(p, { ...payment, accepted: { ...accepted, amount: "1" } }, httpReq())).toEqual(mm);
    expect(await serverChecks(p, { ...payment, payload: evmPayload("0x" + "00".repeat(32)) }, httpReq())).toEqual(mm);
  });

  it("a replayed payment payload", async () => {
    const p = await parties();
    const payment = await clientPays(p);
    const guard = new ReplayGuard();
    expect((await serverChecks(p, payment, httpReq(), guard)).ok).toBe(true);
    expect(await serverChecks(p, payment, httpReq(), guard)).toEqual({ ok: false, reason: "replay" });
  });

  it("a payment whose echoed declaration was changed", async () => {
    const p = await parties();
    const payment = await clientPays(p);
    const e = payment.extensions![EXT_KEY] as { info: Record<string, unknown> };
    const changed = { ...payment, extensions: { [EXT_KEY]: { ...e, info: { ...e.info, required: false } } } };
    expect(await serverChecks(p, changed, httpReq())).toEqual({ ok: false, reason: "request_invalid" });
  });

  it("a request signed to another server's key", async () => {
    const p = await parties();
    const other = await generateMLDSA44KeyPair();
    const base: PaymentPayloadLike = { x402Version: 2, accepted, payload: evmPayload() };
    const w = await encodeVernotNQ2(await requestMessage(httpReq(), base, newId("req")), p.agent.secretKey, p.agent.publicKey, other.keyId);
    expect(await serverChecks(p, attachRequest(base, p.declared, w), httpReq())).toEqual({ ok: false, reason: "recipient_mismatch" });
  });

  it("a payment with no signed request, and a format the server did not declare", async () => {
    const p = await parties();
    const base: PaymentPayloadLike = { x402Version: 2, accepted, payload: evmPayload() };
    expect(await serverChecks(p, base, httpReq())).toEqual({ ok: false, reason: "request_missing" });
    const m = await requestMessage(httpReq(), base, newId("req"));
    const w = await encodeVernotNQ2(m, p.agent.secretKey, p.agent.publicKey, p.server.keyId);
    expect(() => attachRequest(base, { ...p.declared, info: { ...p.declared.info, formats: ["BQE"] } }, w)).toThrow("format_not_allowed");
  });
});

describe("x402 request-receipt: client refuses", () => {
  it("a response whose body, status, settlement or request id differ", async () => {
    const p = await parties();
    const res = { status: 200, body: te.encode('{"rate":"2.10"}') };
    const s = settlement();
    const v = await verifyVernot(
      await encodeVernotNQ2(await responseMessage(res, s, "req_1", newId("res")), p.server.secretKey, p.server.publicKey, p.agent.keyId),
      { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [p.agent.keyId] },
    );
    expect(v.verified).toBe(true);
    expect(await bindResponse(s, res, v.msg, "req_1", { signer: v, expected: { keyIds: [v.keyId] } })).toBe(true);
    expect(await bindResponse(s, { ...res, body: te.encode('{"rate":"9.99"}') }, v.msg, "req_1", { signer: v, expected: { keyIds: [v.keyId] } })).toBe(false);
    expect(await bindResponse(s, { ...res, status: 206 }, v.msg, "req_1", { signer: v, expected: { keyIds: [v.keyId] } })).toBe(false);
    expect(await bindResponse({ ...s, transaction: "0x" + "34".repeat(32) }, res, v.msg, "req_1", { signer: v, expected: { keyIds: [v.keyId] } })).toBe(false);
    expect(await bindResponse({ ...s, payer: "0x0000000000000000000000000000000000000001" }, res, v.msg, "req_1", { signer: v, expected: { keyIds: [v.keyId] } })).toBe(false);
    expect(await bindResponse(s, res, v.msg, "req_2", { signer: v, expected: { keyIds: [v.keyId] } })).toBe(false);
    // X402-1: success is signed, so a relay cannot flip it.
    expect(await bindResponse({ ...s, success: false }, res, v.msg, "req_1", { signer: v, expected: { keyIds: [v.keyId] } })).toBe(false);
  });
});

describe("x402 request-receipt: log receipts", () => {
  it("lets a third party check both messages against the log, holding only the two headers", async () => {
    const p = await parties();
    const [attester, logKey] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
    const origin = "log.vernot.invalid/receipts/v1";
    const log = new ReceiptLog({ store: new MemoryLogStore(), origin, attester: new LocalAttester({ keyPair: attester, resolver: p.resolver }), logKey });

    const payment = await clientPays(p);
    const checked = await serverChecks(p, payment, httpReq());
    if (!checked.ok) throw new Error(checked.reason);
    const res = { status: 200, body: te.encode('{"rate":"2.10"}') };
    const rw = await encodeVernotNQ2(await responseMessage(res, settlement(), checked.requestId, newId("res")), p.server.secretKey, p.server.publicKey, checked.signer);
    const reqWire = requestWire(payment)!;
    // Receipts are fetched from the log, not carried: two of them as JSON are about 15 KB.
    const receipts = [await log.attest(reqWire), await log.attest(rw)];
    const sigHeader = toHeader(payment);
    const respHeader = toHeader(attachResponse(settlement(), rw));

    // An auditor later holds the two headers plus the receipts the log served.
    const heldReq = requestWire(fromHeader<PaymentPayloadLike>(sigHeader))!;
    const heldRes = fromEnvelope(responseInfo(fromHeader<SettlementLike>(respHeader))!.response);
    const opts = { resolver: new StaticKeyResolver([rec(attester)]), logs: [{ publicKey: logKey.publicKey, origin }], signerResolver: p.resolver };
    expect((await verifyReceipt(receipts[0], heldReq, opts)).ok).toBe(true);
    expect((await verifyReceipt(receipts[1], heldRes, opts)).ok).toBe(true);
    expect((await verifyReceipt(receipts[0], heldRes, opts)).ok).toBe(false);
    console.log(`two receipts as JSON ${JSON.stringify(receipts).length} bytes`);
  });
});

describe("x402 request-receipt: BQE request to the server's encryption key", () => {
  const xwingId = async (pk: Uint8Array) =>
    Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", pk)), (b) => b.toString(16).padStart(2, "0")).join("");

  it("declares a separate X-Wing encKeyId, encrypts to it, and the server binds the decrypted request", async () => {
    const p = await parties();
    const kem = generateBQERecipientKeyPair();
    const encKeyId = await xwingId(kem.publicKey);
    expect(encKeyId).not.toBe(p.server.keyId);
    const declared = declareRequestReceipt({ keyId: p.server.keyId, encKeyId, formats: ["NQ2", "BQE"], required: true })[EXT_KEY];

    const base: PaymentPayloadLike = { x402Version: 2, accepted, payload: evmPayload() };
    const m = await requestMessage(httpReq(), base, newId("req"));
    // Encrypted to the X-Wing key the client resolved for encKeyId, never to the signing key.
    const payment = attachRequest(base, declared, await encodeVernotBQE(m, p.agent.secretKey, p.agent.publicKey, kem.publicKey));
    expect(JSON.stringify(payment)).not.toContain("CHI-DAL");
    expect(JSON.stringify(payment)).not.toContain("premium-data");

    const wire = requestWire(payment)!;
    expect(Array.from(wire.slice(38, 70), (b) => b.toString(16).padStart(2, "0")).join("")).toBe(encKeyId);
    expect(echoMatches(payment, declared)).toBe(true);
    const v = await verifyVernot(wire, { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientSecretKey: kem.secretKey });
    expect(v.verified).toBe(true);
    expect(await bindRequest(payment, httpReq(), v.msg, "BQE")).toEqual({ ok: true, requestId: m.id });
    expect(await bindRequest(payment, httpReq('{"lane":"CHI-LAX"}'), v.msg, "BQE")).toEqual({ ok: false, reason: "binding_mismatch" });

    // Another X-Wing key cannot open it.
    const other = generateBQERecipientKeyPair();
    expect((await verifyVernot(wire, { resolver: p.resolver, mode: "live", replayGuard: new ReplayGuard(), recipientSecretKey: other.secretKey })).verified).toBe(false);
  });

  it("refuses a BQE declaration without an encKeyId, or with the signing key as encKeyId", async () => {
    const p = await parties();
    expect(() => declareRequestReceipt({ keyId: p.server.keyId, formats: ["BQE"], required: true })).toThrow("encKeyId");
    expect(() => declareRequestReceipt({ keyId: p.server.keyId, encKeyId: p.server.keyId, formats: ["BQE"], required: true })).toThrow("X-Wing");
    expect(() => declareRequestReceipt({ keyId: p.server.keyId, encKeyId: "ab".repeat(32), formats: ["NQ2"], required: true })).toThrow("encKeyId");
  });
});
