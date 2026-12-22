// Conformance adapter for the TypeScript reference implementation (src/vernot).
// Reads one JSON request per line on stdin ({ id, op, input }) and writes one JSON response per
// line ({ id, result } or { id, unsupported: true }). See conformance/README.md for each op.
//   node conformance/run.mjs -- npx tsx conformance/adapters/ts.mts
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { StaticKeyResolver, verifyVernot, type KeyRecord, type VerifyResult } from "../../src/vernot/verifier";
import { ReplayGuard } from "../../src/vernot/replayGuard";
import { verifySignedJ, isSignedJ } from "../../src/vernot/signedJ";
import { fromEnvelope } from "../../src/vernot/mcpEnvelope";
import { verifyInclusion, verifyConsistency } from "../../src/vernot/receipts/merkle";
import { verifyCheckpoint } from "../../src/vernot/receipts/checkpoint";
import { parseReceiptHeader } from "../../src/vernot/receipts/receiptHeader";
import { verifyTrail, type TrailRecord } from "../../src/vernot/trail";
import { verifyDelegation, MemoryGrantLedger, type DelegatedAction, type DelegationGrant } from "../../src/vernot/delegation";
import { staticGrantStatus } from "../../src/vernot/grantRevocation";
import { checkAcceptance } from "../../src/vernot/acceptance";
import { checkApprovalQuorum } from "../../src/vernot/approvalQuorum";
import type { VernotJ } from "../../src/vernot/core";

export const b64 = (s: string): Uint8Array => Uint8Array.from(Buffer.from(s, "base64"));
export const toB64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");

export interface KeyInput {
  key_id: string; public_key_b64: string; algorithm: string;
  registered_at?: string; expires_at?: string | null; revoked_at?: string | null; formats?: string[];
}
export const keyRecord = (k: KeyInput): KeyRecord => ({
  key_id: k.key_id, public_key: b64(k.public_key_b64), algorithm: k.algorithm as KeyRecord["algorithm"],
  agent_id: "", owner: "", registered_at: k.registered_at ?? "2026-01-01T00:00:00.000Z",
  expires_at: k.expires_at ?? null, revoked_at: k.revoked_at ?? null, ...(k.formats ? { formats: k.formats } : {}),
});

interface VerifyInput {
  envelope?: unknown; wire_b64?: string; keys: KeyInput[];
  verifier: { now: string; window_ms: number; skew_ms: number; recipient_key_ids: string[]; xwing_secret_key_b64?: string; deliveries?: number };
}
type VerifyOut = { verified: true; format: string | null; message: { id: string; type: string; content: string } } | { verified: false; error: string };

async function verify(input: VerifyInput): Promise<VerifyOut[]> {
  const v = input.verifier;
  const nowMs = Date.parse(v.now);
  const now = () => nowMs;
  const guard = new ReplayGuard({ windowMs: v.window_ms, maxSkewMs: v.skew_ms, now });
  const opts = {
    mode: "live" as const, resolver: new StaticKeyResolver(input.keys.map(keyRecord)), replayGuard: guard, now,
    recipientKeyIds: v.recipient_key_ids, ...(v.xwing_secret_key_b64 ? { recipientSecretKey: b64(v.xwing_secret_key_b64) } : {}),
  };
  const once = async (): Promise<VerifyOut> => {
    let r: VerifyResult;
    if (input.wire_b64 !== undefined) r = await verifyVernot(b64(input.wire_b64), opts);
    else if (isSignedJ(input.envelope)) r = await verifySignedJ(input.envelope, opts);
    else {
      let wire: Uint8Array;
      try { wire = fromEnvelope(input.envelope); } catch (e) {
        return { verified: false, error: /key_mismatch/.test((e as Error).message) ? "key_mismatch" : "invalid_message" };
      }
      r = await verifyVernot(wire, opts);
    }
    return r.verified
      ? { verified: true, format: r.format, message: { id: r.msg.id, type: r.msg.type, content: r.msg.content } }
      : { verified: false, error: r.rejectReason ?? "invalid_message" };
  };
  const out: VerifyOut[] = [];
  for (let i = 0; i < (v.deliveries ?? 1); i++) out.push(await once());
  return out;
}

interface DelegationInput {
  keys: KeyInput[]; trusted_roots: string[]; chain: DelegationGrant[]; signer_key_id: string; at: string;
  revoked_grants?: [string, string][]; ledger?: boolean; actions: DelegatedAction[];
}

async function delegation(input: DelegationInput): Promise<unknown[]> {
  const at = Date.parse(input.at);
  const opts = {
    resolver: new StaticKeyResolver(input.keys.map(keyRecord)), trustedRoots: input.trusted_roots, at,
    ...(input.revoked_grants ? { grantStatus: staticGrantStatus(input.revoked_grants) } : {}),
    ...(input.ledger ? { ledger: new MemoryGrantLedger(() => at) } : {}),
  };
  const out: unknown[] = [];
  for (const a of input.actions) {
    const r = await verifyDelegation(input.chain, input.signer_key_id, a, opts);
    out.push(r.ok ? { ok: true } : { ok: false, error: r.reason });
  }
  return out;
}

export async function handle(op: string, input: any): Promise<unknown> {
  switch (op) {
    case "verify":
      return verify(input);
    case "merkle.inclusion":
      return { valid: verifyInclusion(b64(input.leaf_hash_b64), input.index, input.tree_size, input.proof_b64.map(b64), b64(input.root_b64)) };
    case "merkle.consistency":
      return { valid: verifyConsistency(input.first, input.second, b64(input.first_root_b64), b64(input.second_root_b64), input.proof_b64.map(b64)) };
    case "checkpoint.verify": {
      const cp = verifyCheckpoint(input.note, b64(input.log_public_key_b64), input.origin);
      return cp ? { valid: true, checkpoint: { origin: cp.origin, size: cp.size, root_b64: toB64(cp.root), time: cp.time } } : { valid: false };
    }
    case "receipt_header.parse":
      try { return { valid: true, items: parseReceiptHeader(input.value) }; } catch { return { valid: false }; }
    case "trail.verify": {
      const rep = await verifyTrail(input.records as TrailRecord[], input.keys.map(keyRecord), {
        requireSealed: input.require_sealed === true, ...(input.head !== undefined ? { head: input.head } : {}),
      });
      return { ok: rep.ok, sealed: rep.sealed, records: rep.records };
    }
    case "delegation.verify":
      return delegation(input);
    case "acceptance.check": {
      const r = await checkAcceptance(input.reply as VernotJ, input.original, input.expect ?? {});
      return r.ok ? { ok: true, decision: r.acceptance.decision } : { ok: false, error: r.reason };
    }
    case "approval_quorum.check":
      return checkApprovalQuorum(input.approvals, input.rule, { resolver: new StaticKeyResolver(input.keys.map(keyRecord)), expect: input.expect, at: Date.parse(input.at) });
    default:
      return undefined;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const req = JSON.parse(line) as { id: string; op: string; input: unknown };
    let res: unknown;
    try {
      const result = await handle(req.op, req.input);
      res = result === undefined ? { id: req.id, unsupported: true } : { id: req.id, result };
    } catch (e) {
      res = { id: req.id, error: String((e as Error).message ?? e) };
    }
    process.stdout.write(JSON.stringify(res) + "\n");
  }
}
