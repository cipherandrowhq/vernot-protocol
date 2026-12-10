// SPDX-License-Identifier: Apache-2.0
/**
 * Cross-language check for the commerce bindings (tests/test_commerce_interop.py runs it).
 *   npx tsx kit/vernot-py/scripts/commerce-interop.ts make          -> AP2, UCP, ACP, x402 artifacts made by TypeScript, with TS evidence
 *   npx tsx kit/vernot-py/scripts/commerce-interop.ts check <file>  -> TS verdicts and evidence for artifacts Python made
 * The VERNOT merchant key comes from a fixed seed (0x91 TS, 0x92 Python); JOSE keys travel as JWKs.
 */
import { readFileSync } from "node:fs";
import { createIdentity, publicRecord, vernot } from "../../../src/vernot/sdk";
import { StaticKeyResolver } from "../../../src/vernot/verifier";
import { fromEnvelope, type VernotEnvelope } from "../../../src/vernot/mcpEnvelope";
import { jcs } from "../../../src/vernot/jcs";
import { b64url, generateJoseSigner, type Jwk } from "../../../src/vernot/commerce/jose";
import { mandateEvidence, receiptEvidence, closedMandateRefs, AP2_DEFAULT_ALGS } from "../../../src/vernot/commerce/ap2";
import { signCheckout, verifyCheckout, checkoutEvidence } from "../../../src/vernot/commerce/ucp";
import { verifyAcpRequest, acpEvidence } from "../../../src/vernot/commerce/acp";
import { witness, checkEvidence, evidenceMessage } from "../../../src/vernot/commerce/evidence";
import { x402Evidence } from "../../../src/vernot/commerce";
import { ap2Parties, openCheckout, openPayment, closedCheckout, closedPayment, checkoutJwt, receipt, sampleCheckout } from "../../../src/vernot/__tests__/commerceFixtures";

const seed = (b: number) => new Uint8Array(32).fill(b);
const te = new TextEncoder();
const out = (o: unknown) => process.stdout.write(JSON.stringify(o));
const byKid = (keys: Jwk[]) => (h: Record<string, unknown>) => keys.find((k) => k.kid === h.kid) ?? null;
const ACP_BODY = { items: [{ id: "item_123", quantity: 1 }], fulfillment_address: { name: "Test Buyer", city: "Dallas" }, note: "café ✓" };
const PAYMENT = { x402Version: 2, accepted: { scheme: "exact", network: "eip155:84532", amount: "10000" }, payload: { signature: "0x" + "2d".repeat(65) } };

async function make() {
  const p = await ap2Parties("ES256");
  const ts = await createIdentity({ seed: seed(0x91) });
  const cjwt = await checkoutJwt(p, { id: "chk_1", total: 19900 });
  const openC = await openCheckout(p);
  const closedC = await closedCheckout(p, openC, cjwt);
  const openP = await openPayment(p);
  const closedP = await closedPayment(p, openP, closedMandateRefs(closedC).sdk);
  const rcpt = await receipt(p.merchant, "merchant_1", closedMandateRefs(closedC).sdk, "Success", { order_id: "ord_9" });
  const rootKey = () => p.user.publicJwk;
  const mandate = await mandateEvidence(closedC, { kind: "checkout", allowedAlgs: AP2_DEFAULT_ALGS, rootKey, merchantKey: () => p.merchant.publicJwk });
  const payment = await mandateEvidence(closedP, { kind: "payment", allowedAlgs: AP2_DEFAULT_ALGS, rootKey });
  const receiptEv = await receiptEvidence(rcpt, { kind: "checkout", allowedAlgs: AP2_DEFAULT_ALGS, issuerKey: () => p.merchant.publicJwk, presentation: closedC });

  const es = await generateJoseSigner("ES256", "merchant_2026");
  const checkout = await signCheckout(sampleCheckout(), { merchant: es, vernot: { alg: ts.alg, secretKey: ts.secretKey, publicKey: ts.publicKey } });
  const resolver = new StaticKeyResolver([publicRecord(ts, "merchant.example", "Merchant")]);
  const ucp = await verifyCheckout(checkout, { keys: [es.publicJwk], resolver, negotiated: true });
  const ucpEv = ucp.merchant.ok ? checkoutEvidence(checkout, "https://merchant.example", "2026-11-01", ucp.merchant, ucp.cosign) : null;

  const acpSigner = await generateJoseSigner("EdDSA");
  const acpSig = b64url(await acpSigner.sign(te.encode(jcs(ACP_BODY))));
  const acpTs = new Date().toISOString();
  const acpV = await verifyAcpRequest({ headers: { Signature: acpSig, Timestamp: acpTs }, body: ACP_BODY }, { key: acpSigner.publicJwk, alg: "EdDSA", allowed: ["EdDSA", "ES256"] });
  const acpEv = acpV.ok ? acpEvidence("checkout_create", { merchant: "merchant.example", apiVersion: "2026-09-30", body: ACP_BODY, verdict: acpV, sessionId: "cs_1" }) : null;

  const x402Ev = await x402Evidence(PAYMENT as never, { network: "eip155:84532", checkoutHash: "abc" });
  const w = await witness(mandate.ok ? mandate.evidence : (null as never), { publicKey: ts.publicKey, secretKey: ts.secretKey, keyId: ts.keyId });
  out({
    ap2: { closedC, closedP, rcpt, user: p.user.publicJwk, merchant: p.merchant.publicJwk, mandate, payment, receipt: receiptEv },
    ucp: { checkout, keys: [es.publicJwk], ok: ucp.ok, evidence: ucpEv },
    acp: { body: ACP_BODY, headers: { Signature: acpSig, Timestamp: acpTs }, key: acpSigner.publicJwk, evidence: acpEv },
    x402: { payment: PAYMENT, evidence: x402Ev },
    witnessed: { wire: b64url(w.wire), key_id: ts.keyId, evidence: w.evidence },
  });
}

