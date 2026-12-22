// How a case in vernot-audit-pack.json is applied: shared by the writer and the TypeScript test.
import { createHash } from "node:crypto";
import { verifyAuditExports, verifyAuditPack } from "../src/vernot/pack/auditCheck";
import { unzip } from "../src/vernot/pack/zipStore";

/** One change to a JSON file: a value at a path, or `remove`. */
export type Change = { at: Array<string | number>; to?: unknown; remove?: true };
export interface AuditCase {
  id: string;
  /** Check this one part on its own. Without it the whole folder is checked. */
  pack?: string;
  trust?: string;
  /** Changes to bundle.json in `pack`, with the hashes in its manifest made right again. */
  bundle?: Change[];
  /** Changes to the index file. */
  index?: Change[];
  /** Files in `pack`, or in the folder: text to put there, null to take one out, or { copy } of another. */
  files?: Record<string, string | null | { copy: string }>;
  expect?: unknown;
}
export interface AuditVectors { note: string; trust: Record<string, unknown>; index: string; folder: Record<string, string>; cases: AuditCase[] }

const te = new TextEncoder(), td = new TextDecoder();
const change = (data: Uint8Array, cs: Change[]): Uint8Array => {
  const j = JSON.parse(td.decode(data));
  for (const c of cs) {
    const last = c.at[c.at.length - 1], o = c.at.slice(0, -1).reduce((x, k) => x[k], j);
    if (!c.remove) o[last] = c.to; else if (Array.isArray(o)) o.splice(Number(last), 1); else delete o[last];
  }
  return te.encode(JSON.stringify(j));
};

export async function runCase(d: AuditVectors, c: AuditCase): Promise<Record<string, unknown>> {
  const folder: Map<string, Uint8Array> = new Map(Object.entries(d.folder).map(([n, b]) => [n, new Uint8Array(Buffer.from(b, "base64"))]));
  const trust = c.trust ? { trust: d.trust[c.trust] as never } : {};
  const edit = (m: Map<string, Uint8Array>) => {
    const from = new Map(m);
    for (const [n, x] of Object.entries(c.files ?? {})) if (x === null) m.delete(n); else m.set(n, typeof x === "string" ? te.encode(x) : from.get(x.copy)!);
  };
  let v: Record<string, unknown>;
  if (c.pack) {
    const inside = new Map((await unzip(folder.get(c.pack)!)).map((f) => [f.name, f.data]));
    if (c.bundle) {
      const b = change(inside.get("bundle.json")!, c.bundle);
      inside.set("bundle.json", b);
      inside.set("manifest.json", change(inside.get("manifest.json")!, [{ at: ["files", "bundle.json"], to: createHash("sha256").update(b).digest("hex") }]));
    }
    edit(inside);
    v = { ...await verifyAuditPack([...inside].map(([name, data]) => ({ name, data })), trust) };
  } else {
    if (c.index) folder.set(d.index, change(folder.get(d.index)!, c.index));
    edit(folder);
    v = { ...await verifyAuditExports([...folder.keys()], async (n) => folder.get(n)!, unzip, trust) };
  }
  // Key ids and warnings carry wording or fresh keys; the rest is the verdict.
  const { key_ids: _k, warnings: _w, ...rest } = v;
  return JSON.parse(JSON.stringify(rest));
}

