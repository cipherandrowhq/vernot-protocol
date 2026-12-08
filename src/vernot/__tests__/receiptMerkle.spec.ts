import { describe, expect, it } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  MerkleTree, MemoryNodeStore, leafHash, nodeHash, verifyInclusion, verifyConsistency, EMPTY_ROOT, bytesEqual,
} from "../receipts/merkle";

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const leaf = (i: number) => new TextEncoder().encode(`leaf-${i}`);

// Straight from RFC 9162 2.1.1, recomputed from all leaves: the reference to compare against.
function refMth(d: Uint8Array[]): Uint8Array {
  if (d.length === 0) return sha256(new Uint8Array(0));
  if (d.length === 1) return leafHash(d[0]);
  let k = 1;
  while (k * 2 < d.length) k *= 2;
  return nodeHash(refMth(d.slice(0, k)), refMth(d.slice(k)));
}
function refPath(m: number, d: Uint8Array[]): Uint8Array[] {
  if (d.length === 1) return [];
  let k = 1;
  while (k * 2 < d.length) k *= 2;
  return m < k ? [...refPath(m, d.slice(0, k)), refMth(d.slice(k))] : [...refPath(m - k, d.slice(k)), refMth(d.slice(0, k))];
}
function refSub(m: number, d: Uint8Array[], b: boolean): Uint8Array[] {
  if (m === d.length) return b ? [] : [refMth(d)];
  let k = 1;
  while (k * 2 < d.length) k *= 2;
  return m <= k ? [...refSub(m, d.slice(0, k), b), refMth(d.slice(k))] : [...refSub(m - k, d.slice(k), false), refMth(d.slice(0, k))];
}

function build(n: number) {
  const t = new MerkleTree(new MemoryNodeStore());
  const leaves: Uint8Array[] = [];
  for (let i = 0; i < n; i++) { leaves.push(leaf(i)); t.appendLeafHash(leafHash(leaf(i))); }
  return { t, leaves };
}

describe("RFC 9162 Merkle tree", () => {
  it("uses the RFC domain separation", () => {
    expect(hex(EMPTY_ROOT)).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    // SHA256(0x00): the hash of an empty leaf.
    expect(hex(leafHash(new Uint8Array(0)))).toBe("6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d");
  });

  it("matches the reference root, inclusion and consistency proofs for every size up to 70", () => {
    const { t, leaves } = build(70);
    for (let n = 0; n <= 70; n++) {
      const d = leaves.slice(0, n);
      const root = t.root(n);
      expect(hex(root)).toBe(hex(refMth(d)));
      for (let m = 0; m < n; m++) {
        const p = t.inclusionProof(m, n);
        expect(p.map(hex)).toEqual(refPath(m, d).map(hex));
        expect(verifyInclusion(leafHash(leaves[m]), m, n, p, root)).toBe(true);
      }
      for (let m = 1; m < n; m++) {
        const c = t.consistencyProof(m, n);
        expect(c.map(hex)).toEqual(refSub(m, d, true).map(hex));
        expect(verifyConsistency(m, n, t.root(m), root, c)).toBe(true);
      }
    }
  });

  it("rejects a wrong leaf, index, size, root or a changed proof hash", () => {
    const { t, leaves } = build(23);
    const root = t.root();
    for (const m of [0, 7, 16, 22]) {
      const p = t.inclusionProof(m);
      expect(verifyInclusion(leafHash(leaves[m + (m === 22 ? -1 : 1)]), m, 23, p, root)).toBe(false);
      expect(verifyInclusion(leafHash(leaves[m]), m ^ 1, 23, p, root)).toBe(false);
      // Tree size is bound by the signed checkpoint, not the proof; here only an out-of-range size is checked.
      expect(verifyInclusion(leafHash(leaves[m]), m, m, p, root)).toBe(false);
      expect(verifyInclusion(leafHash(leaves[m]), m, 23, p, t.root(22))).toBe(false);
      expect(verifyInclusion(leafHash(leaves[m]), m, 23, [...p, root], root)).toBe(false);
      expect(verifyInclusion(leafHash(leaves[m]), m, 23, p.slice(1), root)).toBe(false);
      for (let j = 0; j < p.length; j++) {
        const bad = p.map((x) => x.slice());
        bad[j][0] ^= 1;
        expect(verifyInclusion(leafHash(leaves[m]), m, 23, bad, root)).toBe(false);
      }
    }
  });

  it("rejects a forked log: same size, different history", () => {
    const { t } = build(20);
    const fork = new MerkleTree(new MemoryNodeStore());
    for (let i = 0; i < 20; i++) fork.appendLeafHash(leafHash(i === 5 ? leaf(999) : leaf(i)));
    for (let m = 1; m < 20; m++) {
      expect(verifyConsistency(m, 20, t.root(m), fork.root(20), t.consistencyProof(m, 20))).toBe(false);
      if (m > 5) expect(verifyConsistency(m, 20, fork.root(m), t.root(20), fork.consistencyProof(m, 20))).toBe(false);
    }
    expect(verifyConsistency(20, 20, t.root(), fork.root(), [])).toBe(false);
    expect(verifyConsistency(0, 20, EMPTY_ROOT, t.root(), [])).toBe(true);
    expect(verifyConsistency(10, 5, t.root(10), t.root(5), [])).toBe(false);
  });

  it("never rewrites a stored node", () => {
    const s = new MemoryNodeStore();
    s.putNode(0, 0, new Uint8Array(32));
    expect(() => s.putNode(0, 0, new Uint8Array(32))).toThrow();
    expect(bytesEqual(new Uint8Array([1]), new Uint8Array([1, 0]))).toBe(false);
  });

  it("reads O(log^2 n) nodes, not every leaf", () => {
    const store = new MemoryNodeStore();
    const t = new MerkleTree(store);
    for (let i = 0; i < 5000; i++) t.appendLeafHash(leafHash(leaf(i)));
    let reads = 0;
    const get = store.getNode.bind(store);
    store.getNode = (l: number, i: number) => { reads++; return get(l, i); };
    t.inclusionProof(1234);
    expect(reads).toBeLessThan(13 * 13);
  });
});
