import { describe, expect, it } from "vitest";
import docs from "../../../test-vectors/ap2-v0.2-doc-mandates.json";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import { StaticKeyResolver, type KeyRecord } from "../verifier";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../receipts/log";
import { splitChain, resolveClaims, sdHash, verifyChain } from "../commerce/sdjwt";
import { parseCompactJws, verifyJws, hashAscii, generateJoseSigner } from "../commerce/jose";
import { mandateEvidence, receiptEvidence, closedMandateRefs, AP2_DEFAULT_ALGS } from "../commerce/ap2";
import { witness, checkEvidence, EvidenceIndex } from "../commerce/evidence";
import { ap2Parties, openCheckout, openPayment, closedCheckout, closedPayment, checkoutJwt, receipt, sampleCheckout, type Ap2Parties } from "./commerceFixtures";

const ES = AP2_DEFAULT_ALGS;
const rootOf = (p: Ap2Parties) => () => p.user.publicJwk;

describe("AP2 v0.2 published examples (docs/ap2)", () => {
  for (const kind of ["checkout", "payment"] as const) {
    it(`${kind}: agent hop verifies with the open mandate's cnf key and binds by sd_hash`, async () => {
      const hops = splitChain(docs[`${kind}_chain`]);
      expect(hops).toHaveLength(2);
      const open = resolveClaims(hops[0]);
      const item0 = (open.delegate_payload as Record<string, unknown>[])[0];
      expect(item0.vct).toBe(`mandate.${kind}.open.1`);
      const cnf = (item0.cnf as { jwk: Record<string, string> }).jwk;
      const v = await verifyJws(parseCompactJws(hops[1].issuerJwt), ES, () => ({ kty: cnf.kty, crv: cnf.crv, x: cnf.x, y: cnf.y }));
      expect(v.ok && v.alg).toBe("ES256");
      expect(v.ok && v.quantumSafe).toBe(false);
      expect(hops[1].payload.sd_hash).toBe(sdHash(hops[0]));
    });
  }

  it("checkout_hash is the hash of checkout_jwt, and the payment mandate's transaction_id names the same checkout", () => {
    const c = (resolveClaims(splitChain(docs.checkout_chain)[1]).delegate_payload as Record<string, string>[])[0];
    const p = (resolveClaims(splitChain(docs.payment_chain)[1]).delegate_payload as Record<string, string>[])[0];
    expect(hashAscii(c.checkout_jwt)).toBe(c.checkout_hash);
    expect(p.transaction_id).toBe(c.checkout_hash);
  });

  it("fails closed when the root key is not known (the docs do not publish it)", async () => {
    const r = await verifyChain(docs.checkout_chain, { allowedAlgs: ES, rootKey: () => null });
    expect(r).toEqual({ ok: false, hop: 0, reason: "key_unknown" });
  });

  it("refuses a published chain with one disclosure altered: it no longer matches any signed digest", () => {
    const hops = splitChain(docs.checkout_chain);
    const t = hops[1];
    const d = t.disclosures[0];
    const altered = { ...t, disclosures: [d.slice(0, -2) + (d.endsWith("A") ? "BB" : "AA"), ...t.disclosures.slice(1)] };
    expect(() => resolveClaims(t)).not.toThrow();
    expect(() => resolveClaims(altered)).toThrow(/invalid_message/);
  });
});

