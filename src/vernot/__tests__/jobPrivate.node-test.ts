// The key of "Extra private": who can make it, and what it refuses.
import { describe, expect, it } from "vitest";
import { b64url, fromB64url } from "../receipts/link";
import { createIdentity, kmsIdentity, type VernotIdentity } from "../sdk";
import { lockItem, privateKey, privateKeyProblem, privateOffer, privateOfferProblem, privateYes, privateYesOk, unlockItem } from "../jobPrivate";
import { JobRefusedError } from "../job";
import { AGREEMENT_KIND, termsProblem } from "../jobLog";

const seed = (n: number, len = 32) => new Uint8Array(len).fill(n), JOB = "ab".repeat(32), OTHER = "cd".repeat(32);
const [B, W, X] = await Promise.all([1, 2, 3].map((n) => createIdentity({ seed: seed(n) })));
const hex = (k: { key: Uint8Array } | null) => k && b64url(k.key);

describe("the key both companies make", () => {
  it("is the same for both, every time, and for nobody else", () => {
    const o = privateOffer(B), y = privateYes(W, JOB, o), b = privateKey(B, "buyer", JOB, o, y, W.keyId), w = privateKey(W, "worker", JOB, o, y, W.keyId);
    expect(hex(b)).toBeTruthy(); expect(hex(w)).toBe(hex(b));
    expect(privateYes(W, JOB, o)).toEqual(y);
    expect(privateKey(X, "buyer", JOB, o, y, W.keyId)).toBeNull();
    expect(privateKey(X, "worker", JOB, o, y, X.keyId)).toBeNull();
    // Another offer of the same two companies has another key.
    const o2 = privateOffer(B); expect(o2.key).not.toBe(o.key);
    expect(hex(privateKey(B, "buyer", JOB, o2, privateYes(W, JOB, o2), W.keyId))).not.toBe(hex(b));
  });
  it("does not come out of an answer to another agreement, from another key, or changed in one place", () => {
    const o = privateOffer(B), y = privateYes(W, JOB, o);
    expect(privateKey(B, "buyer", OTHER, o, y, W.keyId)).toBeNull();
    expect(privateKey(B, "buyer", JOB, o, y, X.keyId)).toBeNull();
    expect(privateKey(B, "buyer", JOB, o, { ...y, check: privateYes(X, JOB, o).check }, W.keyId)).toBeNull();
    const kem = fromB64url(y.kem); kem[5] ^= 1;
    expect(privateKey(B, "buyer", JOB, o, { ...y, kem: b64url(kem) }, W.keyId)).toBeNull();
    expect(privateKey(B, "buyer", JOB, o, { ...y, kem: b64url(new Uint8Array(1120)) }, W.keyId)).toBeNull();
    expect(privateKey(B, "buyer", JOB, privateOffer(B), y, W.keyId)).toBeNull();
  });
  it("an offer whose key is no real one can't be accepted", () => {
    const o = privateOffer(B), bent = (f: (k: Uint8Array) => void) => { const k = fromB64url(o.key); f(k); return { ...o, key: b64url(k) }; };
    for (const bad of [bent((k) => k.fill(0, 1184)), bent((k) => { k.fill(0, 1184); k[1184] = 1; }), bent((k) => k.fill(255, 0, 99))]) expect(() => privateYes(W, JOB, bad)).toThrow(/not a real one/);
    expect(privateOfferProblem({ ...o, key: o.key.slice(4) })).toBe("bad private");
    expect(privateOfferProblem({ ...o, more: 1 })).toBe("bad private");
    expect(privateOfferProblem({ ...o, v: 2 })).toMatch(/Update the package/);
    expect(privateYesOk({ ...privateYes(W, JOB, o), more: 1 })).toBe(false);
  });
  it("works with every kind of key this program holds, in the one form it holds it, and not with one in a key service", async () => {
    const kinds: VernotIdentity[] = [B, await createIdentity({ hybrid: true, seed: seed(5, 64) }), await createIdentity({ alg: "ML-DSA-65", seed: seed(6) }), await createIdentity({ alg: "ML-DSA-87", seed: seed(7) }), await createIdentity({ alg: "SLH-DSA-SHAKE-128f", seed: seed(8, 48) })];
    for (const id of kinds) { expect([id.alg, privateKeyProblem(id)]).toEqual([id.alg, null]); const o = privateOffer(id); expect(hex(privateKey(id, "buyer", JOB, o, privateYes(W, JOB, o), W.keyId))).toBeTruthy(); }
    // The same identity made twice from its seed holds the same bytes, so a second copy of a folder opens the same entries.
    expect((await createIdentity({ seed: seed(1) })).secretKey).toEqual(B.secretKey);
    expect(privateKeyProblem({ ...B, secretKey: seed(1) })).toMatch(/holds itself/);
    const kms = await kmsIdentity({ publicKey: B.publicKey, sign: async () => new Uint8Array() } as never);
    expect(() => privateOffer(kms)).toThrow(/holds itself/); expect(() => privateYes(kms, JOB, privateOffer(B))).toThrow(/holds itself/);
    expect(new JobRefusedError("x")).toBeInstanceOf(Error);
  });
  it("locks an item for one mailbox and one agreement", async () => {
    const o = privateOffer(B), k = privateKey(B, "buyer", JOB, o, privateYes(W, JOB, o), W.keyId)!, ct = await lockItem(k, "room-1", "hello");
    expect(await unlockItem(k, "room-1", ct)).toBe("hello");
    expect(await unlockItem(k, "room-2", ct)).toBeNull();
    expect(await unlockItem({ ...k, job: OTHER }, "room-1", ct)).toBeNull();
    expect(await unlockItem({ ...k, key: seed(9) }, "room-1", ct)).toBeNull();
  });
  it("is part of the signed terms, and an unknown version stops with a plain sentence", () => {
    const t = { title: "x", buyer: { key_id: B.keyId }, worker: { key_id: W.keyId }, max_total: 0, accept_by: "2027-01-05T00:00:00.000Z", finish_by: "2027-01-05T00:00:00.000Z", steps: [{ id: "a", kind: AGREEMENT_KIND, by: "worker", input: { text: "t" } }], private: privateOffer(B) };
    expect(termsProblem(t)).toBeNull();
    expect(termsProblem({ ...t, private: { v: 2 } })).toMatch(/Update the package/);
    expect(termsProblem({ ...t, private: true })).toBe("bad private");
  });
});
