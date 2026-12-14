// SPDX-License-Identifier: Apache-2.0
/**
 * Cross-language check for the x402 request-receipt extension and the WAG binding
 * (tests/test_x402_wag_interop.py runs it). Keys: TypeScript 0x61 x 32, Python 0x62 x 32.
 *
 *   x402-wag-interop.ts client                 -> TypeScript client signs a paid request (Python is the server)
 *   x402-wag-interop.ts server <file>          -> TypeScript server checks Python's request, signs the response
 *   x402-wag-interop.ts check-response <file>  -> TypeScript client checks Python's signed response
 *   x402-wag-interop.ts wag-sign <token>       -> a TypeScript message bound to this access token
 *   x402-wag-interop.ts wag-check <file>       -> TypeScript checks a Python message bound to a token
 */
import { readFileSync } from "node:fs";
import { createIdentity, publicRecord, vernot } from "../../../src/vernot/sdk";
import {
  declareRequestReceipt, requestMessage, attachRequest, requestWire, echoMatches, bindRequest,
  responseMessage, attachResponse, responseInfo, bindResponse, toHeader, fromHeader, EXT_KEY,
  type PaymentPayloadLike, type SettlementLike,
} from "../../../src/vernot/x402RequestReceipt";
import { toEnvelope } from "../../../src/vernot/mcpEnvelope";
import { checkWagCaller, wagTokenHash, WAG_ATH_KEY } from "../../../src/vernot/wag";

const seed = (b: number) => new Uint8Array(32).fill(b);
const te = new TextEncoder();
const REQ = { method: "post", url: "https://api.example.com/quote?lane=CHI-DAL", body: te.encode('{"miles":100,"note":"café ✓"}') };
const RES = { status: 200, body: te.encode('{"rate_per_mile":2.15}') };
const PAYMENT: PaymentPayloadLike = {
  x402Version: 2,
  accepted: { scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0xUSDC", payTo: "0xServer" },
  payload: { signature: "0xabc", authorization: { from: "0xClient", nonce: "0x01" } },
};
const SETTLEMENT: SettlementLike = { success: true, transaction: "0xtx", network: "eip155:8453", payer: "0xClient" };

async function main() {
  const [mode, arg] = process.argv.slice(2);
  const ts = await createIdentity({ seed: seed(0x61) });
  const py = await createIdentity({ seed: seed(0x62) });
  const v = vernot({ identity: ts, peers: [publicRecord(py, "py-agent", "acme.example")] });

  if (mode === "client") {
    const declared = declareRequestReceipt({ keyId: py.keyId, formats: ["NQ2"], required: true })[EXT_KEY];
    const msg = await requestMessage(REQ, PAYMENT, "req-ts-1");
    const env = await v.sign(msg, py.keyId);
    const payment = attachRequest(PAYMENT, declared, new Uint8Array(Buffer.from((env as { wire: string }).wire, "base64url")));
    console.log(JSON.stringify({ declared, header: toHeader(payment) }));
    return;
  }
  if (mode === "server") {
    const got = JSON.parse(readFileSync(arg, "utf8")) as { declared: never; header: string };
    const payment = fromHeader<PaymentPayloadLike>(got.header);
    const echo = echoMatches(payment, got.declared);
    const wire = requestWire(payment)!;
    const r = await v.verify(toEnvelope(wire), { anySender: true });
    const bound = r.verified ? await bindRequest(payment, REQ, r.msg, r.envelopeFormat as "NQ2") : { ok: false as const, reason: r.rejectReason };
    // The same payment with a different body must not bind.
    const other = r.verified ? await bindRequest(payment, { ...REQ, body: te.encode("{}") }, r.msg, "NQ2") : null;
    let settlement: SettlementLike | null = null;
    if (bound.ok) {
      const env = await v.sign(await responseMessage(RES, SETTLEMENT, bound.requestId, "res-ts-1"), r.keyId);
      settlement = attachResponse(SETTLEMENT, new Uint8Array(Buffer.from((env as { wire: string }).wire, "base64url")));
    }
    console.log(JSON.stringify({ echo, verified: r.verified, bound, other, header: settlement ? toHeader(settlement) : null }));
    return;
  }
  if (mode === "check-response") {
    const got = JSON.parse(readFileSync(arg, "utf8")) as { header: string; request_id: string };
    const s = fromHeader<SettlementLike>(got.header);
    const r = await v.verify(responseInfo(s)!.response, { anySender: true });
    const check = (res: typeof RES, from: string[]) =>
      bindResponse(s, res, r.msg, got.request_id, { signer: { keyId: r.keyId }, expected: { keyIds: from } });
    console.log(JSON.stringify({
      verified: r.verified, bound: r.verified && (await check(RES, [py.keyId])),
      other_body: await check({ status: 200, body: te.encode("{}") }, [py.keyId]),
      wrong_signer: await check(RES, [ts.keyId]),
    }));
    return;
  }
  if (mode === "wag-sign") {
    const msg = { id: "wag-ts-1", type: "task_request" as const, content: "rebook CHI-DAL", confidence: null,
      metadata: { [WAG_ATH_KEY]: wagTokenHash(arg) }, timestamp: new Date().toISOString(), signature: "" };
    console.log(JSON.stringify({ hash: wagTokenHash(arg), env: await v.sign(msg, py.keyId) }));
    return;
  }
  if (mode === "wag-check") {
    const got = JSON.parse(readFileSync(arg, "utf8")) as { env: unknown; token: string; claims: { iss: string; sub: string; exp: number } };
    const r = await v.verify(got.env, { anySender: true });
    const bindings = { [got.claims.iss]: { [got.claims.sub]: [py.keyId] } };
    console.log(JSON.stringify({
      hash: wagTokenHash(got.token),
      ok: checkWagCaller(r, got.claims, got.token, bindings),
      other_token: checkWagCaller(r, got.claims, got.token + "x", bindings),
    }));
    return;
  }
  throw new Error(`unknown mode ${mode}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
