// SPDX-License-Identifier: Apache-2.0
/**
 * `vernot-mcp run -- <command>`: sits between an MCP client and a stdio MCP server and keeps
 * a signed, hash-chained trail of every tools/call and its result.
 *
 * Observe (default): traffic passes through byte for byte. Each call is checked for a VERNOT
 * signature and the trail notes what --enforce would have done. Nothing is refused. The one
 * change: a tools/call's `vernot.*` `_meta` members reach the server only when signed, so a
 * verified call goes through with its signed arguments and members, and an unverified one
 * without any `vernot.*` member.
 * Enforce: a tools/call without a valid signature from a trusted peer is refused, the server
 * runs the signed arguments, the trail must be written before the call goes through, and
 * lines are parsed strictly (no duplicate keys) and re-serialised before forwarding.
 * Either way, a call that arrives signed gets a signed result back (spec 6.4).
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { basename, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { sdk, trail as trailLib, env, ijson, type ToolCallParams, type ToolResult } from "./ref.js";
import { signingIdentity, readPeers, vernotHome, type KeyOptions } from "./keys.js";
import { fileReplayGuard } from "../replayFile.js";
import { newTrailFile, trailsDir } from "./store.js";

export const VERNOT_ERROR_CODE = -32050;

export interface RunOptions {
  command: string;
  args: string[];
  enforce?: boolean;
  peersFile?: string;
  /** Where seen call ids are kept (default VERNOT_HOME/replay-run-<name>.log). */
  replayFile?: string;
  name?: string;
  trailDir?: string;
  key?: KeyOptions;
  quiet?: boolean;
  stdin?: Readable;
  stdout?: Writable;
  stderr?: Writable;
}

type Msg = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };
const isObj = (m: unknown): m is Msg => !!m && typeof m === "object" && !Array.isArray(m);
const isToolCall = (m: unknown): m is Msg => isObj(m) && m.method === "tools/call" && m.id !== undefined && m.id !== null;
const isResponse = (m: unknown): m is Msg => isObj(m) && m.method === undefined && m.id !== undefined && (m.result !== undefined || m.error !== undefined);
const idKey = (id: unknown) => `id:${JSON.stringify(id)}`;
const refusal = (id: unknown, reason: string) =>
  ({ jsonrpc: "2.0", id, error: { code: VERNOT_ERROR_CODE, message: `vernot: ${reason}`, data: { vernot: reason } } });

interface Check {
  signed: boolean; verified: boolean; reason?: string; signer?: string;
  bound?: { name: string; arguments: Record<string, unknown>; meta?: Record<string, unknown>; vid: string; from: string };
}

const RUNNERS = new Set(["npx", "uvx", "bunx", "pnpx", "node", "python", "python3", "uv", "deno", "bun", "docker", "pipx"]);

/** A short trail name from the command: the package for npx-style runners, else the program. Never other arguments. */
export function serverName(command: string, args: string[]): string {
  const prog = basename(command).replace(/\.(cmd|exe)$/i, "");
  if (!RUNNERS.has(prog)) return prog;
  const pkg = args.find((a) => !a.startsWith("-") && !["run", "x", "exec", "dlx"].includes(a));
  // Something like KEY=value or a URL may be a secret: then just the program name.
  return pkg && !/[=:]/.test(pkg) ? basename(pkg.replace(/@[^@/]*$/, "")).replace(/\.(ts|js|mjs|py)$/, "") || prog : prog;
}

