// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { browserKey, checkProof, fileName, listProofs, saveProof, signPage, type Page, type Store } from "../src/core";

const memory = (): Store => {
  const m = new Map<string, unknown>();
  return {
    get: async (k) => (k === null ? Object.fromEntries(m) : m.has(k) ? { [k]: m.get(k) } : {}),
    set: async (v) => { for (const [k, x] of Object.entries(v)) m.set(k, x); },
    remove: async (k) => { m.delete(k); },
  };
};
const page: Page = { title: "Refund chat", url: "https://chat.example/c/1", text: "You: refund?\nBot: Yes, $40.", selection: false };

describe("signing a page", () => {
  it("makes one key and keeps it", async () => {
    const s = memory();
    expect((await browserKey(s)).keyId).toBe((await browserKey(s)).keyId);
  });
  it("signs a page that checks after a trip through a file", async () => {
    const s = memory(), id = await browserKey(s), proof = await signPage(id, page);
    expect(await checkProof(JSON.stringify(proof))).toMatchObject({ ok: true, keyId: id.keyId, page });
    expect(fileName(proof)).toMatch(/^chat\.example-[\d-]+\.vernot\.json$/);
    await saveProof(s, proof);
    expect(await listProofs(s)).toHaveLength(1);
  });
  it("catches a changed word, address, date, a dropped record and a swapped key", async () => {
    const raw = JSON.stringify(await signPage(await browserKey(memory()), page));
    const other = JSON.parse(JSON.stringify(await signPage(await browserKey(memory()), page)));
    const edit = (f: (p: any) => void) => { const p = JSON.parse(raw); f(p); return JSON.stringify(p); };
    for (const bad of [
      raw.replace("$40", "$90"), raw.replace("chat.example", "evil.example"),
      edit((p) => { p.records[0].signed_at = "2020-01-01T00:00:00.000Z"; }), edit((p) => { p.records.pop(); }),
      edit((p) => { p.publicKey = other.publicKey; }), edit((p) => { p.records[0] = other.records[0]; }),
      edit((p) => { delete p.records[0].values; }), "{", "[]",
    ]) expect((await checkProof(bad)).ok).toBe(false);
  });
  it("refuses an empty page and one over the limit", async () => {
    const id = await browserKey(memory());
    await expect(signPage(id, { ...page, text: "  " })).rejects.toThrow("no text");
    await expect(signPage(id, { ...page, text: "x".repeat(1_000_001) })).rejects.toThrow("too long");
  });
});