describe("AP2 mandates to evidence", () => {
  it("human not present checkout: verifies the chain, the merchant's Checkout JWT, and links by checkout_hash", async () => {
    const p = await ap2Parties();
    const jwt = await checkoutJwt(p, sampleCheckout());
    const pres = await closedCheckout(p, await openCheckout(p), jwt);
    const r = await mandateEvidence(pres, { kind: "checkout", allowedAlgs: ES, rootKey: rootOf(p), merchantKey: () => p.merchant.publicJwk, now: Math.floor(Date.now() / 1000) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.evidence.links.checkout_hash).toBe(hashAscii(jwt));
    expect(r.evidence.links.closed_mandate).toBe(closedMandateRefs(pres).sdk);
    expect(r.evidence.links.open_mandate).toBeTruthy();
    expect(r.evidence.signatures.map((s) => [s.role, s.alg, s.quantum_safe])).toEqual([["user", "ES256", false], ["agent", "ES256", false], ["merchant", "ES256", false]]);
    expect(JSON.stringify(r.evidence)).not.toContain("SuperShoe");
  });

  it("works unchanged when AP2 parties sign with ML-DSA-44 (JOSE AKP keys)", async () => {
    const p = await ap2Parties("ML-DSA-44");
    const jwt = await checkoutJwt(p, sampleCheckout());
    const pres = await closedCheckout(p, await openCheckout(p), jwt);
    const r = await mandateEvidence(pres, { kind: "checkout", allowedAlgs: ["ES256", "ML-DSA-44"], rootKey: rootOf(p), merchantKey: () => p.merchant.publicJwk });
    expect(r.ok && r.evidence.signatures.every((s) => s.alg === "ML-DSA-44" && s.quantum_safe)).toBe(true);
  });

  it("payment mandate links to the checkout through transaction_id", async () => {
    const p = await ap2Parties();
    const jwt = await checkoutJwt(p, sampleCheckout());
    const pres = await closedPayment(p, await openPayment(p), hashAscii(jwt));
    const r = await mandateEvidence(pres, { kind: "payment", allowedAlgs: ES, rootKey: rootOf(p) });
    expect(r.ok && r.evidence.links.transaction_id).toBe(hashAscii(jwt));
    expect(r.ok && r.evidence.artifact).toBe("payment_mandate");
  });

  it("refuses: wrong merchant key, swapped checkout_jwt, agent hop signed by another key, algorithm outside policy", async () => {
    const p = await ap2Parties();
    const open = await openCheckout(p);
    const jwt = await checkoutJwt(p, sampleCheckout());
    const other = await generateJoseSigner("ES256");
    const pres = await closedCheckout(p, open, jwt);
    const base = { kind: "checkout" as const, allowedAlgs: ES, rootKey: rootOf(p) };
    expect(await mandateEvidence(pres, { ...base, merchantKey: () => other.publicJwk })).toMatchObject({ ok: false, reason: "merchant_bad_signature" });

    const swapped = await closedCheckout(p, open, await checkoutJwt(p, sampleCheckout("chk_other", 1)));
    const [, closedSwapped] = swapped.split("~~");
    const [o0] = pres.split("~~");
    // Splice the other closed hop's disclosures under this hop's signed payload.
    const mixed = `${o0}~~${pres.split("~~")[1].split("~")[0]}~${closedSwapped.split("~").slice(1).join("~")}`;
    expect((await mandateEvidence(mixed, base)).ok).toBe(false);

    const impostor = { ...p, agent: other };
    const forged = await closedCheckout(impostor, open, jwt);
    expect(await mandateEvidence(forged, base)).toMatchObject({ ok: false, hop: 1, reason: "bad_signature" });

    expect(await mandateEvidence(pres, { ...base, allowedAlgs: ["EdDSA"] })).toMatchObject({ ok: false, reason: "alg_not_allowed" });
  });

  it("refuses an agent hop bound to a different open mandate, even with a valid signature", async () => {
    const p = await ap2Parties();
    const [openA, openB] = [await openCheckout(p), await openCheckout(p)];
    const presB = await closedCheckout(p, openB, await checkoutJwt(p, sampleCheckout()));
    const spliced = `${openA.slice(0, -1)}~~${presB.split("~~")[1]}`;
    const r = await mandateEvidence(spliced, { kind: "checkout", allowedAlgs: ES, rootKey: rootOf(p) });
    expect(r).toMatchObject({ ok: false, hop: 1, reason: "binding_mismatch" });
  });

  it("refuses a disclosure nobody signed for", async () => {
    const p = await ap2Parties();
    const pres = await closedCheckout(p, await openCheckout(p), await checkoutJwt(p, sampleCheckout()));
    const extra = btoa(JSON.stringify(["c2FsdA", "price", 1])).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    const r = await mandateEvidence(`${pres}${extra}~`, { kind: "checkout", allowedAlgs: ES, rootKey: rootOf(p) });
    expect(r).toMatchObject({ ok: false, reason: "invalid_message" });
  });

  it("refuses an expired open mandate when checked live", async () => {
    const p = await ap2Parties();
    const pres = await closedCheckout(p, await openCheckout(p), await checkoutJwt(p, sampleCheckout()));
    const r = await mandateEvidence(pres, { kind: "checkout", allowedAlgs: ES, rootKey: rootOf(p), now: Math.floor(Date.now() / 1000) + 7200 });
    expect(r).toMatchObject({ ok: false, reason: "expired" });
  });
});

describe("AP2 receipts and the double spend check", () => {
  it("accepts both reference forms AP2 v0.2 uses and stores the SDK form", async () => {
    const p = await ap2Parties();
    const pres = await closedCheckout(p, await openCheckout(p), await checkoutJwt(p, sampleCheckout()));
    const refs = closedMandateRefs(pres);
    const o = { kind: "checkout" as const, allowedAlgs: ES, issuerKey: () => p.merchant.publicJwk, presentation: pres };
    const a = await receiptEvidence(await receipt(p.merchant, "merchant.example", refs.sdk, "Success", { order_id: "ord_1" }), o);
    const b = await receiptEvidence(await receipt(p.merchant, "merchant.example", refs.spec, "Success", { order_id: "ord_1" }), o);
    expect(a.ok && a.referenceForm).toBe("sdk");
    expect(b.ok && b.referenceForm).toBe("spec");
    expect(a.ok && b.ok && a.evidence.links.receipt_reference === b.evidence.links.receipt_reference).toBe(true);
    expect(await receiptEvidence(await receipt(p.merchant, "merchant.example", "bm90LWl0", "Success", { order_id: "x" }), o)).toMatchObject({ ok: false, reason: "reference_mismatch" });
    expect(a.ok && a.evidence.links.order_ref).not.toContain("ord_1");
  });

  it("flags one open mandate used for two live checkouts, and clears it after a rejection receipt", async () => {
    const p = await ap2Parties();
    const open = await openCheckout(p);
    const idx = new EvidenceIndex();
    const presA = await closedCheckout(p, open, await checkoutJwt(p, sampleCheckout("chk_a")));
    const presB = await closedCheckout(p, open, await checkoutJwt(p, sampleCheckout("chk_b")));
    const opts = { kind: "checkout" as const, allowedAlgs: ES, rootKey: rootOf(p) };
    const a = await mandateEvidence(presA, opts), b = await mandateEvidence(presB, opts);
    if (!a.ok || !b.ok) throw new Error("setup");
    idx.add(a.evidence); idx.add(b.evidence);
    const openRef = a.evidence.links.open_mandate!;
    expect(b.evidence.links.open_mandate).toBe(openRef);
    expect(idx.openMandateUses(openRef).doubleSpend).toBe(true);

    const rej = await receiptEvidence(await receipt(p.merchant, "merchant.example", closedMandateRefs(presA).sdk, "Error"), { kind: "checkout", allowedAlgs: ES, issuerKey: () => p.merchant.publicJwk, presentation: presA });
    if (!rej.ok) throw new Error("receipt");
    idx.add(rej.evidence);
    expect(idx.openMandateUses(openRef)).toMatchObject({ doubleSpend: false, live: [b.evidence.links.closed_mandate] });
  });
});

describe("witnessed AP2 evidence in the receipt log", () => {
  const rec = (k: { keyId: string; publicKey: Uint8Array }): KeyRecord => ({
    key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "w", owner: "o",
    registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null,
  });

  it("signs, logs and later re-checks the record against the mandate the merchant kept", async () => {
    const p = await ap2Parties();
    const pres = await closedCheckout(p, await openCheckout(p), await checkoutJwt(p, sampleCheckout()));
    const ev = await mandateEvidence(pres, { kind: "checkout", allowedAlgs: ES, rootKey: rootOf(p) });
    if (!ev.ok) throw new Error("setup");
    const [merchantW, attester, logKey] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
    const resolver = new StaticKeyResolver([rec(merchantW)]);
    const origin = "log.vernot.invalid/receipts/v1";
    const log = new ReceiptLog({ store: new MemoryLogStore(), origin, attester: new LocalAttester({ keyPair: attester, resolver }), logKey });
    const w = await witness(ev.evidence, merchantW, log);
    expect(w.receipt).not.toBeNull();
    const receipts = { resolver: new StaticKeyResolver([rec(attester)]), logs: [{ publicKey: logKey.publicKey, origin }], signerResolver: resolver };
    const ok = await checkEvidence(w.wire, w.receipt, { resolver, receipts, artifact: pres });
    expect(ok.ok && ok.evidence.links.checkout_hash).toBe(ev.evidence.links.checkout_hash);
    expect(ok.ok && ok.receipt?.trustedTime).toBeTruthy();

    expect(await checkEvidence(w.wire, w.receipt, { resolver, receipts, artifact: pres + "x" })).toMatchObject({ ok: false, reason: "artifact_mismatch" });
    const bad = w.wire.slice(); bad[20] ^= 1;
    expect((await checkEvidence(bad, w.receipt, { resolver, receipts })).ok).toBe(false);
  });
});
