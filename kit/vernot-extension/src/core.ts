// SPDX-License-Identifier: Apache-2.0
import {
  Trail, createIdentity, keyRecordFromJson, keyRecordToJson, publicRecord, verifyTrail,
  type FileAnchor, type KeyRecordJson, type TrailRecord, type VernotIdentity,
} from "@vernotprotocol/sdk";
import { identityFromText } from "../../shared/signStep";
import { outsideTime } from "./share";

export interface Page { title: string; url: string; text: string; selection: boolean }
/** The file a person keeps or sends: signed records, and the public key that checks them. */
export interface Proof {
  vernot_page: 1; publicKey: KeyRecordJson; records: TrailRecord[];
  /** Answers from outside time-stamp authorities over fingerprint(proof), when the person asked for them. */
  time?: { tsa: FileAnchor["tsa"] };
}
export type Checked =
  /** `time` is missing when the file has none, and null when it has one that does not hold. */
  | { ok: true; page: Page; signedAt: string; keyId: string; time?: { existedBy: string; services: number } | null }
  | { ok: false; reason: string };

/** The parts of chrome.storage.local used here. */
export interface Store { get(k: string | null): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void>; remove(k: string): Promise<void> }

export const MAX_TEXT = 1_000_000;
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/** This browser's signing key, made on first use. One tab at a time, so two tabs can't each make one. */
export async function browserKey(store: Store): Promise<VernotIdentity> {
  const get = async () => {
    const saved = (await store.get("key")).key as string | undefined;
    if (saved) return identityFromText(saved);
    const seed = crypto.getRandomValues(new Uint8Array(32));
    const id = await createIdentity({ seed });
    await store.set({ key: JSON.stringify({ vernot_identity: 1, alg: "ML-DSA-44", key_id: id.keyId, seed: hex(seed) }) });
    return id;
  };
  return globalThis.navigator?.locks ? navigator.locks.request("vernot-key", get) as Promise<VernotIdentity> : get();
}

export async function signPage(id: VernotIdentity, page: Page): Promise<Proof> {
  if (!page.text.trim()) throw new Error("There is no text to sign on this page.");
  if (page.text.length > MAX_TEXT) throw new Error("This page is too long. Select the part you need and try again.");
  const me = publicRecord(id);
  const trail = new Trail({ identity: id, peers: [me] }, { redactable: true });
  await trail.output({ source: "web_page", ...page }, "browser");
  await trail.seal();
  return { vernot_page: 1, publicKey: keyRecordToJson(me), records: trail.records };
}

/** Checks a proof with the key inside it: says whether it changed, and which key signed it. Not whose key that is. */
export async function checkProof(raw: string): Promise<Checked> {
  let p: Proof;
  try { p = JSON.parse(raw); } catch { return { ok: false, reason: "This is not a VERNOT page file." }; }
  if (p?.vernot_page !== 1 || !Array.isArray(p.records)) return { ok: false, reason: "This is not a VERNOT page file." };
  try {
    const report = await verifyTrail(p.records, [keyRecordFromJson(p.publicKey)]);
    const first = p.records[0], page = (first?.values as { output?: Page } | undefined)?.output;
    if (!report.ok || !report.sealed || p.records.length !== 2 || !page || typeof page.text !== "string") {
      return { ok: false, reason: "This file was changed after it was signed, or is incomplete." };
    }
    return { ok: true, page, signedAt: signedAt(p), keyId: p.publicKey.key_id, ...(p.time === undefined ? {} : { time: await outsideTime(p).catch(() => null) }) };
  } catch {
    return { ok: false, reason: "This file was changed after it was signed, or is incomplete." };
  }
}

export const signedAt = (p: Proof): string => p.records[0].signed_at;

export async function saveProof(store: Store, p: Proof): Promise<string> {
  const id = `proof:${signedAt(p)}:${hex(crypto.getRandomValues(new Uint8Array(4)))}`;
  await store.set({ [id]: p });
  return id;
}
export async function listProofs(store: Store): Promise<[string, Proof][]> {
  return Object.entries(await store.get(null)).filter(([k]) => k.startsWith("proof:")).sort(([a], [b]) => (a < b ? 1 : -1)) as [string, Proof][];
}
/** The start of a key, short enough to read out. 64 bits, so making another key that shares it is out of reach for almost anyone. */
export const shortKey = (keyId: string) => keyId.slice(0, 16).replace(/(.{4})(?=.)/g, "$1 ");
export const pageOf = (p: Proof) => (p.records[0].values as { output: Page }).output;
export const fileName = (p: Proof) => {
  let host = "page";
  try { host = new URL(pageOf(p).url).hostname || host; } catch { /* keep the default */ }
  return `${host}-${signedAt(p).slice(0, 19).replace(/[:T]/g, "-")}.vernot.json`;
};
