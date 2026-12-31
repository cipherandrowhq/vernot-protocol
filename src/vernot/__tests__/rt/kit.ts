// Shared by the red team tests: two companies, a mailbox in memory, clocks that can lie.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agreements, type AgreementsOptions } from "../../agreements";
import { createIdentity } from "../../sdk";
import { fakeJobCloud } from "../fakeJobCloud";
export const [B, W, X] = await Promise.all([1, 2, 3].map((n) => createIdentity({ seed: new Uint8Array(32).fill(n) })));
export const folder = () => mkdtempSync(join(tmpdir(), "rt-"));
export const photo = join(folder(), "door.jpg"); writeFileSync(photo, "a photo");
export const T0 = Date.now(), H = 3_600_000;
export const iso = (ms: number) => new Date(ms).toISOString();
type F = (url: string, init?: RequestInit) => Promise<Response>;
export function two(b: Partial<AgreementsOptions> = {}, w: Partial<AgreementsOptions> = {}, wrap: (f: F) => F = (f) => f) {
  const cloud = fakeJobCloud(), clock = { b: T0, w: T0 }, base = { fetch: wrap(cloud.fetch as F), apiUrl: "https://cloud.test" };
  const bo = { identity: B, folder: folder(), apiKey: "vk_test_x", monthlyLimit: "100.00 USD", now: () => clock.b, ...base, ...b } as AgreementsOptions & { folder: string }, wo = { identity: W, folder: folder(), now: () => clock.w, ...base, ...w } as AgreementsOptions & { folder: string };
  return { cloud, clock, bo, wo, buyer: agreements(bo), worker: agreements(wo) };
}
export const own = (price: string, title = "Work") => ({ to: W.keyId, title, steps: [{ id: "s", what: "Do it", price }], price });
export const delivery = { to: W.keyId, template: "delivery", details: { order: "1042", from: "Unit 3", to: "Suite 4B" }, price: "48.00 USD" };
export const trust = { trust: B.keyId };
