/**
 * A stateful C2SP tlog-witness (add-checkpoint) for receipt logs, spec 10.5.1.
 *
 * It cosigns a checkpoint only as an append-only extension of the one it last cosigned for the
 * same origin. Given a second signed checkpoint at the same size with a different root, it
 * refuses and keeps both signed notes as evidence. State is saved before any cosignature leaves,
 * so a restart or a restore from backup keeps the refusal. A witness that loses its state must
 * get a new key (an operator duty; the service only detects a key that differs from the stored one).
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesEqual, verifyConsistency } from "./merkle";
import { SIG_COSIG_ED25519, SIG_ED25519, b64, bodyFields, ed25519CosigMessage, fromB64, noteKeyId, splitNote } from "./witness";

const te = new TextEncoder();
const MAX_REQUEST = 64 * 1024, MAX_PROOF = 63, MAX_EVIDENCE = 1000;

export interface HeldCheckpoint { size: number; root: string; note: string }
export interface WitnessEvidence {
  kind: "same_size_different_root";
  origin: string;
  size: number;
  /** The checkpoint the witness had cosigned, and the conflicting one it refused. Both log-signed. */
  first: string;
  second: string;
  at: number;
}
/**
 * Row-level and synchronous so it fits Durable Object SQLite storage. Every write must be durable
 * before it returns: the service writes `setHeld` before it hands out a cosignature.
 */
export interface WitnessStore {
  keyId(): string | null;
  setKeyId(id: string): void;
  held(origin: string): HeldCheckpoint | null;
  setHeld(origin: string, h: HeldCheckpoint): void;
  evidence(): WitnessEvidence[];
  evidenceCount(): number;
  addEvidence(e: WitnessEvidence): void;
}

export class MemoryWitnessStore implements WitnessStore {
  private id: string | null = null;
  private heldBy = new Map<string, HeldCheckpoint>();
  private ev: WitnessEvidence[] = [];
  constructor(exported?: string) {
    if (exported) {
      const j = JSON.parse(exported) as { keyId: string | null; held: Record<string, HeldCheckpoint>; evidence: WitnessEvidence[] };
      this.id = j.keyId; this.heldBy = new Map(Object.entries(j.held)); this.ev = j.evidence;
    }
  }
  keyId() { return this.id; }
  setKeyId(id: string) { this.id = id; }
  held(origin: string) { const h = this.heldBy.get(origin); return h ? { ...h } : null; }
  setHeld(origin: string, h: HeldCheckpoint) { this.heldBy.set(origin, { ...h }); }
  evidence() { return this.ev.map((e) => ({ ...e })); }
  evidenceCount() { return this.ev.length; }
  addEvidence(e: WitnessEvidence) { this.ev.push({ ...e }); }
  /** A backup. Pass it to a new MemoryWitnessStore to restart or restore. */
  export(): string { return JSON.stringify({ keyId: this.id, held: Object.fromEntries(this.heldBy), evidence: this.ev }); }
}

/** A log this witness follows: its origin and the Ed25519 key it signs witness notes with. */
export interface WitnessedLog { origin: string; ed25519PublicKey: Uint8Array }

export interface WitnessReply { status: 200 | 400 | 403 | 404 | 409 | 422; body: string }

export class WitnessService {
  private readonly logs: Map<string, Uint8Array>;
  private readonly keyId: Uint8Array;
  constructor(
    private readonly cfg: { name: string; ed25519Seed: Uint8Array; logs: WitnessedLog[]; now?: () => number },
    private readonly store: WitnessStore,
  ) {
    this.logs = new Map(cfg.logs.map((l) => [l.origin, l.ed25519PublicKey]));
    this.keyId = noteKeyId(cfg.name, SIG_COSIG_ED25519, ed25519.getPublicKey(cfg.ed25519Seed));
    const id = [...this.keyId].map((x) => x.toString(16).padStart(2, "0")).join("");
    const stored = store.keyId();
    if (stored !== null && stored !== id) throw new Error("witness: stored state belongs to a different witness key");
    if (stored === null) store.setKeyId(id);
  }

