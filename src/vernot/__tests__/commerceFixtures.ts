/**
 * Builds AP2 v0.2 mandate chains in the shape of the AP2 docs examples
 * (docs/ap2/checkout_mandate.md, payment_mandate.md): root SD-JWT with the open mandate in
 * delegate_payload, then a KB-SD-JWT hop signed by the open mandate's cnf key, bound by sd_hash.
 */
import { b64url, hashAscii, signCompactJws, generateJoseSigner, type JoseSigner, type JoseAlg } from "../commerce/jose";
import { sdHash, parseSdToken } from "../commerce/sdjwt";

const te = new TextEncoder();
const salt = () => b64url(crypto.getRandomValues(new Uint8Array(16)));
const disclose = (arr: unknown[]) => b64url(te.encode(JSON.stringify(arr)));

/** One SD-JWT: each delegate item is an array-element disclosure; `sdProps` become property disclosures inside the item. */
async function issue(signer: JoseSigner, typ: string, claims: Record<string, unknown>, item: Record<string, unknown>, sdProps: Record<string, unknown> = {}) {
  const disclosures: string[] = [];
  const itemSd: string[] = [];
  for (const [k, v] of Object.entries(sdProps)) {
    const d = disclose([salt(), k, v]);
    disclosures.push(d);
    itemSd.push(hashAscii(d));
  }
  const fullItem = itemSd.length ? { ...item, _sd: itemSd } : item;
  const di = disclose([salt(), fullItem]);
  disclosures.push(di);
  const payload = { delegate_payload: [{ "...": hashAscii(di) }], ...claims, _sd_alg: "sha-256" };
  const jwt = await signCompactJws(signer, { typ }, te.encode(JSON.stringify(payload)));
  return `${jwt}~${disclosures.map((d) => `${d}~`).join("")}`;
}

export interface Ap2Parties { user: JoseSigner; agent: JoseSigner; merchant: JoseSigner; processor: JoseSigner }

export async function ap2Parties(alg: JoseAlg = "ES256"): Promise<Ap2Parties> {
  const [user, agent, merchant, processor] = await Promise.all([
    generateJoseSigner(alg, "user-key-1"), generateJoseSigner(alg), generateJoseSigner(alg, "merchant-key-1"), generateJoseSigner(alg, "mpp-key-1"),
  ]);
  return { user, agent, merchant, processor };
}

export async function checkoutJwt(p: Ap2Parties, checkout: Record<string, unknown>): Promise<string> {
  return signCompactJws(p.merchant, { typ: "JWT" }, te.encode(JSON.stringify(checkout)));
}

const now = () => Math.floor(Date.now() / 1000);

export async function openCheckout(p: Ap2Parties) {
  return issue(p.user, "example+sd-jwt", {}, {
    vct: "mandate.checkout.open.1",
    constraints: [{ type: "checkout.allowed_merchants", allowed: [{ id: "merchant_1", name: "Demo Merchant" }] }],
    cnf: { jwk: p.agent.publicJwk }, iat: now(), exp: now() + 3600,
  });
}

export async function openPayment(p: Ap2Parties) {
  return issue(p.user, "example+sd-jwt", {}, {
    vct: "mandate.payment.open.1",
    constraints: [{ type: "payment.amount_range", currency: "USD", max: 20000, min: 0 }],
    cnf: { jwk: p.agent.publicJwk }, iat: now(), exp: now() + 3600,
  });
}

/** Appends the agent's closed hop to an open token, AP2 style (`open~~closed~`). */
async function close(p: Ap2Parties, open: string, item: Record<string, unknown>, aud: string, sdProps: Record<string, unknown> = {}) {
  const hop = await issue(p.agent, "kb+sd-jwt", { iat: now(), aud, nonce: salt(), sd_hash: sdHash(parseSdToken(open)) }, item, sdProps);
  return `${open.slice(0, -1)}~~${hop}`;
}

export async function closedCheckout(p: Ap2Parties, open: string, jwt: string) {
  return close(p, open, { vct: "mandate.checkout.1", checkout_hash: hashAscii(jwt) }, "merchant", { checkout_jwt: jwt });
}

export async function closedPayment(p: Ap2Parties, open: string, checkoutHash: string, amount = 19900) {
  return close(p, open, {
    vct: "mandate.payment.1", transaction_id: checkoutHash, payee: { id: "merchant_1", name: "Demo Merchant" },
    payment_amount: { amount, currency: "USD" }, payment_instrument: { id: "stub", type: "card", description: "Card 4242" },
  }, "credential-provider");
}

export async function receipt(signer: JoseSigner, iss: string, reference: string, status: "Success" | "Error", extra: Record<string, unknown> = {}) {
  const body = status === "Success" ? { status, iss, iat: now(), reference, ...extra } : { status, iss, iat: now(), reference, error: "invalid_mandate", error_description: "rejected", ...extra };
  return signCompactJws(signer, { typ: "JWT" }, te.encode(JSON.stringify(body)));
}

export const sampleCheckout = (id = "chk_abc123", total = 19900) => ({
  ucp: { version: "2026-11-01" },
  id, status: "ready_for_complete", currency: "USD",
  line_items: [{ id: "li_1", item: { id: "supershoe_gold_9", title: "SuperShoe Gold", price: total }, quantity: 1, totals: [{ type: "total", amount: total }] }],
  totals: [{ type: "subtotal", amount: total }, { type: "total", amount: total }],
  links: [],
});