/** Runs the wrapped server until it exits. Returns its exit code. */
export async function run(o: RunOptions): Promise<number> {
  const stdin = o.stdin ?? process.stdin, stdout = o.stdout ?? process.stdout, stderr = o.stderr ?? process.stderr;
  const say = (s: string) => { if (!o.quiet) stderr.write(`vernot: ${s}\n`); };
  const enforce = o.enforce === true;
  const { id, source } = await signingIdentity(o.key);
  // Only the listed peers may sign calls. Our own key signs the trail, so it is never a peer:
  // a record from a shared trace must not pass as a call.
  const name = o.name ?? serverName(o.command, o.args);
  // Seen calls are kept on disk per wrapped server, so a restart does not reopen the replay window.
  const replayFile = o.replayFile ?? join(vernotHome(), `replay-run-${name.replace(/[^A-Za-z0-9._-]/g, "_")}.log`);
  const replayGuard = fileReplayGuard(replayFile);
  const v = sdk.vernot({ identity: id, peers: readPeers(o.peersFile).filter((p) => p.key_id !== id.keyId), format: "binary", replayGuard });
  const tf = newTrailFile(o.trailDir ?? trailsDir(), name, enforce ? "enforce" : "observe", id, source);
  let writeFailed = false;
  const t = new trailLib.Trail(v, {
    to: id.keyId, redactable: true,
    onRecord: (rec) => {
      // After one failed write, write nothing more: the file stays a chain that verifies.
      if (writeFailed) throw new Error("the trail could not be written earlier");
      try { tf.write(rec); } catch (e) {
        if (!writeFailed) say(`could not write the trail: ${(e as Error).message}`);
        writeFailed = true;
        throw e;
      }
    },
  });

  const child = spawn(o.command, o.args, { stdio: ["pipe", "pipe", "inherit"], shell: process.platform === "win32" });
  child.stdin.on("error", (e) => say(`server input closed: ${e.message}`));
  stdout.on("error", () => child.kill("SIGTERM"));
  const toServer = (line: string): void => { if (child.stdin.writable) child.stdin.write(line + "\n"); };
  const toClient = (line: string): void => { stdout.write(line + "\n"); };
  const pending = new Map<string, { started: number; reply?: { vid: string; from: string } }>();
  const lists = new Map<string, { vid: string; from: string }>();
  const logErr = (e: unknown) => say(`trail: ${(e as Error).message}`);

  say(`${enforce ? "enforcing" : "observing (nothing is refused)"} ${name}, key ${id.keyId.slice(0, 12)}… (${source})`);
  say(`signed trail: ${tf.file}`);
  say(`view it: npx @vernotprotocol/mcp trail`);

  async function check(p: ToolCallParams): Promise<Check> {
    if (p._meta !== undefined && p._meta !== null && !env.isMetaObject(p._meta)) return { signed: false, verified: false, reason: "invalid_message" };
    const e = p._meta?.[env.MCP_META_KEY];
    if (e === undefined) return { signed: false, verified: false, reason: "signature_required" };
    const r = await v.verify(e, { anySender: true });
    if (!r.verified) return { signed: true, verified: false, reason: r.rejectReason ?? "bad_signature" };
    if (r.msg.metadata[trailLib.TRAIL_KEY] !== undefined) return { signed: true, verified: false, reason: "trail_record_not_a_call" };
    const b = await env.bindToolCall(p, r.msg, r.envelopeFormat ?? "NQ2");
    if (!b.ok) return { signed: true, verified: false, reason: b.reason };
    return { signed: true, verified: true, signer: r.keyId, bound: { name: b.name, arguments: b.arguments, ...(b.meta ? { meta: b.meta } : {}), vid: r.msg.id, from: r.keyId } };
  }

  async function onCall(m: Msg, line: string) {
    const p = (isObj(m.params) ? m.params : {}) as unknown as ToolCallParams;
    const c = await check(p);
    const action = c.verified ? "allowed" : enforce ? "refused" : "would_refuse";
    // vernot_meta: the signed vernot.* members (the capability that authorised the call).
    const meta = {
      vernot_proxy: { mode: enforce ? "enforce" : "observe", signed: c.signed, verified: c.verified, action, ...(c.signer ? { signer: c.signer } : {}), ...(c.reason ? { reason: c.reason } : {}) },
      ...(c.bound?.meta ? { vernot_meta: c.bound.meta } : {}),
    };
    const k = idKey(m.id);
    const rec = t.call(k, c.bound?.name ?? String(p.name ?? ""), c.bound?.arguments ?? p.arguments ?? {}, meta);
    if (enforce) {
      // No record, no call.
      try { await rec; } catch { toClient(JSON.stringify(refusal(m.id, "trail_unavailable"))); return; }
      if (!c.verified) {
        toClient(JSON.stringify(refusal(m.id, c.reason!)));
        t.result(k, { error: `vernot: ${c.reason}` }, true).catch(logErr);
        return;
      }
    } else rec.catch(logErr);
    pending.set(k, { started: Date.now(), reply: c.bound && { vid: c.bound.vid, from: c.bound.from } });
    const plainMeta = env.isMetaObject(p._meta) ? p._meta : undefined;
    if (c.bound) {
      // Verified: the signed arguments and vernot.* members, never the plain ones.
      const _meta = plainMeta || c.bound.meta ? { ...env.unsignedMcpMeta(plainMeta ?? {}), ...(c.bound.meta ?? {}) } : undefined;
      toServer(JSON.stringify({ ...m, params: { ...p, name: c.bound.name, arguments: c.bound.arguments, ...(_meta ? { _meta } : {}) } }));
    } else if (plainMeta && env.signedMcpMeta(plainMeta)) {
      // Observe, not verified: unsigned vernot.* members never reach the server.
      toServer(JSON.stringify({ ...m, params: { ...p, _meta: env.unsignedMcpMeta(plainMeta) } }));
    } else toServer(line);
  }

  async function onClientLine(line: string) {
    if (!line.trim()) return;
    let m: unknown;
    try { m = enforce ? ijson.parseIJson(line) : JSON.parse(line); } catch {
      if (!enforce) return toServer(line);
      // Not forwarded: the server might read it differently (a duplicate key, for one).
      say("refused a line that is not strict JSON");
      let id: unknown = null;
      try { const loose = JSON.parse(line); if (isObj(loose) && loose.method && loose.id != null) id = loose.id; else if (isObj(loose)) return; } catch { /* no id */ }
      return toClient(JSON.stringify(refusal(id, "invalid_json")));
    }
    if (Array.isArray(m)) {
      const calls = m.filter(isToolCall);
      if (calls.length && enforce) {
        toClient(JSON.stringify(m.filter((x) => isObj(x) && x.method && x.id != null).map((x) => refusal((x as Msg).id, "batch_not_supported"))));
        return;
      }
      for (const c of calls) {
        const p = (isObj(c.params) ? c.params : {}) as unknown as ToolCallParams;
        t.call(idKey(c.id), String(p.name ?? ""), p.arguments ?? {}, { vernot_proxy: { mode: "observe", signed: false, verified: false, action: "would_refuse", reason: "batch" } }).catch(logErr);
        pending.set(idKey(c.id), { started: Date.now() });
      }
      // Batched calls are never verified, so their vernot.* members are dropped.
      const strip = (x: unknown) => {
        if (!isObj(x) || x.method !== "tools/call" || !isObj(x.params) || !env.isMetaObject(x.params._meta) || !env.signedMcpMeta(x.params._meta)) return x;
        return { ...x, params: { ...x.params, _meta: env.unsignedMcpMeta(x.params._meta) } };
      };
      return toServer(m.some((x) => strip(x) !== x) ? JSON.stringify(m.map(strip)) : line);
    }
    if (isToolCall(m)) return onCall(m, line);
    if (isObj(m) && m.method === env.TOOLS_LIST_METHOD && m.id != null) return onList(m, line);
    toServer(enforce ? JSON.stringify(m) : line);
  }

  /** A signed tools/list gets a signed list back (spec 6.4), so a client that requires signatures can list tools. */
  async function onList(m: Msg, line: string) {
    const p = (isObj(m.params) ? m.params : {}) as { _meta?: Record<string, unknown> };
    const e = p._meta?.[env.MCP_META_KEY];
    if (e !== undefined) {
      const r = await v.verify(e, { anySender: true });
      const b = r.verified ? env.bindToolsList(p as never, r.msg, r.envelopeFormat ?? "NQ2") : { ok: false as const, reason: r.rejectReason ?? "bad_signature" };
      if (b.ok) lists.set(idKey(m.id), { vid: r.msg.id, from: r.keyId });
      else if (enforce) return toClient(JSON.stringify(refusal(m.id, b.reason)));
    }
    toServer(enforce ? JSON.stringify(m) : line);
  }

  async function signList(m: Msg, line: string) {
    const req = lists.get(idKey(m.id))!;
    lists.delete(idKey(m.id));
    if (m.error !== undefined || !isObj(m.result)) return toClient(line);
    try {
      const r = m.result as unknown as { tools: unknown[]; _meta?: Record<string, unknown> };
      const signed = await v.sign(await env.toolsListResultMessage(r, req.vid, sdk.freshId("res")), req.from);
      toClient(JSON.stringify({ ...m, result: { ...r, _meta: { ...(r._meta ?? {}), [env.MCP_META_KEY]: signed } } }));
    } catch (e) {
      say(`could not sign a tool list: ${(e as Error).message}`);
      toClient(line);
    }
  }

  async function onResult(m: Msg, line: string) {
    const k = idKey(m.id);
    const pend = pending.get(k)!;
    pending.delete(k);
    const r = (isObj(m.result) ? m.result : {}) as unknown as ToolResult;
    const isError = m.error !== undefined || r.isError === true;
    const { _meta: _drop, ...plain } = r;
    t.result(k, m.error !== undefined ? { error: m.error } : plain, isError, { vernot_proxy: { ms: Date.now() - pend.started } }).catch(logErr);
    if (!pend.reply || m.error !== undefined || !isObj(m.result)) return toClient(line);
    try {
      const rm = await env.toolResultMessage(r, pend.reply.vid, sdk.freshId("res"));
      const signed = await v.sign(rm, pend.reply.from);
      toClient(JSON.stringify({ ...m, result: { ...r, _meta: { ...(r._meta ?? {}), [env.MCP_META_KEY]: signed } } }));
    } catch (e) {
      say(`could not sign a result: ${(e as Error).message}`);
      toClient(line);
    }
  }

  async function onServerLine(line: string) {
    let m: unknown;
    try { m = JSON.parse(line); } catch { return toClient(line); }
    if (isResponse(m) && pending.has(idKey(m.id))) return onResult(m, line);
    if (isResponse(m) && lists.has(idKey(m.id))) return signList(m, line);
    if (Array.isArray(m)) {
      for (const x of m) if (isResponse(x) && pending.has(idKey(x.id))) {
        const k = idKey(x.id), pend = pending.get(k)!;
        pending.delete(k);
        const r = (isObj(x.result) ? x.result : {}) as Record<string, unknown>;
        t.result(k, x.error !== undefined ? { error: x.error } : r, x.error !== undefined || r.isError === true, { vernot_proxy: { ms: Date.now() - pend.started } }).catch(logErr);
      }
    }
    toClient(line);
  }

  // Each direction is handled in order; the two run side by side.
  const lines = (input: Readable, handle: (l: string) => Promise<void> | void) => {
    let q: Promise<void> = Promise.resolve();
    const rl = createInterface({ input, crlfDelay: Infinity });
    rl.on("line", (l) => { q = q.then(() => handle(l)).catch((e) => say((e as Error).message)); });
    return new Promise<void>((res) => rl.on("close", () => { q.then(() => res()); }));
  };
  lines(stdin, onClientLine).then(() => child.stdin.end());
  const serverDone = lines(child.stdout, onServerLine);

  const forward = (sig: NodeJS.Signals) => () => child.kill(sig);
  const sigs: NodeJS.Signals[] = ["SIGINT", "SIGTERM"];
  const handlers = sigs.map((s) => { const h = forward(s); process.on(s, h); return [s, h] as const; });

  const code = await new Promise<number>((res) => {
    child.on("error", (e) => { say(`could not start ${o.command}: ${e.message}`); res(127); });
    child.on("exit", (c, s) => res(c ?? (s ? 128 : 1)));
  });
  await serverDone;
  await t.flush();
  for (const [s, h] of handlers) process.off(s, h);
  say(`${t.records.length} signed records in ${tf.file}`);
  return code;
}
