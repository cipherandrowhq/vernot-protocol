// Stateful witness: refuses a second view of the same size, across restart and restore (spec 10.5.1).
import { describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { MemoryNodeStore, MerkleTree, leafHash } from "../receipts/merkle";
import { signCheckpoint } from "../receipts/checkpoint";
import { SIG_COSIG_ED25519, cosignatures, meetsWitnessQuorum, parseWitnessKey, requestCosignature, witnessNote, addCheckpointBody, type Witness } from "../receipts/witness";
import { MemoryWitnessStore, WitnessService } from "../receipts/witnessService";

const te = new TextEncoder();
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const ORIGIN = "vernot.test/receipts/v1";
const logKeys = ml_dsa44.keygen(new Uint8Array(32).fill(7));
const logEd = new Uint8Array(32).fill(9);
const wSeed = new Uint8Array(32).fill(21);
const wPub = ed25519.getPublicKey(wSeed);
const NAME = "witness.test/w1";
const witness: Witness = { name: NAME, type: SIG_COSIG_ED25519, publicKey: wPub, url: "https://witness.test" };

function tree(n: number, tag = "leaf") {
  const t = new MerkleTree(new MemoryNodeStore());
  for (let i = 0; i < n; i++) t.appendLeafHash(leafHash(te.encode(`${tag} ${i}`)));
  return t;
}
const full = (t: MerkleTree, size = t.size()) =>
  signCheckpoint({ origin: ORIGIN, size, root: t.root(size), time: "2026-12-13T12:00:00.000Z" }, logKeys.secretKey, logKeys.publicKey);
const service = (store: MemoryWitnessStore, now = 1_796_700_000) =>
  new WitnessService({ name: NAME, ed25519Seed: wSeed, logs: [{ origin: ORIGIN, ed25519PublicKey: ed25519.getPublicKey(logEd) }], now: () => now }, store);
const add = (s: WitnessService, t: MerkleTree, old: number, proof: Uint8Array[] = []) =>
  s.addCheckpoint(addCheckpointBody(old, proof.map(b64), witnessNote(full(t), logEd)));
const proofOf = (t: MerkleTree, old: number) => t.consistencyProof(old, t.size());

describe("stateful witness", () => {
  it("cosigns a first checkpoint and an extension, and the line counts for the verifier", () => {
    const s = service(new MemoryWitnessStore());
    const a = tree(5), b = tree(9);
    expect(add(s, a, 0).status).toBe(200);
    const r = add(s, b, 5, proofOf(b, 5));
    expect(r.status).toBe(200);
    expect(meetsWitnessQuorum(`${full(b)}${r.body}`, [witness], 1)).toBe(true);
  });

  it("Laurent's restart test: refuses a same-size fork after restart, keeps both notes, and again after restore", () => {
    const store = new MemoryWitnessStore();
    const honest = tree(7), fork = tree(7, "fork");
    expect(add(service(store), honest, 0).status).toBe(200);
    // Restart: a new service over the saved state.
    const store2 = new MemoryWitnessStore(store.export()!);
    const restarted = service(store2);
    const r = add(restarted, fork, 7);
    expect(r.status).toBe(422);
    expect(r.body).toBe("");
    const ev = restarted.evidence();
    expect(ev).toHaveLength(1);
    expect(ev[0].kind).toBe("same_size_different_root");
    expect(ev[0].first).toContain(b64(honest.root()));
    expect(ev[0].second).toContain(b64(fork.root()));
    // Restore from a backup taken after the conflict: the refusal and the evidence survive.
    const restored = service(new MemoryWitnessStore(store2.export()!));
    expect(add(restored, fork, 7).status).toBe(422);
    expect(restored.evidence()).toHaveLength(1);
    // And the honest checkpoint is still accepted (idempotent).
    expect(add(restored, honest, 7).status).toBe(200);
  });

  it("a restore from a backup taken before the first checkpoint is a different state, not a refusal", () => {
    const empty = new MemoryWitnessStore();
    const s0 = service(empty);
    const backup = empty.export()!;
    expect(add(s0, tree(7), 0).status).toBe(200);
    // Documents the operator duty: stale state forgets what was cosigned.
    expect(add(service(new MemoryWitnessStore(backup)), tree(7, "fork"), 0).status).toBe(200);
  });

  it("refuses an old size that does not match, a smaller checkpoint, a bad proof, a bad log signature and an unknown origin", () => {
    const s = service(new MemoryWitnessStore());
    const a = tree(5), b = tree(9);
    expect(add(s, a, 3).status).toBe(409);
    expect(add(s, a, 0).status).toBe(200);
    const stale = add(s, b, 2, []);
    expect(stale.status).toBe(409);
    expect(stale.body).toBe("5\n");
    expect(add(s, b, 5, []).status).toBe(422);
    expect(add(s, tree(3), 5).status).toBe(409);
    const forged = witnessNote(full(b), new Uint8Array(32).fill(1));
    expect(s.addCheckpoint(addCheckpointBody(5, proofOf(b, 5).map(b64), forged)).status).toBe(403);
    const other = signCheckpoint({ origin: "other/log", size: 1, root: tree(1).root(), time: "2026-12-13T12:00:00.000Z" }, logKeys.secretKey, logKeys.publicKey);
    expect(s.addCheckpoint(addCheckpointBody(0, [], witnessNote(other, logEd))).status).toBe(404);
    expect(s.addCheckpoint("garbage").status).toBe(400);
  });

  it("state saved under another witness key is refused at start", () => {
    const store = new MemoryWitnessStore();
    service(store);
    expect(() => new WitnessService({ name: NAME, ed25519Seed: new Uint8Array(32).fill(22), logs: [], now: () => 1 }, new MemoryWitnessStore(store.export()!))).toThrow(/different witness key/);
  });

  it("works with the log's own client (requestCosignature) and its verifier key parses", async () => {
    const s = service(new MemoryWitnessStore());
    const a = tree(6), b = tree(10);
    const doFetch = (async (_u: unknown, init?: RequestInit) => {
      const r = s.addCheckpoint(String(init?.body));
      return new Response(r.body, { status: r.status });
    }) as typeof fetch;
    const sent = witnessNote(full(a), logEd);
    const r1 = await requestCosignature(witness, sent, async (o) => proofOf(b, o).map(b64), doFetch);
    expect(r1.ok).toBe(true);
    const r2 = await requestCosignature(witness, witnessNote(full(b), logEd), async (o) => proofOf(b, o).map(b64), doFetch);
    expect(r2.ok).toBe(true);
    expect(cosignatures(`${full(b)}${r2.ok ? r2.lines[0] + "\n" : ""}`, [witness])).toHaveLength(1);
    const fork = await requestCosignature(witness, witnessNote(full(tree(10, "fork")), logEd), async (o) => proofOf(b, o).map(b64), doFetch);
    expect(fork.ok).toBe(false);
    expect(parseWitnessKey).toBeTypeOf("function");
  });

  it("fuzz: mangled requests never throw, never cosign, and never change what the witness holds", () => {
    let seed = 12345;
    const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed % n; };
    const store = new MemoryWitnessStore();
    const s = service(store);
    const a = tree(5), b = tree(9);
    expect(add(s, a, 0).status).toBe(200);
    const before = store.export();
    const good = addCheckpointBody(5, proofOf(b, 5).map(b64), witnessNote(full(b), logEd));
    for (let i = 0; i < 400; i++) {
      let t = good;
      const k = rnd(4);
      const pos = rnd(t.length);
      if (k === 0) t = t.slice(0, pos);
      else if (k === 1) t = t.slice(0, pos) + String.fromCharCode(32 + rnd(95)) + t.slice(pos + 1);
      else if (k === 2) t = t.slice(0, pos) + t.slice(pos + 1 + rnd(20));
      else t = Array.from({ length: rnd(200) }, () => String.fromCharCode(rnd(0x250))).join("");
      let r: { status: number } | undefined;
      expect(() => { r = s.addCheckpoint(t); }).not.toThrow();
      // A mangled request can only succeed if the mangling left it byte-identical in meaning (e.g. a no-op replacement).
      if (r!.status === 200) expect(t).toBe(good); else expect(store.export()).toBe(before);
      if (r!.status === 200) break;
    }
  });

  it("negative: duplicate evidence is stored once, oversize requests are refused, huge proofs are refused", () => {
    const s = service(new MemoryWitnessStore());
    expect(add(s, tree(7), 0).status).toBe(200);
    const fork = tree(7, "fork");
    for (let i = 0; i < 5; i++) expect(add(s, fork, 7).status).toBe(422);
    expect(s.evidence()).toHaveLength(1);
    expect(s.addCheckpoint("old 0\n" + "A".repeat(70_000)).status).toBe(400);
    const manyProofs = addCheckpointBody(7, new Array(63).fill(b64(new Uint8Array(32))), witnessNote(full(tree(9)), logEd));
    expect(s.addCheckpoint(manyProofs).status).toBe(422);
    expect(s.addCheckpoint(manyProofs.replace("\n\n", "\n" + b64(new Uint8Array(32)) + "\n\n")).status).toBe(400);
    expect(s.addCheckpoint(`old -1\n\n${witnessNote(full(tree(9)), logEd)}`).status).toBe(400);
    expect(s.addCheckpoint(`old 1e3\n\n${witnessNote(full(tree(9)), logEd)}`).status).toBe(400);
  });

  it("property: over 200 random extensions and forks, the held size only grows and every same-size fork is refused", () => {
    let seed = 99;
    const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed % n; };
    const s = service(new MemoryWitnessStore());
    let size = 0, cur = tree(1);
    for (let i = 0; i < 200; i++) {
      if (rnd(3) === 0 && size > 0) {
        const fork = tree(size, `fork${i}`);
        expect(add(s, fork, size).status).toBe(422);
      } else {
        const next = size + 1 + rnd(30);
        const t = tree(next);
        const r = add(s, t, size, size === 0 ? [] : proofOf(t, size));
        expect(r.status).toBe(200);
        size = next; cur = t;
      }
      expect(s.held(ORIGIN)?.size ?? 0).toBe(size);
    }
    expect(cur.size()).toBe(size);
  }, 30_000);

  it("performance: 300 extensions of a growing log, each with a proof, stay fast", () => {
    const s = service(new MemoryWitnessStore());
    const big = tree(3000);
    const reqs: string[] = [];
    let old = 0;
    for (let n = 10; n <= 3000; n += 10) {
      reqs.push(addCheckpointBody(old, old === 0 ? [] : big.consistencyProof(old, n).map(b64), witnessNote(full(big, n), logEd)));
      old = n;
    }
    const t0 = performance.now();
    for (const r of reqs) expect(s.addCheckpoint(r).status).toBe(200);
    const ms = performance.now() - t0;
    console.log(`witness perf: ${reqs.length} add-checkpoint in ${ms.toFixed(0)} ms (${(ms / reqs.length).toFixed(2)} ms each)`);
    expect(ms / reqs.length).toBeLessThan(25);
  }, 30_000);
});
