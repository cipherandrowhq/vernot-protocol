// The SDK entry exports the record helpers without clashing with delegation's scopeAllows.
import { describe, expect, it } from "vitest";
import * as sdk from "../index";

describe("stamp any record: SDK exports", () => {
  it("scopeAllows stays delegation's; the record one is stampScopeAllows", () => {
    expect(sdk.scopeAllows(["pay:*"], "pay:send")).toBe(true);
    expect(sdk.stampScopeAllows("everything", "recording")).toBe(true);
    expect(sdk.stampScopeAllows("tools", "transcript")).toBe(false);
    expect(typeof sdk.stampRecord).toBe("function");
    expect(typeof sdk.verifyRecord).toBe("function");
  });

  it("inferRecordKind and hashFile are exported", async () => {
    expect(["a.WAV", "a.mp3", "a.txt", "a.vtt", "a.eml", "a.pdf", "noext", ".txt"].map(sdk.inferRecordKind))
      .toEqual(["recording", "recording", "transcript", "transcript", "message", "file", "file", "transcript"]);
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const p = join(mkdtempSync(join(tmpdir(), "vh-")), "x.bin");
    writeFileSync(p, "abc");
    expect(await sdk.hashFile(p)).toEqual({ sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", size: 3 });
  });
});
