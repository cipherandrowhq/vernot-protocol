import { describe, expect, it } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { stampRecord, verifyRecord, resolveScope, stampScopeAllows } from "../record";

const audio = new Uint8Array([1, 2, 3, 4, 5]);
const items = [
  { name: "CA1.wav", kind: "recording" as const, bytes: audio },
  { name: "CA1.txt", kind: "transcript" as const, bytes: "Agent: the fee is $0." },
  { name: "sms-1", kind: "message" as const, bytes: "Reply YES to confirm" },
];

describe("stamp any record", () => {
  it("signs a bundle and verifies the files; an edited file fails", async () => {
    const id = await createIdentity();
    const { bundle, skipped } = await stampRecord({ v: { identity: id, peers: [] }, items, scope: "everything", subject: "call CA1" });
    expect(skipped).toEqual([]);
    const files = { "CA1.wav": audio, "CA1.txt": "Agent: the fee is $0.", "sms-1": "Reply YES to confirm" };
    const ok = await verifyRecord(bundle!, files, [publicRecord(id)]);
    expect(ok).toMatchObject({ ok: true, stamped: false });
    const bad = await verifyRecord(bundle!, { ...files, "CA1.txt": "Agent: the fee is $50." }, [publicRecord(id)]);
    expect(bad.ok).toBe(false);
    expect(bad.problems.join()).toMatch(/CA1.txt/);
  });

  it("a changed manifest or a missing file is caught", async () => {
    const id = await createIdentity();
    const { bundle } = await stampRecord({ v: { identity: id, peers: [] }, items, scope: "everything" });
    const forged = { ...bundle!, manifest: { ...bundle!.manifest, items: bundle!.manifest.items.map((i) => ({ ...i, sha256: "0".repeat(64) })) } };
    expect((await verifyRecord(forged, {}, [publicRecord(id)])).problems.join()).toMatch(/manifest/);
    const missing = await verifyRecord(bundle!, { "CA1.wav": audio }, [publicRecord(id)]);
    expect(missing.ok).toBe(false);
  });

  it("scope leaves items out; the default is tools only", async () => {
    const id = await createIdentity();
    const r = await stampRecord({ v: { identity: id, peers: [] }, items, scope: "conversation" });
    expect(r.skipped.map((s) => s.name)).toEqual(["CA1.wav"]);
    expect(r.bundle!.manifest.items.map((i) => i.name)).toEqual(["CA1.txt", "sms-1"]);
    const none = await stampRecord({ v: { identity: id, peers: [] }, items });
    expect(none.bundle).toBeNull();
    expect(none.skipped).toHaveLength(3);
  });

  it("resolveScope: presets, switches, and bad input", () => {
    expect(resolveScope("tools").transcripts).toBe(false);
    expect(resolveScope({ transcripts: true })).toMatchObject({ transcripts: true, tool_calls: false });
    expect(stampScopeAllows("everything", "recording")).toBe(true);
    expect(() => resolveScope("all" as never)).toThrow();
    expect(() => resolveScope({ bogus: true } as never)).toThrow();
  });
});
