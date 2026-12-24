import { describe, expect, it } from "vitest";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import { ReplayGuard } from "../replayGuard";
import { StaticKeyResolver, type KeyRecord } from "../verifier";
import { PaymentUnprovenError, requestReceiptFetch, requestReceiptServer, type RequestReceiptServerOptions } from "../x402Adapter";
import { EXT_KEY, fromHeader, toHeader, type PaymentPayloadLike, type SettlementLike } from "../x402RequestReceipt";

// A stand-in for the x402 SDK that calls the hooks the way @x402/core 2.35.0 does. The real SDK and
// facilitator are exercised by harness/commerce/x402-testnet.mts, which needs the network.
type Kp = Awaited<ReturnType<typeof generateMLDSA44KeyPair>>;
const rec = (k: Kp, agent_id: string): KeyRecord => ({
  key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id, owner: "o",
  registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null,
});
const te = new TextEncoder();
const accepted = { scheme: "exact", network: "eip155:84532", amount: "10000", asset: "0x03", payTo: "0x20", maxTimeoutSeconds: 60, extra: {} };
const URL_ = "https://shop.example/quote?lane=1";

type Tamper = { header?: (h: string) => string; settlement?: (s: Record<string, any>) => void; body?: string; dropReceiptHeader?: boolean; dropDeclaration?: boolean; hangUp?: boolean; cutBody?: boolean; afterSigning?: () => void; status?: number };

async function setup(over: Partial<RequestReceiptServerOptions> = {}, noBodyReader = false) {
  const [buyer, shop, stranger] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
  const resolver = new StaticKeyResolver([rec(buyer, "buyer"), rec(shop, "shop")]);
  const refused: string[] = [], exchanges: unknown[] = [];
  const raw = new WeakMap<object, Uint8Array>();
  const s = requestReceiptServer({
    identity: shop, resolver, onRefused: (r, d) => void refused.push(`${r}:${d}`), onExchange: (x) => void exchanges.push(x), responseStatus: () => 200,
    ...(noBodyReader ? {} : { requestBody: (a: object) => raw.get(a) ?? null }), ...over,
  });

  /** One HTTP exchange against the server hooks. */
  const serve = async (r: Request, t: Tamper = {}): Promise<Response> => {
    const required = { x402Version: 2, accepts: [accepted], ...(t.dropDeclaration ? {} : { extensions: s.declaration }) };
    let h = r.headers.get("PAYMENT-SIGNATURE");
    if (!h) return new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": toHeader(required) } });
    if (t.header) h = t.header(h);
    const body = new Uint8Array(await r.arrayBuffer()), size = body.length;
    const adapter = { getMethod: () => r.method, getUrl: () => r.url.split("#")[0], getHeader: (n: string) => (n === "content-length" && size ? String(size) : r.headers.get(n) ?? undefined) };
    if (body.length) raw.set(adapter, body);
    const abort = await s.extension.hooks.onBeforeVerify(null, { paymentPayload: fromHeader(h), transportContext: { request: { adapter } } });
    if (abort) return new Response(JSON.stringify(abort), { status: 402 });
    const answer = te.encode('{"quote":"19.90"}');
    const settlement: Record<string, any> = { success: true, transaction: "0x12", network: accepted.network, payer: "0x85" };
    const ext = await s.extension.enrichSettlementResponse(null, { result: settlement, transportContext: { request: { adapter }, responseBody: answer } });
    if (ext) settlement.extensions = { [EXT_KEY]: ext };
    t.settlement?.(settlement);
    if (t.cutBody) {
      const cut = new ReadableStream({ pull(c) { c.error(new TypeError("terminated")); } });
      return new Response(cut, { status: 200, headers: { "PAYMENT-RESPONSE": toHeader(settlement as SettlementLike) } });
    }
    if (t.hangUp) throw new TypeError("socket hang up");
    return new Response(r.method === "HEAD" ? null : t.body ?? answer, { status: t.status ?? 200, headers: t.dropReceiptHeader ? {} : { "PAYMENT-RESPONSE": toHeader(settlement as SettlementLike) } });
  };

  let last = "";
  /** The paying side, as wrapFetchWithPayment does it: ask, read the 402, build the payment, ask again. */
  const pay = (t: Tamper = {}, o: Partial<{ identity: Kp; server: { agentId: string; owner: string } }> = {}) => requestReceiptFetch({
    identity: o.identity ?? buyer, resolver, ...(o.server ? { server: o.server } : {}),
    client: () => { const ext: any[] = []; return { ext, registerExtension(e: never) { ext.push(e); return this; } }; },
    fetch: (async (r: Request) => serve(r, t)) as unknown as typeof fetch,
    wrapFetch: (f, client) => async (input) => {
      const r = input as Request, retry = r.clone();
      const first = await f(r);
      if (first.status !== 402) return first;
      const required = fromHeader<{ extensions?: Record<string, unknown> }>(first.headers.get("PAYMENT-REQUIRED")!);
      let p: PaymentPayloadLike = { x402Version: 2, accepted, payload: { signature: "0x2d", nonce: crypto.randomUUID() }, extensions: structuredClone(required.extensions ?? {}) } as PaymentPayloadLike;
      for (const e of client.ext) p = await e.enrichPaymentPayload(p, required);
      t.afterSigning?.();
      last = toHeader(p);
      const signed = new Request(retry, { headers: { "PAYMENT-SIGNATURE": last } });
      return f(signed);
    },
  });
  return { buyer, shop, stranger, resolver, serve, pay, refused, exchanges, last: () => last };
}
const post = { method: "POST", body: '{"lane": "CHI-DAL"}' };

