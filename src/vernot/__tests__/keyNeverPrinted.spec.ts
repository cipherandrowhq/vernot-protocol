import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { createIdentity } from "../sdk";
import { Stamper } from "../stampQueue";
import { registerAgentKey } from "../cloudRegister";
import { loadOrCreateIdentity } from "../identityFile";

const thrown = async (f: () => unknown) => { try { await f(); } catch (e) { return inspect(e); } throw new Error("did not throw"); };

describe("a secret never shows up in an error", () => {
  it("a damaged identity file", async () => {
    const seed = "5ec2e7".repeat(10);
    const path = join(mkdtempSync(join(tmpdir(), "vn-id-")), "identity.json");
    for (const text of [`{"vernot_identity":1,"seed":"${seed}`, `${seed}`, `{"seed":${seed}}`]) {
      writeFileSync(path, text);
      const said = await thrown(() => loadOrCreateIdentity(path));
      expect(said).toContain("not a VERNOT identity file");
      expect(said).not.toContain("5ec2e7");
    }
  });

  it("an API key with a line break inside it", async () => {
    const identity = await createIdentity(), apiKey = "vn_live_SECRET\nSECRET2";
    for (const f of [() => new Stamper({ apiUrl: "https://stamp.test", apiKey }), () => registerAgentKey({ apiUrl: "https://stamp.test", apiKey, identity, agentId: "a" })]) {
      const said = await thrown(f);
      expect(said).toContain("API key");
      expect(said).not.toContain("SECRET");
    }
  });

  it("line breaks around an API key are dropped, and it works", async () => {
    let sent = "";
    const s = new Stamper({ apiUrl: "https://stamp.test", apiKey: "vn_k\r\n", blind: false, fetch: (async (_u, i) => { sent = (i!.headers as Record<string, string>)["X-API-Key"]; return new Response(JSON.stringify({ stamped: true, receipt: {} })); }) as typeof fetch });
    expect((await s.stamp(new Uint8Array([9, 1]))).status).toBe("stamped");
    expect(sent).toBe("vn_k");
  });
});