async function check(file: string) {
  const a = JSON.parse(readFileSync(file, "utf8"));
  const py = await createIdentity({ seed: seed(0x92) });
  const resolver = new StaticKeyResolver([publicRecord(py, "merchant.example", "Merchant")]);
  const rootKey = () => a.ap2.user as Jwk;
  const mandate = await mandateEvidence(a.ap2.closedC, { kind: "checkout", allowedAlgs: AP2_DEFAULT_ALGS, rootKey, merchantKey: () => a.ap2.merchant as Jwk });
  const payment = await mandateEvidence(a.ap2.closedP, { kind: "payment", allowedAlgs: AP2_DEFAULT_ALGS, rootKey });
  const receiptEv = await receiptEvidence(a.ap2.rcpt, { kind: "checkout", allowedAlgs: AP2_DEFAULT_ALGS, issuerKey: () => a.ap2.merchant as Jwk, presentation: a.ap2.closedC });
  const ucp = await verifyCheckout(a.ucp.checkout, { keys: a.ucp.keys, resolver, negotiated: true });
  const edited = await verifyCheckout({ ...a.ucp.checkout, status: "canceled" }, { keys: a.ucp.keys, resolver, negotiated: true });
  const ucpEv = ucp.merchant.ok ? checkoutEvidence(a.ucp.checkout, "https://merchant.example", "2026-11-01", ucp.merchant, ucp.cosign) : null;
  const acpV = await verifyAcpRequest({ headers: a.acp.headers, body: a.acp.body }, { key: a.acp.key, alg: a.acp.key.alg, allowed: ["EdDSA", "ES256"] });
  const acpEv = acpV.ok ? acpEvidence("checkout_create", { merchant: "merchant.example", apiVersion: "2026-09-30", body: a.acp.body, verdict: acpV, sessionId: "cs_1" }) : null;
  const env = a.witnessed.envelope as VernotEnvelope;
  const ev = await checkEvidence(fromEnvelope(env), null, { resolver, artifact: a.ap2.closedC });
  const evOther = await checkEvidence(fromEnvelope(env), null, { resolver, artifact: a.ap2.closedP });
  out({
    mandate, payment, receipt: receiptEv,
    ucp: { ok: ucp.ok, cosign: ucp.cosign, merchant: ucp.merchant.ok, edited: edited.ok, evidence: ucpEv },
    acp: { verdict: acpV, evidence: acpEv },
    x402: await x402Evidence(a.x402.payment, { network: "eip155:84532", checkoutHash: "abc" }),
    witnessed: ev.ok ? { ok: true, evidence: ev.evidence, signer: ev.signerKeyId } : ev,
    witnessedOther: evOther,
  });
}

const [mode, file] = process.argv.slice(2);
(mode === "make" ? make() : check(file)).catch((e) => { console.error(e); process.exit(1); });
void evidenceMessage; void vernot;
