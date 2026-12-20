// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import * as links from "../src/receiptLinks";
import { fakeLinkCloud } from "../../../src/vernot/__tests__/fakeLinkCloud";
import { acknowledgeReceiptLink, parseLinkFragment } from "../../../src/vernot/receipts/link";

const bundle = { vernot_record: 1, envelope: { x: 1 }, manifest: { items: [{ name: "pod.pdf", kind: "file", sha256: "0".repeat(64), size: 3 }] } };
const KEY = "vk_test_good";
const dir = mkdtempSync(join(tmpdir(), "vernot-links-"));
writeFileSync(join(dir, "pod.vernot-record.json"), JSON.stringify(bundle));
writeFileSync(join(dir, "other.json"), JSON.stringify({ secret: "not a bundle" }));

// The fake Cloud behind a real local HTTP server, for the stdio server's global fetch.
let cloud = fakeLinkCloud(), srv: Server, url = "";
beforeAll(async () => {
  srv = createServer((req, res) => {
    let b = ""; req.on("data", (d) => { b += d; });
    req.on("end", async () => {
      const r = await cloud.fetch(`http://x${req.url}`, { method: req.method, headers: { ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}) }, ...(b ? { body: b } : {}) });
      res.statusCode = r.status; res.setHeader("content-type", "application/json"); res.end(await r.text());
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
});
afterAll(() => srv.close());

const noUserKey = mkdtempSync(join(tmpdir(), "vernot-cfg-"));
const deps = (env: Record<string, string> = { VERNOT_API_KEY: KEY }) => ({ env: { VERNOT_API_URL: "http://127.0.0.1:9", VERNOT_CONFIG_DIR: noUserKey, ...env } as NodeJS.ProcessEnv, fetch: cloud.fetch as typeof fetch, cwd: dir });

describe("receipt link client for agents", () => {
  it("is off unless the user opts in", () => {
    expect(links.linksEnabled({} as NodeJS.ProcessEnv)).toBe(false);
    expect(links.linksEnabled({ VERNOT_CLOUD: "1" } as NodeJS.ProcessEnv)).toBe(true);
    expect(links.linksEnabled({ VERNOT_API_KEY: " k " } as NodeJS.ProcessEnv)).toBe(true);
  });

  it("creates from a path or an object, returns no API key, then status reads acks", async () => {
    cloud = fakeLinkCloud();
    const a = await links.createLink({ bundle_path: "pod.vernot-record.json", owner_domain: "acme.com", footer: true }, deps());
    expect(a.ok).toBe(true);
    const body = a.body as any;
    expect(body.url).toMatch(/^https:\/\/vernot\.dev\/r\/#/);
    expect(body.footer.text).toContain(body.url);
    expect(JSON.stringify(a)).not.toContain(KEY);
    const b = await links.createLink({ bundle: JSON.stringify(bundle), expires_days: 5 }, deps());
    expect(b.ok).toBe(true);
    const p = parseLinkFragment(new URL(body.url).hash)!;
    await acknowledgeReceiptLink({ apiUrl: "http://127.0.0.1:9", ...p, name: "Dana", fetch: cloud.fetch });
    const st = await links.linkStatus(body.url, deps());
    expect(st).toMatchObject({ ok: true, body: { id: p.id, files: ["pod.pdf"], owner_domain: "acme.com", acknowledged: true, acks: [{ name: "Dana" }] } });
    const ls = await links.listLinks(deps());
    expect(ls).toMatchObject({ ok: true, body: { links: [{ id: p.id, acks: 1 }, { acks: 0 }] } });
  });

  it("reads the key from .vernot/api-key and says so plainly when there is none", async () => {
    cloud = fakeLinkCloud();
    const none = await links.createLink({ bundle_path: "pod.vernot-record.json" }, deps({}));
    expect(none).toMatchObject({ ok: false, body: { error: "no_api_key" } });
    expect((await links.listLinks(deps({}))).ok).toBe(false);
    expect(cloud.hits).toHaveLength(0);
    const kd = mkdtempSync(join(tmpdir(), "vernot-links-key-"));
    mkdirSync(join(kd, ".vernot")); writeFileSync(join(kd, ".vernot", "api-key"), KEY + "\n");
    expect((await links.listLinks({ ...deps({}), cwd: kd })).ok).toBe(true);
  });

  it("refuses a file that is not a record bundle and never sends it", async () => {
    cloud = fakeLinkCloud();
    for (const i of [{ bundle_path: "other.json" }, { bundle_path: "missing.json" }, {}, { bundle_path: "pod.vernot-record.json", bundle }, { bundle: "{" }]) {
      const r = await links.createLink(i, deps());
      expect(r.ok, JSON.stringify(i)).toBe(false);
      expect(r.body.error).toBe("invalid_input");
    }
    expect((await links.createLink({ bundle, expires_days: 401 }, deps())).ok).toBe(false);
    expect(cloud.hits).toHaveLength(0);
  });

  it("a refused key never echoes the key back", async () => {
    cloud = fakeLinkCloud();
    const r = await links.createLink({ bundle }, deps({ VERNOT_API_KEY: "vk_test_wrong" }));
    expect(r).toMatchObject({ ok: false, body: { status: 401, message: "VERNOT Cloud did not accept the API key" } });
    expect(JSON.stringify(r)).not.toContain("vk_test_wrong");
    expect((await links.linkStatus("https://vernot.dev/r/#nope", deps())).ok).toBe(false);
  });
});

async function connect(env: Record<string, string>) {
  const client = new Client({ name: "links-test", version: "0" });
  await client.connect(new StdioClientTransport({
    command: "npx", args: ["tsx", "src/server.ts"],
    env: { ...process.env, VERNOT_HOME: dir, VERNOT_CONFIG_DIR: noUserKey, ...env } as Record<string, string>,
  }));
  return client;
}
const call = async (c: Client, name: string, args: object) => {
  const r: any = await c.callTool({ name, arguments: args });
  return { isError: !!r.isError, body: JSON.parse(r.content[0].text) };
};

describe("vernot MCP receipt link tools", () => {
  it("are listed only when opted in, and make, list and read a link end to end", async () => {
    const off = await connect({ VERNOT_API_KEY: "", VERNOT_CLOUD: "" });
    try { expect((await off.listTools()).tools.map((t) => t.name).filter((n) => n.includes("receipt_link"))).toEqual([]); } finally { await off.close(); }
    cloud = fakeLinkCloud();
    const c = await connect({ VERNOT_API_KEY: KEY, VERNOT_API_URL: url });
    try {
      const tools = (await c.listTools()).tools;
      const names = tools.map((t) => t.name).filter((n) => n.includes("receipt_link")).sort();
      expect(names).toEqual(["vernot_receipt_link_create", "vernot_receipt_link_list", "vernot_receipt_link_status"]);
      for (const t of tools.filter((x) => x.name.includes("receipt_link"))) {
        expect((t.annotations as any).openWorldHint).toBe(true);
        expect((t.annotations as any).destructiveHint).toBe(false);
        expect(JSON.stringify(t.inputSchema)).not.toMatch(/api_?key/i);
      }
      const made = await call(c, "vernot_receipt_link_create", { bundle_path: join(dir, "pod.vernot-record.json"), note: "POD for load 4471" });
      expect(made.isError).toBe(false);
      expect(made.body).toMatchObject({ url: expect.stringMatching(/^https:\/\/vernot\.dev\/r\/#/), id: expect.any(String), expires_at: expect.any(String) });
      expect(JSON.stringify(made.body)).not.toContain(KEY);
      const st = await call(c, "vernot_receipt_link_status", { url: made.body.url });
      expect(st).toMatchObject({ isError: false, body: { note: "POD for load 4471", acknowledged: false, acks: [] } });
      const ls = await call(c, "vernot_receipt_link_list", {});
      expect(ls).toMatchObject({ isError: false, body: { links: [{ id: made.body.id, acks: 0 }] } });
      const bad = await call(c, "vernot_receipt_link_create", { bundle_path: join(dir, "other.json") });
      expect(bad.isError).toBe(true);
    } finally { await c.close(); }
  }, 60_000);
});
