// Both sides of harness/fuzz/node-python.fuzz.ts. askNode runs a request against src/vernot in this
// process; askPython sends the same request to peer.py (kit/vernot-py). Keep the two op lists the same.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { handle as conformance, keyRecord, b64, type KeyInput } from "../../../conformance/adapters/ts.mts";
import { StaticKeyResolver } from "../../../src/vernot/verifier";
import { ReplayGuard } from "../../../src/vernot/replayGuard";
import { parseSignedJ } from "../../../src/vernot/signedJ";
import { jcs } from "../../../src/vernot/jcs";
import { parseIJson } from "../../../src/vernot/ijson";
import { checkMessageDelegation, MemoryGrantLedger, type DelegatedAction } from "../../../src/vernot/delegation";
import { verifyApproval } from "../../../src/vernot/approval";
import { readGrantStatus, registryGrantStatus, staticGrantStatus, verifyGrantRevocation } from "../../../src/vernot/grantRevocation";
import { RevocationFeedClient, verifySignedRecord } from "../../../src/vernot/registryAuthority";
import type { VernotJ } from "../../../src/vernot/core";

export interface Request { op: string; input: any }
export type Answer = { result: unknown } | { threw: string };

const keys = (input: { keys: (KeyInput & { owner?: string })[] }) =>
  new StaticKeyResolver(input.keys.map((k) => ({ ...keyRecord(k), owner: k.owner ?? "" })));

async function handle(op: string, input: any): Promise<unknown> {
  switch (op) {
    case "json.canonical": {
      let v: unknown;
      try { v = parseIJson(input.text); } catch { return { ok: false }; }
      return { ok: true, jcs: jcs(v) };
    }
    case "sj.text": {
      let env: unknown;
      try { env = parseSignedJ(input.text); } catch { return [{ verified: false, error: "invalid_message" }]; }
      return conformance("verify", { ...input, envelope: env });
    }
    case "delegation.message": {
      const at = input.at_ms as number;
      const opts = {
        resolver: keys(input), trustedRoots: input.roots, at, required: true,
        ...(input.ledger ? { ledger: new MemoryGrantLedger(() => at) } : {}),
        grantStatus: input.revoked ? staticGrantStatus(input.revoked) : "off" as const,
      };
      const msg = { metadata: { "vernot.delegation_chain": input.chain_text } } as unknown as VernotJ;
      const out: unknown[] = [];
      for (const a of JSON.parse(input.actions_text) as DelegatedAction[]) {
        const r = await checkMessageDelegation(msg, input.signer, a, opts);
        out.push(r.ok ? { ok: true, expires_at: "expiresAt" in r ? r.expiresAt : null } : { ok: false, error: r.reason });
      }
      return out;
    }
    case "replay.run": {
      let now = 0;
      const g = new ReplayGuard({ windowMs: input.window_ms, maxSkewMs: input.skew_ms, maxWindowMs: input.max_window_ms, now: () => now });
      const out: string[] = [];
      for (const s of input.steps) { now = s.now; const r = await g.check("k", s.id, s.ts); out.push(r.ok ? "ok" : r.reason); }
      return out;
    }
    case "grant_status.read":
      return readGrantStatus(JSON.parse(input.answer_text), b64(input.registry_pk_b64), input.issuer, input.grant_id, input.now_ms, input.max_age_ms);
    case "grant_status.run": {
      let now = 0, answer: unknown = null;
      const check = registryGrantStatus({
        baseUrl: "https://registry.test", registryPublicKey: b64(input.registry_pk_b64), now: () => now, cacheMs: input.cache_ms,
        fetch: (async () => { if (answer === null) throw new Error("registry unreachable"); return Response.json(answer); }) as typeof fetch,
      });
      const out: string[] = [];
      for (const s of input.steps) { now = s.now; answer = s.answer; out.push(await check(input.issuer, input.grant_id, { fresh: s.fresh })); }
      return out;
    }
    case "grant_revocation.verify": {
      const r = await verifyGrantRevocation(JSON.parse(input.text), keys(input));
      return r.ok ? { ok: true } : { ok: false, reason: r.reason };
    }
    case "approval.verify": {
      const r = await verifyApproval(JSON.parse(input.text), { resolver: keys(input), approvers: input.approvers, at: input.at_ms });
      return r.ok ? { ok: true, decision: r.decision, principal: r.principal ?? null, method: r.method ?? null, expires_at: r.expiresAt ?? null } : { ok: false, reason: r.reason };
    }
    case "signed_record.verify": {
      const r = await verifySignedRecord(JSON.parse(input.text), b64(input.registry_pk_b64), input.key_id, input.now_ms);
      return r ? { ok: true, key_id: r.key_id, algorithm: r.algorithm, expires_at: r.expires_at ?? null, revoked_at: r.revoked_at ?? null,
        compromised_since: r.compromised_since ?? null, formats: r.formats ?? null } : { ok: false };
    }
    case "feed.run": {
      let now = 0;
      const c = new RevocationFeedClient(b64(input.log_pk_b64), input.origin, { maxCheckpointAgeMs: input.max_age_ms, now: () => now });
      const out: unknown[] = [];
      for (const s of input.steps) {
        now = s.now;
        const r = await c.apply(s.feed);
        out.push({ ok: r.ok, ...(r.ok ? {} : { reason: r.reason }), size: c.size, revoked: Object.fromEntries(c.revoked), compromised: Object.fromEntries(c.compromised) });
      }
      return out;
    }
    default:
      return conformance(op, input);
  }
}

export async function askNode(reqs: Request[]): Promise<Answer[]> {
  const out: Answer[] = [];
  for (const r of reqs) {
    // The wire form both sides read, so Node never sees a value (undefined, -0) Python could not get.
    const { op, input } = JSON.parse(JSON.stringify(r)) as Request;
    try { out.push({ result: JSON.parse(JSON.stringify(await handle(op, input))) }); } catch (e) {
      out.push({ threw: `${(e as Error).name}: ${(e as Error).message}`.slice(0, 200) });
    }
  }
  return out;
}

export async function askPython(reqs: Request[]): Promise<Answer[]> {
  const p = spawn(process.env.PYTHON ?? "python3", [fileURLToPath(new URL("./peer.py", import.meta.url))], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, PYTHONUTF8: "1" } });
  const done = new Promise<number | null>((res, rej) => { p.on("error", rej); p.on("close", res); });
  const out: Answer[] = [];
  const read = (async () => { for await (const line of createInterface({ input: p.stdout })) out.push(JSON.parse(line) as Answer); })();
  p.stdin.end(reqs.map((r) => JSON.stringify(r) + "\n").join(""));
  const code = await done;
  await read;
  if (code !== 0 || out.length !== reqs.length) throw new Error(`peer.py stopped with code ${code} after ${out.length} of ${reqs.length} answers. It needs kit/vernot-py (pip install -e kit/vernot-py).`);
  return out;
}
