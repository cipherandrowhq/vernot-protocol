import { describe, expect, it } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { StaticKeyResolver } from "../verifier";
import { generateJoseSigner, hashAscii, b64url, signCompactJws } from "../commerce/jose";
import { signCheckout, verifyCheckout, verifyMerchantAuthorization, verifyCosignature, checkoutEvidence, ucpCheckoutJwt, merchantPayload, ucpCapability, UCP_CAPABILITY } from "../commerce/ucp";
import { verifyAcpRequest, acpEvidence, ACP_EXTENSION } from "../commerce/acp";
import { mandateEvidence, AP2_DEFAULT_ALGS } from "../commerce/ap2";
import { EvidenceIndex } from "../commerce/evidence";
import { x402Evidence } from "../commerce";
import { ap2Parties, openCheckout, openPayment, closedCheckout, closedPayment, sampleCheckout } from "./commerceFixtures";
import { jcs } from "../jcs";

const te = new TextEncoder();

async function merchant(hybrid = false) {
  const es = await generateJoseSigner("ES256", "merchant_2026");
  const id = await createIdentity({ hybrid });
  const resolver = new StaticKeyResolver([publicRecord(id, "merchant.example", "Merchant")]);
  return { es, id, resolver, keys: [es.publicJwk], vernot: { alg: id.alg, secretKey: id.secretKey, publicKey: id.publicKey } };
}

describe("UCP: dev.vernot.commerce.evidence", () => {
  it("declares a vendor capability that extends checkout", () => {
    const cap = ucpCapability("2026-12-24", { log: "log.vernot.invalid/receipts/v1" })[UCP_CAPABILITY][0];
    expect(cap.extends).toBe("dev.ucp.shopping.checkout");
    expect(UCP_CAPABILITY).toBe("dev.vernot.commerce.evidence");
    // UCP namespace rule: the spec URL origin must match the namespace authority.
    expect(new URL(cap.spec).hostname).toBe("vernot.dev");
  });

  for (const hybrid of [false, true]) {
    it(`merchant ES256 and VERNOT ${hybrid ? "hybrid ML-DSA-44 + Ed25519" : "ML-DSA-44"} cosignature both verify`, async () => {
      const m = await merchant(hybrid);
      const signed = await signCheckout(sampleCheckout(), { merchant: m.es, vernot: m.vernot });
      const r = await verifyCheckout(signed, { keys: m.keys, resolver: m.resolver, negotiated: true });
      expect(r.ok).toBe(true);
      expect(r.cosign).toMatchObject({ ok: true, alg: hybrid ? "MLDSA44-Ed25519" : "ML-DSA-44" });
    });
  }

  it("stays compatible: an ES256-only verifier following the UCP pseudocode still accepts the cosigned checkout", async () => {
    const m = await merchant();
    const signed = await signCheckout(sampleCheckout(), { merchant: m.es, vernot: m.vernot });
    expect((await verifyMerchantAuthorization(signed, m.keys)).ok).toBe(true);
    // ...and that signature also covers the cosignature: swapping it breaks ES256 too.
    const other = await signCheckout(sampleCheckout("chk_zzz"), { merchant: m.es, vernot: m.vernot });
    const swapped = { ...signed, vernot: other.vernot };
    expect((await verifyMerchantAuthorization(swapped, m.keys)).ok).toBe(false);
    expect(await verifyCosignature(swapped, m.resolver)).toMatchObject({ ok: false, reason: "checkout_mismatch" });
  });

  it("refuses a changed price under both signatures", async () => {
    const m = await merchant();
    const signed = await signCheckout(sampleCheckout(), { merchant: m.es, vernot: m.vernot });
    const cheaper = { ...signed, totals: [{ type: "subtotal", amount: 1 }, { type: "total", amount: 1 }] };
    const r = await verifyCheckout(cheaper, { keys: m.keys, resolver: m.resolver, negotiated: true });
    expect(r.merchant.ok).toBe(false);
    expect(r.cosign).toMatchObject({ ok: false, reason: "checkout_mismatch" });
  });

  it("once negotiated, stripping the cosignature does not downgrade the session to ES256 alone", async () => {
    const m = await merchant();
    const plain = await signCheckout(sampleCheckout(), { merchant: m.es, vernot: m.vernot });
    const { vernot: _v, ap2: _a, ...rest } = plain;
    // Someone holding only the ES256 key re-signs the checkout without the cosignature.
    const resigned = { ...rest, ap2: { merchant_authorization: await signCompactJws(m.es, {}, merchantPayload(rest), true) } };
    expect((await verifyMerchantAuthorization(resigned, m.keys)).ok).toBe(true);
    expect((await verifyCheckout(resigned, { keys: m.keys, resolver: m.resolver, negotiated: true })).ok).toBe(false);
    // Not negotiated: plain UCP + AP2 behaviour is unchanged.
    expect((await verifyCheckout(resigned, { keys: m.keys, resolver: m.resolver, negotiated: false })).ok).toBe(true);
  });

  it("refuses a cosignature from a key the platform does not trust", async () => {
    const m = await merchant(), stranger = await merchant();
    const signed = await signCheckout(sampleCheckout(), { merchant: m.es, vernot: stranger.vernot });
    expect((await verifyCosignature(signed, m.resolver)).ok).toBe(false);
  });
});

