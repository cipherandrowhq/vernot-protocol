// SPDX-License-Identifier: Apache-2.0
/**
 * One workflow step that signs one tool call (and its result, when there is one) as its own trail.
 * Used by the Flowise and Activepieces kits, which bundle it.
 */
import {
  Stamper, Trail, createIdentity, keyRecordToJson, loadOrCreateIdentity, publicRecord, registerAgentKey, verifyTrail,
  type VernotIdentity,
} from "@vernotprotocol/sdk";

export interface CloudOptions {
  apiKey?: string; apiUrl?: string; agentId: string; fetch?: typeof fetch;
  /** Without it, a service that is down does not stop the flow: the stamps say what happened. */
  required?: boolean;
  /** Told when the key or address cannot work and the calls are signed without stamps. n8n bans the console in nodes. */
  warn?: (message: string) => void;
}

/** Reads the text of a VERNOT identity file (what `loadOrCreateIdentity` writes), for hosts with no lasting disk. */
export async function identityFromText(text: string): Promise<VernotIdentity> {
  let d: { vernot_identity?: number; alg?: string; key_id?: string; seed?: string };
  try { d = JSON.parse(text); } catch { throw new Error("The agent key is not a VERNOT identity file"); }
  if (d?.vernot_identity !== 1 || d.alg !== "ML-DSA-44" || !/^[0-9a-f]{64}$/.test(d.seed ?? "")) {
    throw new Error("The agent key is not an ML-DSA-44 VERNOT identity file");
  }
  const id = await createIdentity({ seed: Uint8Array.from(d.seed!.match(/../g)!, (h) => parseInt(h, 16)) });
  if (d.key_id && d.key_id !== id.keyId) throw new Error("The agent key's key_id does not match its seed");
  return id;
}

/** The identity from pasted text, or from a file made on first use. */
export const readIdentity = (o: { text?: string; path?: string }): Promise<VernotIdentity> =>
  o.text?.trim() ? identityFromText(o.text) : loadOrCreateIdentity(o.path || undefined);

/** A stamper for VERNOT Cloud, with the agent's public key registered. Undefined without an API key. */
export async function cloudStamper(identity: VernotIdentity, o: CloudOptions): Promise<Stamper | undefined> {
  if (!o.apiKey) return undefined;
  const apiUrl = o.apiUrl || "https://api.vernot.dev", f = o.fetch ? { fetch: o.fetch } : {};
  const error = await registerAgentKey({ apiUrl, apiKey: o.apiKey, identity, agentId: o.agentId, ...f })
    .then((r) => (r.status === "failed" ? r.error : ""), (e: Error) => e.message || "no answer");
  if (error && o.required) throw new Error(`Could not register the agent key with VERNOT Cloud: ${error}`);
  try { return new Stamper({ apiUrl, apiKey: o.apiKey, signerPublicKey: identity.publicKey, ...f }); } catch (e) {
    o.warn?.(`VERNOT: signing without stamping. ${(e as Error).message}`); // a key that cannot work does not stop the flow either
    return undefined;
  }
}

export interface StepInput {
  toolName: string;
  args: unknown;
  /** Undefined signs the call only. */
  result?: unknown;
  isError?: boolean;
  /** Throw when the call could not be stamped, so the steps after this one do not run. */
  requireStamp?: boolean;
}

export async function signStep(identity: VernotIdentity, stamper: Stamper | undefined, s: StepInput) {
  if (!s.toolName) throw new Error("The tool name is empty");
  if (s.requireStamp && !stamper) throw new Error("Stopping when a stamp fails needs a VERNOT Cloud API key");
  const peers = [publicRecord(identity)];
  const trail = new Trail({ identity, peers }, stamper ? { stamper, stamp: s.requireStamp ? "required" : "best_effort" } : {});
  let failed: Error | undefined;
  try { await trail.call("step", s.toolName, s.args ?? {}); } catch (e) {
    // The tool has run, so its result is signed even when the call's stamp was refused.
    if (s.result === undefined || !trail.records.length) throw e;
    failed = e as Error;
  }
  if (s.result !== undefined) {
    try { await trail.result("step", s.result, Boolean(s.isError)); } catch (e) { failed ??= e as Error; }
  }
  // This step's output is the only copy: keep the records in the error.
  if (failed) throw new Error(`${failed.message}. The signed records so far: ${JSON.stringify(trail.records)}`);
  await trail.flush();
  const report = await verifyTrail(trail.records, peers);
  return {
    trailId: trail.trailId, signer: identity.keyId, verified: report.ok, problems: report.problems, answered: s.result !== undefined,
    /** Stamp state of each record: "stamped", "rejected", "pending", or "none" without an API key. */
    stamps: trail.records.map((r) => r.stamp?.status ?? "none"),
    /** The signed records. Keep these: they are the proof, and anyone with the public key can check them. */
    records: trail.records,
    publicKey: keyRecordToJson(peers[0]),
  };
}

/** A value typed into a text box: JSON when it parses, and an error naming the box when it must be JSON and is not. */
export function readJson(value: unknown, box: string, fallback: unknown): unknown {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch (e) { throw new Error(`${box} is not valid JSON: ${(e as Error).message}`); }
}