describe("x402 adapter", () => {
  it("signs a GET and a POST both ways and hands both messages to onExchange once", async () => {
    const w = await setup();
    for (const init of [undefined, post]) {
      const { response, proof } = await w.pay({}, { server: { agentId: "shop", owner: "o" } })(URL_, init);
      expect(response.status).toBe(200);
      expect(proof).toMatchObject({ ok: true, serverKeyId: w.shop.keyId });
    }
    expect(w.exchanges).toHaveLength(2);
    expect(w.refused).toEqual([]);
  });

  it("refuses a replay, an unknown buyer, a stripped request and one moved to another payment", async () => {
    const w = await setup();
    await w.pay()(URL_, post);
    const paid = w.last();
    expect((await w.serve(new Request(URL_, { ...post, headers: { "PAYMENT-SIGNATURE": paid } }))).status).toBe(402);
    await w.pay({}, { identity: w.stranger })(URL_, post);
    await w.pay({ header: (h) => { const p = fromHeader<any>(h); delete p.extensions[EXT_KEY].info.request; return toHeader(p); } })(URL_, post);
    await w.pay({ header: (h) => { const p = fromHeader<any>(h); p.payload = fromHeader<any>(paid).payload; return toHeader(p); } })(URL_, post);
    expect(w.refused.map((r) => r.split(":")[0])).toEqual(["request_replayed", "request_signature_invalid", "request_missing", "request_binding_mismatch"]);
    expect(w.exchanges).toHaveLength(1);
  });

  it("refuses a body other than the one signed", async () => {
    const w = await setup({ requestBody: () => te.encode('{"lane": "CHI-LAX"}') });
    expect((await w.pay()(URL_, post)).response.status).toBe(402);
    expect(w.refused[0]).toMatch(/^request_binding_mismatch/);
  });

  it("refuses a POST when the server cannot read the raw body, instead of accepting it unchecked", async () => {
    const w = await setup({}, true);
    expect((await w.pay()(URL_, post)).response.status).toBe(402);
    expect(w.refused).toEqual(["request_body_unavailable:request_body_unavailable"]);
    expect((await w.pay()(URL_)).proof).toMatchObject({ ok: true });
  });

  it("lets a buyer without VERNOT pay when signing is optional, and signs nothing for it", async () => {
    const w = await setup({ required: false });
    const { response } = await w.pay({ header: (h) => { const p = fromHeader<any>(h); delete p.extensions; return toHeader(p); } })(URL_);
    expect(response.status).toBe(200);
    expect(w.exchanges).toHaveLength(0);
  });

  it("tells the buyer when the paid answer is unsigned, changed, or signed for another call", async () => {
    const w = await setup();
    const ok = await w.pay()(URL_);
    const old = fromHeader<any>(ok.response.headers.get("PAYMENT-RESPONSE")!).extensions;
    const reason = async (t: Tamper) => { const { proof } = await w.pay(t)(URL_); return proof && !proof.ok ? proof.reason : proof; };
    expect(await reason({ settlement: (s) => { delete s.extensions; } })).toBe("response_missing");
    expect(await reason({ body: '{"quote":"1.00"}' })).toBe("response_binding_mismatch");
    expect(await reason({ settlement: (s) => { s.extensions = old; } })).toBe("response_binding_mismatch");
  });

  it("does not pay a shop other than the one the buyer named", async () => {
    const w = await setup();
    await expect(w.pay({}, { server: { agentId: "other", owner: "o" } })(URL_)).rejects.toThrow("wrong_signer");
    expect(w.exchanges).toHaveLength(0);
  });

  it("does not pay an unsigned shop when the buyer named one, and still pays it when none is named", async () => {
    const w = await setup({ required: false });
    await expect(w.pay({ dropDeclaration: true }, { server: { agentId: "shop", owner: "o" } })(URL_)).rejects.toThrow("extension_missing");
    expect(w.last()).toBe("");
    expect((await w.pay({ dropDeclaration: true })(URL_)).response.status).toBe(200);
  });

  it("still returns the signed response when onExchange throws, rejects or never finishes", async () => {
    for (const [onExchange, fails] of [[() => { throw new Error("db"); }, 1], [() => Promise.reject(new Error("db")), 1], [() => new Promise<void>(() => {}), 0]] as const) {
      const errors: unknown[] = [];
      const w = await setup({ onExchange, onExchangeError: (e) => void errors.push(e) });
      expect((await w.pay()(URL_)).proof).toMatchObject({ ok: true });
      await new Promise((r) => setTimeout(r));
      expect(errors).toHaveLength(fails);
    }
  });

  it("keeps the buyer's signed request when a paid call comes back with no proof or a refusal", async () => {
    const w = await setup();
    const kept = { ok: false, requestId: expect.any(String), request: expect.any(Uint8Array) };
    expect((await w.pay({ dropReceiptHeader: true })(URL_)).proof).toMatchObject({ ...kept, reason: "response_missing" });
    expect((await w.pay({ settlement: (s) => { s.success = false; } })(URL_)).proof).toMatchObject({ ...kept, reason: "response_missing" });
    const refusing = await setup({ requestBody: () => te.encode("other") });
    expect((await refusing.pay()(URL_, post)).proof).toMatchObject({ ...kept, reason: "not_settled" });
  });

  it("signs the status the handler returned, and the empty body a HEAD caller sees", async () => {
    const w = await setup({ responseStatus: () => 201 });
    expect((await w.pay({ status: 201 })(URL_)).proof).toMatchObject({ ok: true });
    const h = await setup();
    expect((await h.pay()(URL_, { method: "HEAD" })).proof).toMatchObject({ ok: true });
  });

  it("refuses a request signed before this server started, so a restart does not reopen replays", async () => {
    const w = await setup();
    await w.pay()(URL_);
    const later = Date.now() + 1000, real = Date.now;
    Date.now = () => later;
    try {
      const refused: string[] = [];
      const again = requestReceiptServer({ identity: w.shop, resolver: w.resolver, responseStatus: () => 200, onRefused: (_r, d) => void refused.push(d) });
      const adapter = { getMethod: () => "GET", getUrl: () => URL_ };
      expect(await again.extension.hooks.onBeforeVerify(null, { paymentPayload: fromHeader(w.last()), transportContext: { request: { adapter } } })).toMatchObject({ abort: true });
      expect(refused).toEqual(["stale"]);
    } finally { Date.now = real; }
  });

  it("signs the URL without its fragment, which the server never sees", async () => {
    const w = await setup();
    expect((await w.pay()(`${URL_}#top`)).proof).toMatchObject({ ok: true });
  });

  it("refuses a request with a body the server's reader missed", async () => {
    const w = await setup({ requestBody: () => null });
    expect((await w.pay()(URL_, post)).response.status).toBe(402);
    expect(w.refused).toEqual(["request_body_unavailable:request_body_unavailable"]);
  });

  it("still returns the signed response when the error callback throws too", async () => {
    const boom = () => { throw new Error("boom"); };
    const asyncBoom = async () => { throw new Error("async boom"); };
    for (const [onExchange, onExchangeError] of [[boom, boom], [() => Promise.reject(new Error("db")), boom], [boom, asyncBoom]]) {
      const w = await setup({ onExchange, onExchangeError });
      expect((await w.pay()(URL_)).proof).toMatchObject({ ok: true });
      await new Promise((r) => setTimeout(r)); // an unhandled rejection here fails the run
    }
  });

  it("hands back the signed request when the connection drops after paying, and not when it never paid", async () => {
    const w = await setup();
    const e = await w.pay({ hangUp: true })(URL_).catch((x) => x);
    expect(e).toBeInstanceOf(PaymentUnprovenError);
    expect(e).toMatchObject({ requestId: expect.any(String), request: expect.any(Uint8Array), cause: expect.objectContaining({ message: "socket hang up" }) });
    const other = await w.pay({}, { server: { agentId: "other", owner: "o" } })(URL_).catch((x) => x);
    expect(other).not.toBeInstanceOf(PaymentUnprovenError);
  });

  it("will not build an in memory replay guard where the clock reads zero, as in Workers global scope", async () => {
    const w = await setup();
    const o = { identity: w.shop, resolver: w.resolver, responseStatus: () => 200 }, real = Date.now;
    Date.now = () => 0;
    try {
      expect(() => requestReceiptServer(o)).toThrow("replayGuard");
      expect(() => requestReceiptServer({ ...o, replayGuard: new ReplayGuard() })).not.toThrow();
    } finally { Date.now = real; }
  });

  it("hands back both messages when the answer is cut off after the payment settled", async () => {
    const w = await setup();
    const e = await w.pay({ cutBody: true })(URL_).catch((x) => x);
    expect(e).toBeInstanceOf(PaymentUnprovenError);
    expect(e).toMatchObject({ request: expect.any(Uint8Array), response: expect.any(Uint8Array), cause: expect.objectContaining({ message: "terminated" }) });
  });

  it("does not say a payment may have settled when it was signed but never sent", async () => {
    const w = await setup();
    const e = await w.pay({ afterSigning: () => { throw new Error("over budget"); } })(URL_).catch((x) => x);
    expect(e).not.toBeInstanceOf(PaymentUnprovenError);
    expect(e.message).toBe("over budget");
    expect(w.exchanges).toHaveLength(0);
  });
});
