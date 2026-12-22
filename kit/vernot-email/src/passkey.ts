// SPDX-License-Identifier: Apache-2.0
// Passkey (WebAuthn) approval: verify an assertion offline, bind its challenge to one approval, then sign.
import { createHash, createPublicKey, randomBytes, verify, type KeyObject } from "node:crypto";
import { signApproval, type HumanApproval, type VernotIdentity } from "@vernotprotocol/sdk";
import type { ApprovalParams } from "./trail";

const sha = (b: string | Uint8Array) => createHash("sha256").update(b).digest();

/** Reads a COSE_Key (EC2, P-256, ES256) from CBOR. Definite lengths only, exact bytes, no extras; throws on anything else. */
export function parseCoseKey(buf: Uint8Array): KeyObject {
  const b = Buffer.from(buf); let i = 0;
  const need = (n: number) => { if (i + n > b.length) throw new Error("cose: short"); };
  const head = () => {
    need(1); const t = b[i++]; const major = t >> 5, ai = t & 31;
    if (ai >= 28) throw new Error("cose: unsupported");
    let v = ai; if (ai === 24) { need(1); v = b[i++]; } else if (ai === 25) { need(2); v = b.readUInt16BE(i); i += 2; } else if (ai > 25) throw new Error("cose: unsupported");
    return { major, v };
  };
  const item = (): number | Buffer => {
    const { major, v } = head();
    if (major === 0) return v; if (major === 1) return -1 - v;
    if (major === 2) { need(v); const s = b.subarray(i, i + v); i += v; return Buffer.from(s); }
    throw new Error("cose: unsupported");
  };
  const m = head(); if (m.major !== 5 || m.v !== 5) throw new Error("cose: not a 5-entry map");
  const e = new Map<number, number | Buffer>();
  for (let k = 0; k < 5; k++) { const key = item(); if (typeof key !== "number" || e.has(key)) throw new Error("cose: bad key"); e.set(key, item()); }
  if (i !== b.length) throw new Error("cose: trailing bytes");
  const x = e.get(-2), y = e.get(-3);
  if (e.get(1) !== 2 || e.get(3) !== -7 || e.get(-1) !== 1 || !Buffer.isBuffer(x) || !Buffer.isBuffer(y) || x.length !== 32 || y.length !== 32) throw new Error("cose: not an ES256 key");
  return createPublicKey({ key: { kty: "EC", crv: "P-256", x: x.toString("base64url"), y: y.toString("base64url") }, format: "jwk" });
}

/** Strict DER ECDSA signature: minimal integers, nothing extra. High-S is allowed (real authenticators emit it); replay is stopped by the one-time challenge and signCount, not by signature uniqueness. */
function strictDer(s: Buffer): boolean {
  if (s.length < 8 || s.length > 72 || s[0] !== 0x30 || s[1] !== s.length - 2 || s[2] !== 0x02) return false;
  const rl = s[3]; if (rl < 1 || 4 + rl + 2 > s.length || s[4 + rl] !== 0x02) return false;
  const sl = s[5 + rl]; if (sl < 1 || 6 + rl + sl !== s.length) return false;
  const part = (o: number, l: number) => { const p = s.subarray(o, o + l); if (p[0] & 0x80) return null; if (l > 1 && p[0] === 0 && !(p[1] & 0x80)) return null; return p; };
  const r = part(4, rl), sv = part(6 + rl, sl);
  if (!r || !sv) return false;
  return r.length > 0 && sv.length > 0;
}

export interface Assertion { authenticatorData: Uint8Array; clientDataJSON: Uint8Array; signature: Uint8Array }
export interface AssertionCheck { publicKey: KeyObject; rpId: string; origins: string[]; challenge: string; prevSignCount: number; requireUV?: boolean }

