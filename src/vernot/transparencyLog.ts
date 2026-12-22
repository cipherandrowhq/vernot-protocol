/**
 * Append-only revocation log (spec 12.4). Uses the receipt log's RFC 9162
 * Merkle code and its C2SP signed-note checkpoints (receipts/merkle.ts,
 * receipts/checkpoint.ts, shared with the receipt log), so there is one
 * checkpoint format for every VERNOT log and outside witnesses can co-sign it.
 *
 * Entries are JCS JSON strings. A store with page() keeps Merkle nodes, so a feed
 * page reads only its own entries; otherwise the tree is rebuilt once per page.
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { jcs } from "./mcpEnvelope";
import { MerkleTree, MemoryNodeStore, leafHash as rawLeafHash } from "./receipts/merkle";
import { signCheckpoint, signCheckpointWith, type Checkpoint as CheckpointT } from "./receipts/checkpoint";
import type { MlDsa44KeySigner } from "./kms/mlDsaSigner";
import { bytesToHex } from "./codebook";

import { DEFAULT_VERNOT_DOMAIN, revocationLogOrigin } from "./domain";
export { verifyInclusion, verifyConsistency } from "./receipts/merkle";
export { verifyCheckpoint, logIdOf, type Checkpoint } from "./receipts/checkpoint";

const te = new TextEncoder();

/** Origin for the default domain. The worker passes revocationLogOrigin(VERNOT_DOMAIN) instead (see ./domain). */
export const DEFAULT_REVOCATION_LOG_ORIGIN = revocationLogOrigin(DEFAULT_VERNOT_DOMAIN);

/** Entries [from, to) with the root of the first `to` entries and proofs in that tree (hex). */
export interface LogPage { entries: string[]; root: string; proofs: string[][]; consistency: string[] }

export interface LogStore {
  /** Appends atomically and returns the new entry's index. */
  append(entry: string): Promise<number>;
  size(): Promise<number>;
  /** Entries [from, to). */
  entries(from: number, to: number): Promise<string[]>;
  /** Optional: a page computed from stored Merkle nodes, reading only entries [from, to). */
  page?(from: number, to: number): Promise<LogPage>;
  /** Optional: one entry with its proof in the tree of the first `size` entries, without reading the others. */
  prove?(index: number, size: number): Promise<{ entry: string; root: string; proof: string[] }>;
}

export function leafHash(entry: string): Uint8Array {
  return rawLeafHash(te.encode(entry));
}

/** Page of a tree whose first `to` leaves are in `t` (shared by every store). */
export function pageOf(t: MerkleTree, entries: string[], from: number, to: number): LogPage {
  return {
    entries,
    root: bytesToHex(t.root(to)),
    proofs: entries.map((_, i) => t.inclusionProof(from + i, to).map(bytesToHex)),
    consistency: t.consistencyProof(from, to).map(bytesToHex),
  };
}

export class MemoryLogStore implements LogStore {
  private rows: string[] = [];
  private tree = new MerkleTree(new MemoryNodeStore());
  async append(entry: string) { this.rows.push(entry); this.tree.appendLeafHash(leafHash(entry)); return this.rows.length - 1; }
  async size() { return this.rows.length; }
  async entries(from: number, to: number) { return this.rows.slice(from, to); }
  async page(from: number, to: number) { return pageOf(this.tree, await this.entries(from, to), from, to); }
  async prove(index: number, size: number) { return proofOf(this.tree, this.rows[index], index, size); }
}

/** One entry's proof (shared by every store). */
export const proofOf = (t: MerkleTree, entry: string, index: number, size: number) =>
  ({ entry, root: bytesToHex(t.root(size)), proof: t.inclusionProof(index, size).map(bytesToHex) });

export const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
export const logHexToBytes = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));

const isKeySigner = (k: Uint8Array | MlDsa44KeySigner): k is MlDsa44KeySigner => typeof (k as MlDsa44KeySigner).signMu === "function";

function eqBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

export class TransparencyLog {
  /**
   * `sk` is the local ML-DSA-44 secret key, or a key signer (AWS KMS, kms/serviceKeys.ts) whose public
   * key must equal `publicKey`. Both give the same checkpoint format.
   */
  constructor(
    private store: LogStore,
    private sk: Uint8Array | MlDsa44KeySigner,
    readonly publicKey: Uint8Array,
    readonly origin: string = DEFAULT_REVOCATION_LOG_ORIGIN,
    private now: () => number = Date.now,
  ) {}

  static fromSeed(store: LogStore, seed: Uint8Array, origin?: string, now?: () => number): TransparencyLog {
    const k = ml_dsa44.keygen(seed);
    return new TransparencyLog(store, k.secretKey, k.publicKey, origin, now);
  }

  async append(entry: unknown): Promise<number> {
    return await this.store.append(jcs(entry));
  }

  async size(): Promise<number> {
    return this.store.size();
  }

  private async tree(n: number): Promise<MerkleTree> {
    const t = new MerkleTree(new MemoryNodeStore());
    for (const e of await this.store.entries(0, n)) t.appendLeafHash(leafHash(e));
    return t;
  }

  /** Signed checkpoint note over the first `size` entries (default: all). */
  async checkpoint(size?: number): Promise<string> {
    const n = size ?? (await this.store.size());
    const root = (await this.tree(n)).root(n);
    return await this.sign({ origin: this.origin, size: n, root, time: new Date(this.now()).toISOString() });
  }

  private async sign(cp: CheckpointT): Promise<string> {
    const k = this.sk;
    if (!isKeySigner(k)) return signCheckpoint(cp, k, this.publicKey);
    if (!eqBytes(k.publicKey, this.publicKey)) throw new Error("log: signer public key differs from the log key");
    return await signCheckpointWith(cp, k);
  }

  /** Entries [from, to) with inclusion proofs, a checkpoint at `to` and a consistency proof from `from`. */
  async page(from: number, to: number): Promise<{ checkpoint: string; entries: string[]; proofs: string[][]; consistency: string[] }> {
    let p: LogPage;
    if (this.store.page) {
      p = await this.store.page(from, to);
    } else {
      const all = await this.store.entries(0, to);
      const t = new MerkleTree(new MemoryNodeStore());
      for (const e of all) t.appendLeafHash(leafHash(e));
      p = pageOf(t, all.slice(from, to), from, to);
    }
    if (p.entries.length !== to - from) throw new Error("log: page is short");
    const root = new Uint8Array((p.root.match(/../g) ?? []).map((x) => parseInt(x, 16)));
    const checkpoint = await this.sign({ origin: this.origin, size: to, root, time: new Date(this.now()).toISOString() });
    return { checkpoint, entries: p.entries, proofs: p.proofs, consistency: p.consistency };
  }

  /** One entry, its inclusion proof at `size`, and a checkpoint of that size. */
  async prove(index: number, size: number): Promise<{ index: number; entry: string; proof: string[]; checkpoint: string }> {
    const p = this.store.prove ? await this.store.prove(index, size) : proofOf(await this.tree(size), (await this.store.entries(index, index + 1))[0], index, size);
    const checkpoint = await this.sign({ origin: this.origin, size, root: logHexToBytes(p.root), time: new Date(this.now()).toISOString() });
    return { index, entry: p.entry, proof: p.proof, checkpoint };
  }

  async inclusionProof(index: number, size: number): Promise<string[]> {
    return (await this.tree(size)).inclusionProof(index, size).map(bytesToHex);
  }

  async consistencyProof(m: number, n: number): Promise<string[]> {
    return (await this.tree(n)).consistencyProof(m, n).map(bytesToHex);
  }

  async entries(from: number, to: number): Promise<string[]> {
    return this.store.entries(from, to);
  }
}
