/**
 * Plugs the `request-receipt` extension (docs/spec/x402/extension-request-receipt.md) into the
 * official x402 v2 SDK over HTTP: a server extension for `x402ResourceServer.registerExtension`
 * and a fetch wrapper for the paying client.
 *
 * Types are structural, so this file adds no x402 dependency. Checked against @x402/core 2.35.0;
 * harness/commerce/x402-testnet.mts runs it against the public x402 test facilitator.
 */
import { encodeVernotNQ2 } from "./encoderNQ";
import { ReplayGuard } from "./replayGuard";
import { verifyVernot, type KeyResolver } from "./verifier";
import { signerOk, type ExpectedSigner } from "./signer";
import { freshId } from "./sdk";
import {
  EXT_KEY, attachRequest, bindRequest, bindResponse, declareRequestReceipt, echoMatches, fromHeader, requestMessage,
  requestWire, responseInfo, responseMessage,
  type DeclarationInfo, type ExtensionEntry, type HttpRequestFacts, type PaymentPayloadLike, type SettlementLike,
} from "./x402RequestReceipt";
import { fromEnvelope, toEnvelope } from "./mcpEnvelope";

export interface X402Identity { publicKey: Uint8Array; secretKey: Uint8Array; keyId: string }

interface HttpAdapterLike { getMethod(): string; getUrl(): string; getHeader?(name: string): string | undefined }
interface TransportLike { request?: { adapter?: HttpAdapterLike }; responseBody?: Uint8Array }
interface VerifyContextLike { paymentPayload: unknown; transportContext?: unknown }
interface SettleContextLike { result: unknown; transportContext?: unknown }

/** Abort reasons, spec section 8, plus `request_body_unavailable` when the server gave no way to read the raw body. */
export type RequestRefusal =
  | "request_missing" | "request_invalid" | "request_signature_invalid" | "request_replayed"
  | "request_binding_mismatch" | "request_body_unavailable";

export interface RequestReceiptServerOptions {
  identity: X402Identity;
  resolver: KeyResolver;
  /** Default true: a payment without a signed request is refused. */
  required?: boolean;
  /** Origin of the receipt log, if the server attests to one. */
  log?: string;
  /**
   * Pass one with a shared store if you run more than one instance, on Workers or on serverless.
   * The default lives in memory and refuses requests stamped before it was built, so a restart does
   * not forget them. Two costs: a paid request that arrives on a cold instance is refused and must be
   * signed again, and one from a buyer whose clock runs fast (up to 30 s) can pass twice around a restart.
   * A guard with a `store` that survives, or with both `notBeforeMs` and an `aheadLog`, closes the second.
   * So does `notBeforeMs: Date.now() + 30_000`, which refuses every request for the first 30 s.
   */
  replayGuard?: ReplayGuard;
  /**
   * The raw request body bytes. x402 adapters expose only the parsed body, and the client signs
   * the bytes it sent. Without this, any method other than GET or HEAD is refused.
   * Return null only for "no body": null for a request whose headers announce one is refused.
   */
  requestBody?: (adapter: HttpAdapterLike) => Promise<Uint8Array | null> | Uint8Array | null;
  /** The absolute URL the client called. Set it behind a proxy that changes scheme or host. */
  requestUrl?: (adapter: HttpAdapterLike) => string;
  /**
   * The status the handler returned. It is signed, and x402 does not pass it to extensions. Record it
   * in the handler or in middleware inside the payment middleware: `@x402/hono` clears `c.res` before
   * it settles, so reading `c.res.status` here always gives 200.
   */
  responseStatus: (adapter: HttpAdapterLike) => number;
  /**
   * Both wires, once the payment settled: store them or submit them to a receipt log. The response
   * does not wait for it, so on Workers pass your promise to `waitUntil`.
   */
  onExchange?: (x: { requestId: string; signerKeyId: string; request: Uint8Array; response: Uint8Array; settlement: SettlementLike }) => void | Promise<void>;
  /** `onExchange` threw or rejected. Default: `console.error`. The buyer still gets the signed response. */
  onExchangeError?: (e: unknown) => void | Promise<void>;
  /** The VERNOT code behind a refusal, for logs. */
  onRefused?: (reason: RequestRefusal, detail: string) => void;
}

const adapterOf = (t: unknown): HttpAdapterLike | undefined => (t as TransportLike | undefined)?.request?.adapter;

/** The headers say a body was sent. */
const announcesBody = (a: HttpAdapterLike): boolean =>
  Number(a.getHeader?.("content-length") ?? 0) > 0 || !!a.getHeader?.("transfer-encoding");

/**
 * `declaration` goes in the route's `extensions`; `extension` in `registerExtension`.
 *
 * Use it with flows that settle after the handler ran (the `exact` default). An `upfront` flow
 * settles before there is a body to sign, so the buyer gets `response_missing` every time.
 */
