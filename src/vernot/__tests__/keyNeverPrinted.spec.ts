// @reads none (only files it makes itself)
import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { stampCommand } from "../../../kit/vernot-sdk/bin/record";
import { snapshotPullCommand } from "../../../kit/vernot-sdk/bin/snapshot";
import { linkCommand } from "../../../kit/vernot-sdk/bin/link";
import { registryCommand } from "../selfRegistryCli";
import { createReceiptLink, deleteReceiptLink, listReceiptLinks } from "../receipts/link";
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

  const BAD = "vn_live_SECRET\nSECRET2", apiUrl = "http://127.0.0.1:9";
  const tmp = () => mkdtempSync(join(tmpdir(), "vn-key-"));

  it("receipt links with a line break inside the API key", async () => {
    const dir = tmp(), file = join(dir, "a.txt"), out = join(dir, "b.json"), id = "a".repeat(22), quiet = { out: () => {}, err: () => {} };
    writeFileSync(file, "x");
    await stampCommand([file], { identity: join(dir, "identity.json"), out, "no-stamp": true }, quiet, { env: {} });
    const bundle = JSON.parse(readFileSync(out, "utf8"));
    for (const f of [() => createReceiptLink({ apiUrl, apiKey: BAD, bundle }), () => listReceiptLinks({ apiUrl, apiKey: BAD }), () => deleteReceiptLink({ apiUrl, apiKey: BAD, id })]) {
      const said = await thrown(f);
      expect(said).toContain("API key");
      expect(said).not.toContain("SECRET");
    }
  });

  it("the command line, with a line break inside VERNOT_API_KEY", async () => {
    const dir = tmp(), file = join(dir, "a.txt"), trust = join(dir, "trust.json"), env = { VERNOT_API_KEY: BAD, VERNOT_API_URL: apiUrl };
    writeFileSync(file, "x");
    writeFileSync(trust, JSON.stringify({ registry: { public_key: "a" }, revocation_log: { public_key: "a" } }));
    const said: string[] = [], io = { out: (s: string) => said.push(s), err: (s: string) => said.push(s) };
    const identity = join(dir, "identity.json");
    const codes = [
      await stampCommand([file], { identity }, io, { env }),
      await stampCommand([file], { identity, register: "a" }, io, { env }),
      await snapshotPullCommand([], { trust, out: join(dir, "s.json") }, [], io, { env }),
      await linkCommand(["list"], {}, io, { env, cwd: dir }),
    ];
    expect(codes.every((c) => c !== 0)).toBe(true);
    expect(said.filter((s) => s.includes("API")).length).toBe(4);
    expect(said.join("\n")).not.toContain("SECRET");
    // Signing without stamping never uses the key, so a bad one is no reason to stop.
    expect(await stampCommand([file], { identity, "no-stamp": true }, io, { env })).toBe(0);
  });

  it("a damaged registry key file", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "registry.json"), "{}");
    writeFileSync(join(dir, "registry-keys.json"), "SECRET");
    const said: string[] = [];
    try { await registryCommand(["list", "--dir", dir], { out: (s: string) => said.push(s), err: (s: string) => said.push(s) } as never); } catch (e) { said.push(inspect(e)); }
    expect(said.join("\n")).toContain("not a registry key file");
    expect(said.join("\n")).not.toContain("SECRET");
  });

  it("a Stamper that is logged, and a key that is not text", async () => {
    const s = new Stamper({ apiUrl, apiKey: "vn_live_SECRET" });
    expect(inspect(s, { depth: 9 }) + JSON.stringify(s)).not.toContain("SECRET");
    expect(await thrown(() => new Stamper({ apiUrl, apiKey: ["SECRET\n"] as never }))).not.toContain("SECRET");
  });
});