  /** Conflicting checkpoint pairs kept so far. */
  evidence(): WitnessEvidence[] { return this.store.evidence(); }
  held(origin: string): HeldCheckpoint | null { return this.store.held(origin); }

  /** Handles the body of POST /add-checkpoint (c2sp.org/tlog-witness). */
  addCheckpoint(text: string): WitnessReply {
    const bad = (status: WitnessReply["status"], body = ""): WitnessReply => ({ status, body });
    if (te.encode(text).length > MAX_REQUEST) return bad(400);
    const cut = text.indexOf("\n\n");
    if (cut < 0) return bad(400);
    const head = text.slice(0, cut).split("\n");
    const m = /^old (0|[1-9]\d*)$/.exec(head[0]);
    if (!m || head.length - 1 > MAX_PROOF) return bad(400);
    const old = Number(m[1]);
    if (!Number.isSafeInteger(old)) return bad(400);
    let proof: Uint8Array[];
    try { proof = head.slice(1).map((l) => { const b = fromB64(l); if (b.length !== 32) throw new Error("len"); return b; }); } catch { return bad(400); }
    const note = text.slice(cut + 2);
    const n = splitNote(note);
    const f = n && bodyFields(n.body);
    if (!n || !f) return bad(400);
    const logKey = this.logs.get(f.origin);
    if (!logKey) return bad(404);
    if (!this.logSigned(n, f.origin, logKey)) return bad(403);

    const held = this.store.held(f.origin);
    if (held) {
      const heldRoot = fromB64(held.root);
      if (f.size === held.size && !bytesEqual(f.root, heldRoot)) {
        this.keepEvidence({ kind: "same_size_different_root", origin: f.origin, size: f.size, first: held.note, second: note, at: this.now() });
        return bad(422);
      }
      if (old !== held.size || f.size < held.size) return bad(409, `${held.size}\n`);
      if (!verifyConsistency(old, f.size, heldRoot, f.root, proof)) return bad(422);
    } else {
      if (old !== 0) return bad(409, "0\n");
      if (proof.length !== 0) return bad(422);
    }
    this.store.setHeld(f.origin, { size: f.size, root: b64(f.root), note });
    return { status: 200, body: `${this.cosignLine(n.body)}\n` };
  }

  private logSigned(n: { body: string; sigs: string[] }, origin: string, pk: Uint8Array): boolean {
    const id = noteKeyId(origin, SIG_ED25519, pk);
    for (const line of n.sigs) {
      const m = /^— (\S+) ([A-Za-z0-9+/=]+)$/.exec(line);
      if (!m || m[1] !== origin) continue;
      let blob: Uint8Array;
      try { blob = fromB64(m[2]); } catch { continue; }
      if (blob.length !== 68 || !bytesEqual(blob.slice(0, 4), id)) continue;
      try { if (ed25519.verify(blob.slice(4), te.encode(n.body), pk)) return true; } catch { /* next line */ }
    }
    return false;
  }

  private cosignLine(body: string): string {
    const time = this.now();
    const sig = ed25519.sign(ed25519CosigMessage(body, time), this.cfg.ed25519Seed);
    const t = new Uint8Array(8);
    new DataView(t.buffer).setBigUint64(0, BigInt(time));
    const blob = new Uint8Array(4 + 8 + 64);
    blob.set(this.keyId); blob.set(t, 4); blob.set(sig, 12);
    return `— ${this.cfg.name} ${b64(blob)}`;
  }

  private keepEvidence(e: WitnessEvidence): void {
    if (this.store.evidenceCount() >= MAX_EVIDENCE) return;
    const dup = this.store.evidence().some((x) => x.origin === e.origin && x.size === e.size && x.second === e.second);
    if (!dup) this.store.addEvidence(e);
  }

  private now(): number { return this.cfg.now ? this.cfg.now() : Math.floor(Date.now() / 1000); }
}

/** SHA-256 of a note, for naming evidence in logs. */
export const noteDigest = (note: string): string => [...sha256(te.encode(note))].map((x) => x.toString(16).padStart(2, "0")).join("");
