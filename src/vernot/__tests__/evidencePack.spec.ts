import { describe, expect, it } from "vitest";
import { buildPackManifest, verifyPackFiles, type PackFile } from "../pack/manifest";

const te = new TextEncoder();
const files = (): PackFile[] => [
  { name: "receipts.jsonl", data: te.encode('{"n":1}\n{"n":2}\n') },
  { name: "keys.json", data: te.encode('{"k":1}') },
];
const sealed = () => { const f = files(); const m = buildPackManifest(f, { generatedAt: "2026-12-21T00:00:00.000Z", profile: "test" }); return { f, m }; };

describe("evidence pack manifest (vernot-evidence-pack/1)", () => {
  it("verifies an untouched pack and returns the manifest hash", () => {
    const { f, m } = sealed();
    const r = verifyPackFiles(f, m.manifest);
    expect(r).toMatchObject({ ok: true, manifest_sha256: m.manifest_sha256 });
  });
  it("refuses a changed byte, a removed file and an added file", () => {
    const { f, m } = sealed();
    const edited = f.map((x) => x.name === "keys.json" ? { ...x, data: te.encode('{"k":2}') } : x);
    expect(verifyPackFiles(edited, m.manifest)).toMatchObject({ ok: false, reason: "pack_file_changed", name: "keys.json" });
    expect(verifyPackFiles(f.slice(1), m.manifest)).toMatchObject({ ok: false, reason: "pack_file_missing", name: "receipts.jsonl" });
    expect(verifyPackFiles([...f, { name: "extra.txt", data: te.encode("x") }], m.manifest)).toMatchObject({ ok: false, reason: "pack_file_unlisted", name: "extra.txt" });
  });
  it("refuses a manifest edited after it was hashed, and unsafe names", () => {
    const { f, m } = sealed();
    const bad = { ...m.manifest, profile: "other" };
    expect(verifyPackFiles(f, bad, m.manifest_sha256)).toMatchObject({ ok: false, reason: "pack_manifest_changed" });
    expect(() => buildPackManifest([{ name: "../x", data: te.encode("x") }], { generatedAt: "2026-12-21T00:00:00.000Z", profile: "t" })).toThrow();
    expect(() => buildPackManifest([...files(), files()[0]], { generatedAt: "2026-12-21T00:00:00.000Z", profile: "t" })).toThrow();
  });
  it("refuses two files with one name, and a manifest that lists a file twice", () => {
    const { f, m } = sealed();
    expect(verifyPackFiles([...f, { name: "keys.json", data: te.encode('{"k":9}') }], m.manifest)).toMatchObject({ ok: false, reason: "pack_file_unlisted", name: "keys.json" });
    expect(verifyPackFiles(f, { ...m.manifest, files: [...m.manifest.files, m.manifest.files[0]] })).toMatchObject({ ok: false, reason: "pack_manifest_invalid" });
    expect(verifyPackFiles(f, { ...m.manifest, files: [null as never] })).toMatchObject({ ok: false, reason: "pack_manifest_invalid" });
  });
});
