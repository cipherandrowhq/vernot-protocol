/**
 * Model provenance (spec 12.9): which model produced a message, carried in signed metadata under
 * `vernot.model`, so the agent's signature (and any receipt over the wire) covers it. Prompts are
 * never carried, only their SHA-256.
 */
import { jcs } from "./jcs";
import { bytesToHex } from "./codebook";
import type { VernotJ } from "./core";

export const MODEL_META_KEY = "vernot.model";

/** The signed record. Unknown fields fail closed, like grants. */
export interface ModelProvenance {
  vernot_model: 1;
  /** Who serves the model, e.g. `anthropic`, `openai`, `self-hosted`. */
  provider: string;
  /** Model id as the provider names it, e.g. `claude-opus-5-5`. */
  model: string;
  /** Snapshot or build, when the id alone does not pin one. */
  version?: string;
  /** SHA-256 (hex) of the prompt: its UTF-8 text, or the JCS text of a message array. */
  prompt_sha256?: string;
  /** SHA-256 (hex) of the system prompt, same rule. */
  system_prompt_sha256?: string;
}

export interface ModelInput {
  provider: string;
  model: string;
  version?: string;
  /** Hashed here; the text is never kept or signed. A string, or any JSON value (a chat message array). */
  prompt?: unknown;
  systemPrompt?: unknown;
  /** Already-computed hashes, when the prompt is not at hand. */
  promptSha256?: string;
  systemPromptSha256?: string;
}

export type ProvenanceReason = "provenance_required" | "provenance_invalid" | "provenance_mismatch";
export type ProvenanceResult =
  | { ok: true; model: ModelProvenance }
  | { ok: true; none: true }
  | { ok: false; reason: ProvenanceReason; detail?: string };

const HEX64 = /^[0-9a-f]{64}$/;
const NAME_RE = /^[\x21-\x7e](?:[\x20-\x7e]{0,254}[\x21-\x7e])?$/;
const FIELDS = new Set(["vernot_model", "provider", "model", "version", "prompt_sha256", "system_prompt_sha256"]);
const te = new TextEncoder();

/** SHA-256 (hex) of a prompt as provenance hashes it: UTF-8 of a string, else of its JCS text. */
export async function promptHash(prompt: unknown): Promise<string> {
  const text = typeof prompt === "string" ? prompt : jcs(prompt);
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(text))));
}

function shapeProblem(p: unknown): string | null {
  if (!p || typeof p !== "object" || Array.isArray(p)) return "not an object";
  const o = p as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!FIELDS.has(k)) return `unknown field ${k}`;
  if (o.vernot_model !== 1) return "vernot_model must be 1";
  for (const k of ["provider", "model"]) if (typeof o[k] !== "string" || !NAME_RE.test(o[k] as string)) return `bad ${k}`;
  if (o.version !== undefined && (typeof o.version !== "string" || !NAME_RE.test(o.version))) return "bad version";
  for (const k of ["prompt_sha256", "system_prompt_sha256"]) {
    if (o[k] !== undefined && (typeof o[k] !== "string" || !HEX64.test(o[k] as string))) return `bad ${k}`;
  }
  return null;
}

/** Builds the record, hashing any prompt given. Throws on a bad field. */
export async function modelProvenance(p: ModelInput): Promise<ModelProvenance> {
  if (p.prompt !== undefined && p.promptSha256 !== undefined) throw new TypeError("modelProvenance: give prompt or promptSha256, not both");
  if (p.systemPrompt !== undefined && p.systemPromptSha256 !== undefined) throw new TypeError("modelProvenance: give systemPrompt or systemPromptSha256, not both");
  const prompt = p.prompt !== undefined ? await promptHash(p.prompt) : p.promptSha256;
  const system = p.systemPrompt !== undefined ? await promptHash(p.systemPrompt) : p.systemPromptSha256;
  const out: ModelProvenance = {
    vernot_model: 1, provider: p.provider, model: p.model,
    ...(p.version !== undefined ? { version: p.version } : {}),
    ...(prompt !== undefined ? { prompt_sha256: prompt } : {}),
    ...(system !== undefined ? { system_prompt_sha256: system } : {}),
  };
  const bad = shapeProblem(out);
  if (bad) throw new TypeError(`modelProvenance: ${bad}`);
  return out;
}

/** The metadata value for `vernot.model`: the record's JCS text. */
export const encodeProvenance = (p: ModelProvenance): string => {
  const bad = shapeProblem(p);
  if (bad) throw new TypeError(`encodeProvenance: ${bad}`);
  return jcs(p);
};

/** Parses a `vernot.model` metadata value. Null when it is not a well-formed record in JCS form. */
export function parseProvenance(v: unknown): ModelProvenance | null {
  if (typeof v !== "string") return null;
  let o: unknown;
  try { o = JSON.parse(v); } catch { return null; }
  if (shapeProblem(o) || jcs(o) !== v) return null;
  return o as ModelProvenance;
}

/** What a receiver expects. Every field given must match; `required` refuses a message without a record. */
export interface ProvenanceExpect {
  required?: boolean;
  provider?: string | readonly string[];
  model?: string | readonly string[];
  version?: string;
  promptSha256?: string;
  systemPromptSha256?: string;
}

/** Reads and checks the record a verified message carries. Run it only on a verified message. */
export function checkProvenance(msg: Pick<VernotJ, "metadata">, expect: ProvenanceExpect = {}): ProvenanceResult {
  const raw = msg.metadata?.[MODEL_META_KEY];
  if (raw === undefined) return expect.required ? { ok: false, reason: "provenance_required" } : { ok: true, none: true };
  const p = parseProvenance(raw);
  if (!p) return { ok: false, reason: "provenance_invalid" };
  const one = (want: string | readonly string[] | undefined, got: string | undefined) =>
    want === undefined || (typeof want === "string" ? want === got : got !== undefined && want.includes(got));
  const checks: [string, boolean][] = [
    ["provider", one(expect.provider, p.provider)], ["model", one(expect.model, p.model)], ["version", one(expect.version, p.version)],
    ["prompt_sha256", one(expect.promptSha256, p.prompt_sha256)], ["system_prompt_sha256", one(expect.systemPromptSha256, p.system_prompt_sha256)],
  ];
  const bad = checks.find(([, ok]) => !ok);
  return bad ? { ok: false, reason: "provenance_mismatch", detail: bad[0] } : { ok: true, model: p };
}
