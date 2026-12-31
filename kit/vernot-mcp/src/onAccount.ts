// SPDX-License-Identifier: Apache-2.0
/**
 * Whose VERNOT Cloud account an answer is about, such as "Northwind" (Live). A person can have two connections on two
 * accounts, so every answer says it. Asked once for each API key, and a server that can't say it holds nothing up.
 */
import { createHash } from "node:crypto";
import { apiKey, apiUrl, call, type CloudDeps } from "./cloud.js";

const KEEP_MS = 10 * 60_000, ASK_MS = 4_000;
const known = new Map<string, { text: string; until: number }>();
const slot = (key: string, d: CloudDeps) => createHash("sha256").update(`${apiUrl(d.env)}\n${key}`).digest("hex");
const side = (key: string, says?: unknown) => ((says === "test" || says === "live" ? says : key.startsWith("vn_test_") ? "test" : "live") === "test" ? "Test" : "Live");
/** The name is what a customer typed, and an agent reads it: letters, digits and a few signs, in quotes. */
const plain = (v: unknown) => String(v ?? "").replace(/[^\p{L}\p{N} &'.-]+/gu, " ").replace(/ +/g, " ").trim().slice(0, 60);
const words = (key: string, name: unknown, says?: unknown) => (plain(name) ? `"${plain(name)}" (${side(key, says)})` : `an account with no name yet (${side(key, says)})`);

/** What the sign in already said, so the first answer needs no second question. */
export function noteAccount(key: string, name: unknown, d: CloudDeps = {}): string {
  const text = words(key, name);
  known.set(slot(key, d), { text, until: Date.now() + KEEP_MS });
  return text;
}

export async function onAccount(d: CloudDeps = {}): Promise<string | null> {
  const key = apiKey(d.env, d.cwd);
  if (!key) return null;
  const at = slot(key, d), had = known.get(at);
  if (had && had.until > Date.now()) return had.text;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const r = await Promise.race([call("/v1/account/whoami", { key }, d.fetch, d.env).catch(() => null), new Promise<null>((ok) => { timer = setTimeout(() => ok(null), ASK_MS); })]);
  clearTimeout(timer);
  // An older server does not know the question. The key itself still says Live or Test.
  if (!r?.ok) return `name not known (${side(key)})`;
  const text = words(key, r.body.name, r.body.side);
  known.set(at, { text, until: Date.now() + KEEP_MS });
  return text;
}