/** Checks a WebAuthn `get` assertion: type, challenge, origin, rpId hash, UP (and UV by default), signCount moving forward, strict ES256 signature. Never throws. */
export function verifyAssertion(a: Assertion, o: AssertionCheck): { ok: true; signCount: number; uv: boolean } | { ok: false; reason: string } {
  const bad = (reason: string) => ({ ok: false as const, reason });
  try {
    const ad = Buffer.from(a.authenticatorData), cd = Buffer.from(a.clientDataJSON), sig = Buffer.from(a.signature);
    if (ad.length < 37 || ad.length > 4096 || cd.length > 4096 || sig.length > 80) return bad("bad size");
    const c = JSON.parse(cd.toString("utf8")) as { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
    if (c.type !== "webauthn.get") return bad("wrong ceremony type");
    if (c.challenge !== o.challenge) return bad("wrong challenge");
    if (typeof c.origin !== "string" || !o.origins.includes(c.origin)) return bad("wrong origin");
    if (c.crossOrigin === true) return bad("cross-origin");
    if (!ad.subarray(0, 32).equals(sha(o.rpId))) return bad("wrong rpId");
    const up = !!(ad[32] & 1), uv = !!(ad[32] & 4);
    if (!up) return bad("user presence missing");
    if (o.requireUV !== false && !uv) return bad("user verification missing");
    const count = ad.readUInt32BE(33);
    if ((count !== 0 || o.prevSignCount !== 0) && count <= o.prevSignCount) return bad("signCount did not advance");
    if (!strictDer(sig)) return bad("bad signature encoding");
    if (!verify("sha256", Buffer.concat([ad, sha(cd)]), { key: o.publicKey, dsaEncoding: "der" }, sig)) return bad("bad signature");
    return { ok: true, signCount: count, uv };
  } catch { return bad("malformed assertion"); }
}

/** One-time challenges, each bound to one approval (`trail|action|target`). */
export class ChallengeStore {
  private m = new Map<string, { binding: string; exp: number }>();
  issue(binding: string, ttlMs = 120_000, now = Date.now()): string {
    for (const [k, v] of this.m) if (v.exp < now) this.m.delete(k);
    if (this.m.size >= 10_000) throw new RangeError("too many open challenges");
    const c = randomBytes(32).toString("base64url"); this.m.set(c, { binding, exp: now + ttlMs }); return c;
  }
  /** True once, for the binding it was issued for, before it expires. */
  consume(challenge: string, binding: string, now = Date.now()): boolean {
    const v = this.m.get(challenge); this.m.delete(challenge);
    return !!v && v.binding === binding && v.exp >= now;
  }
}

export interface PasskeyOptions {
  approver: VernotIdentity; store: ChallengeStore;
  /** The stored credential. `signCount` is updated after each good assertion; persist it in `save`. */
  credential: { publicKey: KeyObject; signCount: number; save?: (n: number) => void };
  rpId: string; origins: string[]; requireUV?: boolean;
  /** Ask the person's authenticator to sign this challenge. */
  getAssertion: (challenge: string) => Promise<Assertion>;
}

/** A `sign` hook for `EmailTrail.reviewed`: the approval is signed only after a fresh passkey assertion over a challenge bound to this exact review. */
export function passkeyApprovalSigner(o: PasskeyOptions): (p: ApprovalParams) => Promise<HumanApproval> {
  return async (p) => {
    const binding = `${p.trail}|${p.action}|${p.target}`;
    const challenge = o.store.issue(binding);
    const a = await o.getAssertion(challenge);
    if (!o.store.consume(challenge, binding)) throw new Error("passkey: challenge expired or already used");
    const r = verifyAssertion(a, { publicKey: o.credential.publicKey, rpId: o.rpId, origins: o.origins, challenge, prevSignCount: o.credential.signCount, requireUV: o.requireUV });
    if (!r.ok) throw new Error("passkey: " + r.reason);
    o.credential.signCount = r.signCount; o.credential.save?.(r.signCount);
    return signApproval(o.approver, { ...p, method: "passkey" });
  };
}
