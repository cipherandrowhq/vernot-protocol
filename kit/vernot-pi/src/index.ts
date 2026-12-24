// SPDX-License-Identifier: Apache-2.0
/**
 * VERNOT for Pi (`@earendil-works/pi-coding-agent` 1.x): a Pi extension that signs every tool call before it runs
 * and its result after, into one hash chained trail per session, written to a JSONL file.
 */
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  Stamper, Trail, loadOrCreateIdentity, publicRecord, registerAgentKey, verifyTrail,
  type StampMode, type VernotIdentity,
} from "@vernotprotocol/sdk";
import { TrailFile } from "./trailFile";

/** The part of Pi's extension API this uses, so the package does not depend on a Pi version. */
export interface PiLike {
  on(event: string, handler: (event: any, ctx: any) => unknown): void;
  registerCommand?(name: string, options: { description?: string; handler: (args: string, ctx: any) => Promise<void> }): void;
}

export interface VernotPiOptions {
  /** The agent's key. Default: the key file at `VERNOT_IDENTITY`, created on first use. */
  identity?: VernotIdentity;
  /** Where trails are written. Default: `VERNOT_PI_DIR`, else `~/.vernot/pi`. */
  dir?: string;
  /** VERNOT Cloud key. Default: `VERNOT_API_KEY`. Without one, calls are signed and not stamped. */
  apiKey?: string;
  apiUrl?: string;
  /** "required" blocks a tool call that could not be stamped. Default: `VERNOT_STAMP`, else "best_effort". */
  stamp?: StampMode;
  fetch?: typeof fetch;
}

const text = (e: unknown) => (e as Error)?.message ?? String(e);

/** Builds the extension with your own options. The default export reads them from the environment. */
export function vernotPi(opts: VernotPiOptions = {}): (pi: PiLike) => void {
  return (pi) => {
    const env = process.env;
    const dir = opts.dir ?? env.VERNOT_PI_DIR ?? join(homedir(), ".vernot", "pi");
    const stamp = opts.stamp ?? (env.VERNOT_STAMP as StampMode | undefined) ?? "best_effort";
    let current: Promise<{ trail: Trail; file: TrailFile; identity: VernotIdentity }> | undefined;
    const signed = new Set<string>();

    const open = () => (current ??= (async () => {
      const identity = opts.identity ?? await loadOrCreateIdentity(env.VERNOT_IDENTITY || undefined);
      const apiKey = opts.apiKey ?? env.VERNOT_API_KEY;
      const apiUrl = opts.apiUrl ?? env.VERNOT_API_URL ?? "https://api.vernot.dev";
      let stamper: Stamper | undefined;
      if (apiKey) {
        const error = await registerAgentKey({ apiUrl, apiKey, identity, agentId: "pi", ...(opts.fetch ? { fetch: opts.fetch } : {}) })
          .then((r) => (r.status === "failed" ? r.error : ""), (e: unknown) => text(e) || "no answer");
        if (error && stamp === "required") throw new Error(`could not register the agent key: ${error}`);
        try { stamper = new Stamper({ apiUrl, apiKey, signerPublicKey: identity.publicKey, ...(opts.fetch ? { fetch: opts.fetch } : {}) }); } catch (e) {
          if (stamp === "required") throw e;
          console.warn(`VERNOT: signing without stamping. ${text(e)}`); // a key that cannot work does not block the tools either
        }
      }
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = new TrailFile();
      const trail = new Trail({ identity, peers: [publicRecord(identity)] }, {
        ...(stamper ? { stamper } : {}), stamp,
        onRecord: file.add,
      });
      file.path = join(dir, `${trail.trailId}.jsonl`);
      return { trail, file, identity };
    })());

    const close = async () => {
      const was = current;
      current = undefined;
      signed.clear();
      if (!was) return;
      const { trail, file } = await was;
      if (trail.records.length) await trail.seal();
      await trail.flush();
      file.flush();
    };

    // A call that could not be signed, or whose trail cannot be saved, does not run: Pi blocks it and tells the model why.
    pi.on("tool_call", async (event) => {
      try {
        const { trail, file } = await open();
        file.flush();
        await trail.call(event.toolCallId, event.toolName, event.input,
          { "vernot.tool_call_id": event.toolCallId, ...(event.parentToolCallId ? { "vernot.parent_tool_call_id": event.parentToolCallId } : {}) });
        signed.add(event.toolCallId);
        file.flush();
        return undefined;
      } catch (e) {
        current?.catch(() => { current = undefined; });
        return { block: true, reason: `VERNOT could not sign this call: ${text(e)}` };
      }
    });

    // tool_execution_end carries the final result, also for a call another extension blocked after this one signed it.
    pi.on("tool_execution_end", async (event, ctx) => {
      if (!signed.delete(event.toolCallId)) return;
      try {
        const { trail, file } = await open();
        await trail.result(event.toolCallId, event.result?.content ?? event.result, Boolean(event.isError));
        file.flush();
      } catch (e) {
        ctx?.ui?.notify?.(`VERNOT could not sign a tool result: ${text(e)}`, "warning");
      }
    });

    pi.on("session_shutdown", async (_event, ctx) => {
      try { await close(); } catch (e) { ctx?.ui?.notify?.(`VERNOT could not save the end of this session's trail: ${text(e)}`, "warning"); }
    });

    pi.registerCommand?.("vernot", {
      description: "Check this session's signed trail and show where it is",
      handler: async (_args, ctx) => {
        if (!current) { ctx.ui.notify("VERNOT: no tool call signed in this session yet", "info"); return; }
        const { trail, file, identity } = await current;
        await trail.flush();
        const rep = await verifyTrail(trail.records, [publicRecord(identity)]);
        ctx.ui.notify(`VERNOT: ${trail.records.length} records, ${rep.ok ? "chain checks out" : `problems: ${rep.problems.join("; ")}`}\n${file.path}`, rep.ok ? "info" : "error");
      },
    });
  };
}

export default vernotPi();
