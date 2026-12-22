import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import V from "../../../test-vectors/anchor/vectors.json";
import F from "../../../test-vectors/anchor/ots-finished.json";
import { checkAnchor, makeAnchors } from "../src/fileAnchor.js";

const un64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const by: Record<string, string> = { "freetsa.org": V["freetsa.tsr"], "timestamp.digicert.com": V["digicert.tsr"], "a.pool.opentimestamps.org": V["ots-a.bin"], "b.pool.opentimestamps.org": V["ots-b.bin"] };
const fetch = async (url: string) => {
  const u = new URL(url), b = (F.replies as Record<string, string>)[`${u.host}/${u.pathname.split("/").pop()}`] ?? by[u.host];
  return b ? new Response(un64(b)) : new Response("no", { status: 404 });
};

describe("file dating tools", () => {
  it("dates a file, finishes the Bitcoin proof, checks it, and never replaces a record", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "mcp-anchor-"));
    writeFileSync(join(cwd, "a.txt"), '{"checkpoints":["vernot anchor test vector"],"type":"vernot-anchor-v1"}');
    const d = { cwd, fetch, nonce: () => Uint8Array.from({ length: 8 }, (_, i) => 0x11 * (i + 1)) };
    const m = await makeAnchors({ paths: ["a.txt"] }, d);
    expect(m).toMatchObject({ ok: true, body: { files: [{ path: "a.txt", sha256: V.digest, dated_by: ["freetsa", "digicert"], bitcoin: "sent" }] } });
    expect(await makeAnchors({ paths: ["a.txt", "gone.txt"] }, d)).toMatchObject({ ok: false, body: { files: [{ error: "exists" }, { error: "ENOENT" }] } });
    expect(await makeAnchors({ paths: ["a.txt"], finish: true }, d)).toMatchObject({ ok: true, body: { files: [{ state: "finished" }] } });
    expect(await checkAnchor({ path: "a.txt" }, d)).toMatchObject({ ok: true, body: { authorities: 2, bitcoin: { state: "in_block", blocks: F.blocks } } });
    writeFileSync(join(cwd, "a.txt"), "changed");
    expect(await checkAnchor({ path: "a.txt" }, d)).toMatchObject({ ok: false, body: { reason: "wrong_file" } });
  });
});