export function requestReceiptServer(o: RequestReceiptServerOptions) {
  const declaration = declareRequestReceipt({
    keyId: o.identity.keyId, formats: ["NQ2"], required: o.required ?? true, ...(o.log ? { log: o.log } : {}),
  });
  const declared = declaration[EXT_KEY];
  // Workers global scope reads the clock as 0, which would leave the start time check open.
  if (!o.replayGuard && Date.now() === 0) throw new Error("requestReceiptServer: no clock here, pass replayGuard with a shared store");
  const guard = o.replayGuard ?? new ReplayGuard({ notBeforeMs: Date.now() });
  // One adapter object lives for one HTTP request, so entries go away with it, settled or not.
  const accepted = new WeakMap<object, { requestId: string; signerKeyId: string; wire: Uint8Array }>();

  const refuse = (reason: RequestRefusal, detail: string = reason) => {
    o.onRefused?.(reason, detail);
    return { abort: true as const, reason, message: reason };
  };

  const extension = {
    key: EXT_KEY,
    hooks: {
      onBeforeVerify: async (_declaration: unknown, ctx: VerifyContextLike) => {
        const payment = ctx.paymentPayload as PaymentPayloadLike;
        const adapter = adapterOf(ctx.transportContext);
        if (!adapter) return refuse("request_invalid", "no_http_transport");
        let wire: Uint8Array | null;
        try { wire = requestWire(payment); } catch { return refuse("request_invalid", "bad_envelope"); }
        if (!wire) return declared.info.required ? refuse("request_missing") : undefined;
        if (!echoMatches(payment, declared)) return refuse("request_invalid", "echo_changed");

        const method = adapter.getMethod().toUpperCase();
        let body: Uint8Array | null = null;
        if (o.requestBody) body = await o.requestBody(adapter);
        else if (method !== "GET" && method !== "HEAD") return refuse("request_body_unavailable");
        if (!body?.length && announcesBody(adapter)) return refuse("request_body_unavailable");

        const v = await verifyVernot(wire, { mode: "live", resolver: o.resolver, replayGuard: guard, recipientKeyIds: [o.identity.keyId] });
        if (!v.verified) {
          const why = v.rejectReason ?? "bad_signature";
          return refuse(why === "replay" ? "request_replayed" : why === "wrong_recipient" ? "request_invalid" : "request_signature_invalid", why);
        }
        const b = await bindRequest(payment, { method, url: o.requestUrl?.(adapter) ?? adapter.getUrl(), body }, v.msg, v.format!);
        if (!b.ok) return refuse(b.reason === "binding_mismatch" ? "request_binding_mismatch" : "request_invalid", b.reason);
        accepted.set(adapter, { requestId: b.requestId, signerKeyId: v.keyId, wire });
        return undefined;
      },
    },
    enrichSettlementResponse: async (_declaration: unknown, ctx: SettleContextLike): Promise<unknown> => {
      const adapter = adapterOf(ctx.transportContext);
      const req = adapter && accepted.get(adapter);
      const settlement = ctx.result as SettlementLike;
      const responseBody = (ctx.transportContext as TransportLike | undefined)?.responseBody;
      // No body yet means the payment settled before the handler ran: nothing was delivered to sign.
      if (!adapter || !req || !settlement.success || !responseBody) return undefined;
      // A HEAD caller never sees the body the handler wrote.
      const noBody = !responseBody.length || adapter.getMethod().toUpperCase() === "HEAD";
      const res = { status: o.responseStatus(adapter), body: noBody ? null : new Uint8Array(responseBody) };
      const m = await responseMessage(res, settlement, req.requestId, freshId("res"));
      const response = await encodeVernotNQ2(m, o.identity.secretKey, o.identity.publicKey, req.signerKeyId);
      const failed = (e: unknown) => {
        const broken = (e2: unknown) => console.error("x402 onExchangeError failed", e2);
        if (!o.onExchangeError) return console.error("x402 onExchange failed", e);
        try { Promise.resolve(o.onExchangeError(e)).catch(broken); } catch (e2) { broken(e2); }
      };
      try {
        Promise.resolve(o.onExchange?.({ requestId: req.requestId, signerKeyId: req.signerKeyId, request: req.wire, response, settlement })).catch(failed);
      } catch (e) { failed(e); }
      return { info: { response: toEnvelope(response) } };
    },
  };
  return { declaration, extension };
}

export type ResponseProof =
  | { ok: true; requestId: string; request: Uint8Array; response: Uint8Array; serverKeyId: string; settlement: SettlementLike }
  | { ok: false; reason: "not_settled" | "response_missing" | "response_signature_invalid" | "wrong_signer" | "response_binding_mismatch"; requestId: string; request: Uint8Array };

/** The call failed after the signed payment was sent: it may have settled. Keep `request`, and `response` if it arrived, as evidence. */
export class PaymentUnprovenError extends Error {
  constructor(readonly requestId: string, readonly request: Uint8Array, cause: unknown, readonly response?: Uint8Array) {
    super("the call failed after the payment was sent; it may have settled", { cause });
    this.name = "PaymentUnprovenError";
  }
}

interface ClientLike { registerExtension(e: never): unknown }

