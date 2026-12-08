/**
 * RFC 9162 Merkle tree (Certificate Transparency v2 hashing) over an
 * append-only node store.
 *
 *   leaf hash = SHA256(0x00 || leaf)
 *   node hash = SHA256(0x01 || left || right)
 *
 * The store keeps every complete, aligned subtree root: node(level, i) covers
 * leaves [i * 2^level, (i + 1) * 2^level). Appending a leaf writes O(log n)
 * nodes; any subtree hash, inclusion proof or consistency proof is then
 * O(log^2 n) reads, never a scan of all leaves.
 */
import { sha256 } from "@noble/hashes/sha2.js";

export const EMPTY_ROOT = sha256(new Uint8Array(0));

export function leafHash(leaf: Uint8Array): Uint8Array {
  const b = new Uint8Array(leaf.length + 1);
  b[0] = 0x00;
  b.set(leaf, 1);
  return sha256(b);
}

export function nodeHash(left: Uint8Array, right: Uint8Array): Uint8Array {
  const b = new Uint8Array(65);
  b[0] = 0x01;
  b.set(left, 1);
  b.set(right, 33);
  return sha256(b);
}

/** Largest power of two strictly less than n (n >= 2). */
function splitPoint(n: number): number {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

const isPow2 = (n: number): boolean => n > 0 && (n & (n - 1)) === 0;
const log2 = (n: number): number => 31 - Math.clz32(n);

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

/** Storage of complete subtree roots. Writes are append-only: a node is never changed once set. */
export interface NodeStore {
  getNode(level: number, index: number): Uint8Array | null;
  putNode(level: number, index: number, hash: Uint8Array): void;
  /** Number of leaves. */
  size(): number;
  setSize(n: number): void;
}

export class MemoryNodeStore implements NodeStore {
  private nodes = new Map<string, Uint8Array>();
  private n = 0;
  getNode(level: number, index: number): Uint8Array | null { return this.nodes.get(`${level}:${index}`) ?? null; }
  putNode(level: number, index: number, hash: Uint8Array): void {
    const k = `${level}:${index}`;
    if (this.nodes.has(k)) throw new Error("merkle: node already set");
    this.nodes.set(k, hash);
  }
  size(): number { return this.n; }
  setSize(n: number): void { this.n = n; }
}

/** A tree view over a store. Not safe for concurrent appends: callers serialise them. */
export class MerkleTree {
  constructor(private store: NodeStore) {}

  size(): number { return this.store.size(); }

  /** Appends a leaf's hash and every subtree it completes. Returns the leaf index. */
  appendLeafHash(h: Uint8Array): number {
    const index = this.store.size();
    this.store.putNode(0, index, h);
    let level = 0, i = index, cur = h;
    while (i & 1) {
      const left = this.must(level, i - 1);
      cur = nodeHash(left, cur);
      level++;
      i >>= 1;
      this.store.putNode(level, i, cur);
    }
    this.store.setSize(index + 1);
    return index;
  }

  /** The committed hash of leaf `index`. */
  leafHashAt(index: number): Uint8Array { return this.must(0, index); }

  private must(level: number, index: number): Uint8Array {
    const h = this.store.getNode(level, index);
    if (!h) throw new Error(`merkle: missing node ${level}:${index}`);
    return h;
  }

  /** MTH of leaves [start, end). In the RFC recursion every left subtree is complete and aligned. */
  private mth(start: number, end: number): Uint8Array {
    const n = end - start;
    if (n === 0) return EMPTY_ROOT;
    if (isPow2(n) && start % n === 0) return this.must(log2(n), start / n);
    const k = splitPoint(n);
    return nodeHash(this.mth(start, start + k), this.mth(start + k, end));
  }

  /** Root of the first `treeSize` leaves (default: all). */
  root(treeSize = this.size()): Uint8Array {
    if (treeSize < 0 || treeSize > this.size()) throw new RangeError("merkle: tree size out of range");
    return this.mth(0, treeSize);
  }

  /** RFC 9162 2.1.3.1 audit path for leaf `index` in the tree of the first `treeSize` leaves. */
  inclusionProof(index: number, treeSize = this.size()): Uint8Array[] {
    if (treeSize > this.size() || index < 0 || index >= treeSize) throw new RangeError("merkle: index out of range");
    const path = (m: number, start: number, end: number): Uint8Array[] => {
      const n = end - start;
      if (n === 1) return [];
      const k = splitPoint(n);
      return m < k
        ? [...path(m, start, start + k), this.mth(start + k, end)]
        : [...path(m - k, start + k, end), this.mth(start, start + k)];
    };
    return path(index, 0, treeSize);
  }

  /** RFC 9162 2.1.4.1 consistency proof between the first `m` and first `n` leaves. */
  consistencyProof(m: number, n = this.size()): Uint8Array[] {
    if (n > this.size() || m < 0 || m > n) throw new RangeError("merkle: sizes out of range");
    if (m === 0 || m === n) return [];
    const sub = (m: number, start: number, end: number, b: boolean): Uint8Array[] => {
      const n = end - start;
      if (m === n) return b ? [] : [this.mth(start, end)];
      const k = splitPoint(n);
      return m <= k
        ? [...sub(m, start, start + k, b), this.mth(start + k, end)]
        : [...sub(m - k, start + k, end, false), this.mth(start, start + k)];
    };
    return sub(m, 0, n, true);
  }
}

/** RFC 9162 2.1.3.2: does `hash` sit at `index` in a tree of `treeSize` leaves with this root? */
export function verifyInclusion(
  hash: Uint8Array, index: number, treeSize: number, proof: Uint8Array[], root: Uint8Array
): boolean {
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(treeSize) || index < 0 || index >= treeSize) return false;
  let fn = index, sn = treeSize - 1, r = hash;
  for (const p of proof) {
    if (p.length !== 32) return false;
    if (sn === 0) return false;
    if ((fn & 1) === 1 || fn === sn) {
      r = nodeHash(p, r);
      if ((fn & 1) === 0) {
        while ((fn & 1) === 0 && fn !== 0) { fn = Math.floor(fn / 2); sn = Math.floor(sn / 2); }
      }
    } else {
      r = nodeHash(r, p);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 && bytesEqual(r, root);
}

/** RFC 9162 2.1.4.2: is the tree of size `second` an append-only extension of the tree of size `first`? */
export function verifyConsistency(
  first: number, second: number, firstRoot: Uint8Array, secondRoot: Uint8Array, proof: Uint8Array[]
): boolean {
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(second) || first < 0 || first > second) return false;
  if (first === 0) return proof.length === 0 && bytesEqual(firstRoot, EMPTY_ROOT);
  if (first === second) return proof.length === 0 && bytesEqual(firstRoot, secondRoot);
  if (proof.some((p) => p.length !== 32)) return false;
  const path = isPow2(first) ? [firstRoot, ...proof] : proof;
  if (path.length === 0) return false;
  let fn = first - 1, sn = second - 1;
  while ((fn & 1) === 1) { fn = Math.floor(fn / 2); sn = Math.floor(sn / 2); }
  let fr = path[0], sr = path[0];
  for (const c of path.slice(1)) {
    if (sn === 0) return false;
    if ((fn & 1) === 1 || fn === sn) {
      fr = nodeHash(c, fr);
      sr = nodeHash(c, sr);
      if ((fn & 1) === 0) {
        while ((fn & 1) === 0 && fn !== 0) { fn = Math.floor(fn / 2); sn = Math.floor(sn / 2); }
      }
    } else {
      sr = nodeHash(sr, c);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 && bytesEqual(fr, firstRoot) && bytesEqual(sr, secondRoot);
}