describe("one purchase across UCP, AP2, x402 and ACP", () => {
  it("joins the UCP checkout, both AP2 mandates and the x402 payment by checkout_hash", async () => {
    const m = await merchant();
    const p = await ap2Parties();
    const signed = await signCheckout(sampleCheckout(), { merchant: m.es, vernot: m.vernot });
    const v = await verifyCheckout(signed, { keys: m.keys, resolver: m.resolver, negotiated: true });
    if (!v.merchant.ok) throw new Error("setup");
    const ucpEv = checkoutEvidence(signed, "merchant.example", "2026-08-25", v.merchant, v.cosign);

    // AP2 inside UCP: the Checkout JWT is the merchant_authorization with its payload put back.
    const jwt = ucpCheckoutJwt(signed);
    const cm = await mandateEvidence(await closedCheckout(p, await openCheckout(p), jwt), {
      kind: "checkout", allowedAlgs: AP2_DEFAULT_ALGS, rootKey: () => p.user.publicJwk, merchantKey: () => m.es.publicJwk,
    });
    const pm = await mandateEvidence(await closedPayment(p, await openPayment(p), hashAscii(jwt)), {
      kind: "payment", allowedAlgs: AP2_DEFAULT_ALGS, rootKey: () => p.user.publicJwk,
    });
    if (!cm.ok || !pm.ok) throw new Error(`ap2 ${JSON.stringify([cm, pm])}`);
    const x = await x402Evidence({ x402Version: 2, accepted: { scheme: "exact", network: "eip155:8453", amount: "19900" }, payload: { signature: "0x00" } }, { network: "eip155:8453", checkoutHash: hashAscii(jwt) });

    const idx = new EvidenceIndex();
    const unrelated = await mandateEvidence(await closedCheckout(p, await openCheckout(p), await (async () => {
      const s = await signCheckout(sampleCheckout("chk_other"), { merchant: m.es, vernot: m.vernot }); return ucpCheckoutJwt(s);
    })()), { kind: "checkout", allowedAlgs: AP2_DEFAULT_ALGS, rootKey: () => p.user.publicJwk });
    for (const e of [ucpEv, cm.evidence, pm.evidence, x, ...(unrelated.ok ? [unrelated.evidence] : [])]) idx.add(e);

    const trail = idx.trail(ucpEv.links.checkout_hash!);
    expect(trail.map((e) => `${e.protocol}:${e.artifact}`).sort()).toEqual(["ap2:checkout_mandate", "ap2:payment_mandate", "ucp:checkout", "x402:payment_payload"]);
    expect(ucpEv.signatures.map((s) => s.quantum_safe)).toEqual([false, true]);
  });

  it("ACP: the extension carries a reverse domain name, as rfc.extensions.md asks of third parties", () => {
    expect(ACP_EXTENSION.name).toBe("dev.vernot.commerce.evidence");
  });

  it("ACP: verifies the Signature header (Ed25519 and ES256) and joins delegate_payment to checkout_complete", async () => {
    const now = Date.parse("2026-12-04T08:00:00Z");
    for (const alg of ["EdDSA", "ES256"] as const) {
      const agent = await generateJoseSigner(alg);
      const body = { payment_method: { type: "card" }, allowance: { reason: "one_time", max_amount: 19900, currency: "usd", checkout_session_id: "cs_123", merchant_id: "acme", expires_at: "2026-12-04T09:00:00Z" }, risk_signals: [], metadata: {} };
      const headers = { signature: b64url(await agent.sign(te.encode(jcs(body)))), Timestamp: "2026-12-04T07:59:30Z" };
      const o = { key: agent.publicJwk, alg, allowed: ["EdDSA", "ES256"], now };
      const ok = await verifyAcpRequest({ headers, body }, o);
      expect(ok.ok).toBe(true);
      expect(await verifyAcpRequest({ headers, body: { ...body, allowance: { ...body.allowance, max_amount: 999999 } } }, o)).toMatchObject({ ok: false, reason: "bad_signature" });
      expect(await verifyAcpRequest({ headers, body }, { ...o, now: now + 3_600_000 })).toMatchObject({ ok: false, reason: "stale" });
      expect(await verifyAcpRequest({ headers, body }, { ...o, allowed: ["ES384"] })).toMatchObject({ ok: false, reason: "alg_not_allowed" });
      expect(await verifyAcpRequest({ headers: { Timestamp: headers.Timestamp }, body }, o)).toMatchObject({ ok: false, reason: "signature_missing" });
      if (!ok.ok) return;

      const idx = new EvidenceIndex();
      const dp = acpEvidence("delegate_payment", { merchant: "acme", apiVersion: "2026-04-17", body, verdict: ok });
      const dpr = acpEvidence("delegate_payment_response", { merchant: "acme", apiVersion: "2026-04-17", body: { id: "vt_01J", created: "2026-12-04T08:00:00Z" }, sessionId: "cs_123" });
      const done = acpEvidence("checkout_complete", { merchant: "acme", apiVersion: "2026-04-17", body: { payment_data: { handler_id: "seller_pm_123", instrument: { type: "seller_backed_saved_card", credential: { type: "spt", token: "vt_01J" } } } }, sessionId: "cs_123", outcome: "completed" });
      const other = acpEvidence("checkout_complete", { merchant: "acme", apiVersion: "2026-04-17", body: { payment_data: { handler_id: "card_tokenized", instrument: { type: "card", credential: { type: "spt", token: "vt_99" } } } }, sessionId: "cs_999" });
      [dp, dpr, done, other].forEach((e) => idx.add(e));
      // The token alone joins the payment to the checkout it paid for, in the 2026-04-17 shape and the older flat one.
      expect(done.links.payment_ref).toBe(dpr.links.payment_ref);
      expect(acpEvidence("checkout_complete", { merchant: "acme", apiVersion: "2025-09-29", body: { payment_data: { token: "vt_01J", provider: "stripe" } }, sessionId: "cs_123" }).links.payment_ref).toBe(dpr.links.payment_ref);
      expect(idx.trail(dp.links.session_ref!).map((e) => e.artifact).sort()).toEqual(["checkout_complete", "delegate_payment", "delegate_payment_response"]);
      expect(JSON.stringify(idx.trail(dp.links.session_ref!))).not.toContain("cs_123");
    }
  });
});