export interface RequestReceiptFetchOptions<C extends ClientLike> {
  identity: X402Identity;
  resolver: KeyResolver;
  /** Builds a fresh x402Client for each call, so two calls in flight never share a signed request. */
  client: () => C;
  /** `wrapFetchWithPayment` from @x402/fetch. */
  wrapFetch: (f: typeof fetch, client: C) => (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  fetch?: typeof fetch;
  /** Who the server must be: nobody else, signed or not, is paid. Set it when you know: the key in a 402 answer is only a hint. */
  server?: ExpectedSigner;
}

const bytesOf = async (r: Request | Response): Promise<Uint8Array | null> => {
  const b = new Uint8Array(await r.clone().arrayBuffer());
  return b.length ? b : null;
};

/**
 * Pays with x402, signing the request. `proof` is null when nothing was signed: no payment was asked
 * for, or the server does not use this extension. Otherwise it says whether the signed response checks
 * out. If the connection drops after the payment was sent, it throws PaymentUnprovenError. A failed proof does not throw: the payment may have settled, and the caller needs the response
 * and its own signed request. `not_settled` is a 402 answer to the payment, which is only the server's word.
 */
export function requestReceiptFetch<C extends ClientLike>(o: RequestReceiptFetchOptions<C>) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<{ response: Response; proof: ResponseProof | null }> => {
    const request = new Request(input, init);
    const facts: HttpRequestFacts = { method: request.method, url: request.url.split("#")[0], body: await bytesOf(request) };
    let sent: { requestId: string; wire: Uint8Array; serverKeyId: string } | null = null;

    const client = o.client();
    client.registerExtension({
      key: EXT_KEY,
      enrichPaymentPayload: async (payment: PaymentPayloadLike, required: { extensions?: Record<string, unknown> }) => {
        const declared = required.extensions?.[EXT_KEY] as ExtensionEntry<DeclarationInfo> | undefined;
        if (!declared) {
          if (o.server) throw new Error("extension_missing: this server did not say who it is");
          return payment;
        }
        const { keyId, formats, version } = declared.info;
        if (version !== 1 || !formats.includes("NQ2")) throw new Error("format_not_allowed");
        const rec = await o.resolver.resolve(keyId);
        if (!rec || rec.algorithm !== "ML-DSA-44") throw new Error("unknown_key: the server's key is not one this client trusts");
        if (o.server && !signerOk({ signer: { keyId, agentId: rec.agent_id, owner: rec.owner }, expected: o.server })) throw new Error("wrong_signer");
        const m = await requestMessage(facts, payment, freshId("req"));
        const wire = await encodeVernotNQ2(m, o.identity.secretKey, o.identity.publicKey, keyId);
        sent = { requestId: m.id, wire, serverKeyId: keyId };
        return attachRequest(payment, declared, wire);
      },
    } as never);

    const taken = () => sent as { requestId: string; wire: Uint8Array; serverKeyId: string } | null;
    let response: Response;
    let handedOver = false;
    const send: typeof fetch = (i, init) => {
      if (new Headers(init?.headers ?? (i instanceof Request ? i.headers : undefined)).has("PAYMENT-SIGNATURE")) handedOver = true;
      return (o.fetch ?? fetch)(i, init);
    };
    try { response = await o.wrapFetch(send, client)(request); } catch (e) {
      const t = taken();
      throw t && handedOver ? new PaymentUnprovenError(t.requestId, t.wire, e) : e;
    }
    const s = taken();
    const header = response.headers.get("PAYMENT-RESPONSE");
    if (!s) return { response, proof: null };
    let settlement: SettlementLike;
    const fail = (reason: Extract<ResponseProof, { ok: false }>["reason"]) => ({ response, proof: { ok: false as const, reason, requestId: s.requestId, request: s.wire } });
    const unproven = response.status === 402 ? "not_settled" : "response_missing";
    if (!header) return fail(unproven);
    try { settlement = fromHeader<SettlementLike>(header); } catch { return fail("response_missing"); }
    if (!settlement.success) return fail(unproven);
    const info = responseInfo(settlement);
    if (!info) return fail("response_missing");

    let wire: Uint8Array;
    try { wire = fromEnvelope(info.response); } catch { return fail("response_signature_invalid"); }
    // in_reply_to is fresh per call, so an old response cannot pass; the guard only satisfies live mode.
    const v = await verifyVernot(wire, { mode: "live", resolver: o.resolver, replayGuard: new ReplayGuard(), recipientKeyIds: [o.identity.keyId] });
    if (!v.verified) return fail("response_signature_invalid");
    const from = { signer: { keyId: v.keyId }, expected: { keyIds: [s.serverKeyId] } };
    if (!signerOk(from)) return fail("wrong_signer");
    let body: Uint8Array | null;
    try { body = await bytesOf(response); } catch (e) { throw new PaymentUnprovenError(s.requestId, s.wire, e, wire); }
    if (!(await bindResponse(settlement, { status: response.status, body }, v.msg, s.requestId, from))) return fail("response_binding_mismatch");
    return { response, proof: { ok: true, requestId: s.requestId, request: s.wire, response: wire, serverKeyId: v.keyId, settlement } };
  };
}
