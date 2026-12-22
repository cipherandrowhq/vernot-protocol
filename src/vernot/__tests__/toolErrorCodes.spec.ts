// docs/vernot/TOOL-ERROR-CODES.md lists every code the checking tools give, and TypeScript and Python agree on them.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PACK_REASONS } from "../pack/proofPackage";
import { CUSTODY_LOG_REASONS } from "../custodyLog";
import { AUDIT_REASONS } from "../pack/auditCheck";
import { FILE_ANCHOR_REASONS } from "../selfAnchor";

const root = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const doc = read("docs/vernot/TOOL-ERROR-CODES.md");
/** Code to meaning, from the table under one heading. */
const table = (title: string) => {
  const at = doc.indexOf(`## ${title}\n`), end = doc.indexOf("\n## ", at + 1);
  if (at < 0) throw new Error(`no section ${title}`);
  return Object.fromEntries([...doc.slice(at, end < 0 ? undefined : end).matchAll(/^\| `([a-z_]+)` \| (.+) \|$/gm)].map((m) => [m[1], m[2]]));
};
const python = (file: string, name: string) => {
  const s = read(`kit/vernot-py/vernot/${file}`), at = s.indexOf(`${name} = {`);
  return Object.fromEntries([...s.slice(at, s.indexOf("\n}\n", at)).matchAll(/^ {4}"([a-z_]+)": "(.+)",$/gm)].map((m) => [m[1], m[2]]));
};
const codesIn = (file: string, re: RegExp) => [...new Set([...read(file).matchAll(re)].map((m) => m[0]))].sort();

describe("error codes of the checking tools", () => {
  it.each([
    ["Proof packages", PACK_REASONS, "proof_package.py", "PACK_REASONS"],
    ["Audit packs and scheduled exports", AUDIT_REASONS, "audit_check.py", "AUDIT_REASONS"],
    ["Key custody in the public log", CUSTODY_LOG_REASONS, "custody_log.py", "CUSTODY_LOG_REASONS"],
    ["File timestamps", FILE_ANCHOR_REASONS, "file_anchor.py", "FILE_ANCHOR_REASONS"],
  ] as const)("%s: the page, TypeScript and Python say the same", (title, ts, file, name) => {
    expect(Object.keys(ts).length).toBeGreaterThan(3);
    expect(python(file, name)).toEqual(ts);
    expect(table(title)).toEqual(Object.fromEntries(Object.entries(ts).map(([c, t]) => [c, t[0].toUpperCase() + t.slice(1)])));
  });

  it("several approvers: the page has every code of both", () => {
    const listed = Object.keys(table("Several approvers")).filter((c) => c !== "unavailable").sort();
    expect(codesIn("src/vernot/approvalQuorum.ts", /(?<=")quorum_[a-z_]+(?=")/g)).toEqual(listed);
    expect(codesIn("kit/vernot-py/vernot/approval.py", /(?<=")quorum_[a-z_]+(?=")/g)).toEqual(listed);
  });

  it("key custody proofs: the page has every code, and each check gives only those", () => {
    const listed = Object.keys(table("Key custody proofs")).sort();
    const used = ["Evidence", "Android", "Apple", "Tpm"].flatMap((f) => codesIn(`src/vernot/custody${f}.ts`, /(?<=")evidence_(?!sha256)[a-z_]+(?=")/g));
    expect([...new Set(used)].sort()).toEqual(listed);
  });
});
