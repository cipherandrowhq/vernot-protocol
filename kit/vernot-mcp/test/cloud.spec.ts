// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import * as cloud from "../src/cloud";

// A stand-in for api.vernot.dev that records every request.
interface Hit { method: string; url: string; key: string | null; body: any }
const hits: Hit[] = [];
let srv: Server, url = "";
beforeAll(async () => {
  srv = createServer((req, res) => {
    let b = ""; req.on("data", (d) => { b += d; });
    req.on("end", () => {
      const body = b ? JSON.parse(b) : null;
      hits.push({ method: req.method!, url: req.url!, key: (req.headers["x-api-key"] as string) ?? null, body });
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/vernot/sandbox/request") { res.statusCode = 202; return res.end(JSON.stringify({ requested: true, signup: "open", message: "We emailed the person a link." })); }
      if (req.url === "/api/vernot/enterprise/prices") return res.end(JSON.stringify({ plans: ["free"] }));
      if (req.url === "/api/vernot/enterprise/quote") return res.end(JSON.stringify({ monthly_cents: 150000, review_reasons: [] }));
      if (req.url?.startsWith("/api/vernot/drafts")) {
        if (req.headers["x-api-key"] !== "vk_test_good") { res.statusCode = 401; return res.end(JSON.stringify({ error: "unauthorized" })); }
        if (req.method === "POST") { res.statusCode = 202; return res.end(JSON.stringify({ draft: { status: "awaiting" }, review_url: "https://dash.vernot.dev/account/#enterprise", next: "The owners got an email." })); }
        return res.end(JSON.stringify({ draft: { status: req.method === "DELETE" ? "discarded" : "awaiting" }, plan: "free" }));
      }
      res.statusCode = 404; res.end("{}");
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(srv.address() as any).port}`;
});
afterAll(() => srv.close());

// VERNOT_CONFIG_DIR points at an empty folder so a key saved on this machine (create-vernot-app --cloud) never leaks in.
const env = (extra: Record<string, string> = {}) => ({ VERNOT_API_URL: url, VERNOT_CONFIG_DIR: empty, ...extra }) as NodeJS.ProcessEnv;
const empty = mkdtempSync(join(tmpdir(), "vernot-cloud-"));

describe("API key lookup", () => {
  it("VERNOT_API_KEY, then the per user key from create-vernot-app --cloud, then .vernot/api-key in the folder", () => {
    const cfg = mkdtempSync(join(tmpdir(), "vernot-cfg-")), proj = mkdtempSync(join(tmpdir(), "vernot-proj-"));
    const e = { VERNOT_CONFIG_DIR: cfg } as NodeJS.ProcessEnv;
    expect(cloud.apiKey(e, proj)).toBeNull();
    mkdirSync(join(proj, ".vernot"));
    writeFileSync(join(proj, ".vernot", "api-key"), "vk_project\n");
    expect(cloud.apiKey(e, proj)).toBe("vk_project");
    // Red team: a cloned repo can carry its own .vernot/api-key. The person's own key wins, so a
    // planted key cannot quietly send their stamps and links to someone else's account.
    writeFileSync(join(cfg, "api-key"), "vk_user\n");
    expect(cloud.apiKey(e, proj)).toBe("vk_user");
    expect(cloud.apiKey({ ...e, VERNOT_API_KEY: " vk_env " }, proj)).toBe("vk_env");
  });

  it("finds the per user folder the same way create-vernot-app saves it", () => {
    expect(cloud.userConfigDir({ VERNOT_CONFIG_DIR: "/x" }, "linux")).toBe("/x");
    expect(cloud.userConfigDir({ XDG_CONFIG_HOME: "/xdg" }, "linux")).toBe(join("/xdg", "vernot"));
    expect(cloud.userConfigDir({ APPDATA: "C:\\Users\\pat\\AppData\\Roaming" }, "win32")).toBe(join("C:\\Users\\pat\\AppData\\Roaming", "vernot"));
    expect(cloud.userConfigDir({}, "darwin")).toMatch(/\.config[\\/]vernot$/);
  });
});

describe("cloud client", () => {
  it("refuses a plain http API URL that is not localhost", () => {
    expect(() => cloud.apiUrl({ VERNOT_API_URL: "http://evil.example" } as NodeJS.ProcessEnv)).toThrow(/https/);
    expect(cloud.apiUrl({} as NodeJS.ProcessEnv)).toBe("https://api.vernot.dev");
  });

  it("signs a person up with no key and sends no key", async () => {
    hits.length = 0;
    const r = await cloud.signup({ email: "pat@example.com", agent_name: "Ops bot" }, { env: env({ VERNOT_API_KEY: "vk_test_good" }) });
    expect(r.status).toBe(202);
    expect(hits[0]).toMatchObject({ method: "POST", url: "/api/vernot/sandbox/request", key: null, body: { email: "pat@example.com", agent_name: "Ops bot" } });
  });

  it("upgrade needs a key and never calls the API without one", async () => {
    hits.length = 0;
    const r = await cloud.upgrade({ product: "payg" }, { env: env(), cwd: empty });
    expect(r).toMatchObject({ ok: false, status: 401, body: { error: "no_api_key" } });
    expect(hits).toHaveLength(0);
  });

  it("reads the key from .vernot/api-key, the file create-vernot-app writes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vernot-cloud-"));
    mkdirSync(join(dir, ".vernot"));
    writeFileSync(join(dir, ".vernot", "api-key"), "vk_test_good\n");
    hits.length = 0;
    const r = await cloud.upgrade({ product: "enterprise", input: { expected_stamps: 2_000_000 }, billing: "card" }, { env: env(), cwd: dir });
    expect(r.ok).toBe(true);
    expect(hits[0]).toMatchObject({ method: "POST", url: "/api/vernot/drafts", key: "vk_test_good", body: { product: "enterprise", input: { expected_stamps: 2_000_000 } } });
  });

  it("rejects an unknown product before calling", async () => {
    hits.length = 0;
    const r = await cloud.upgrade({ product: "gold" as any }, { env: env({ VERNOT_API_KEY: "vk_test_good" }) });
    expect(r.body.error).toBe("invalid_product");
    expect(hits).toHaveLength(0);
  });

  it("status and withdraw use GET and DELETE on the current draft", async () => {
    hits.length = 0;
    const d = { env: env({ VERNOT_API_KEY: "vk_test_good" }) };
    expect((await cloud.upgradeStatus(d)).body.draft).toEqual({ status: "awaiting" });
    expect((await cloud.withdraw(d)).body.draft).toEqual({ status: "discarded" });
    expect(hits.map((h) => `${h.method} ${h.url}`)).toEqual(["GET /api/vernot/drafts/current", "DELETE /api/vernot/drafts/current"]);
  });

  it("is off unless opted in", () => {
    expect(cloud.cloudEnabled({} as NodeJS.ProcessEnv)).toBe(false);
    expect(cloud.cloudEnabled({ VERNOT_CLOUD: "1" } as NodeJS.ProcessEnv)).toBe(true);
    expect(cloud.cloudEnabled({ VERNOT_API_KEY: "vk" } as NodeJS.ProcessEnv)).toBe(true);
  });
});

describe("cloud command", () => {
  // Async: the stand-in API runs in this process, so a sync spawn would deadlock.
  const run = (args: string[], extra: Record<string, string> = {}) => new Promise<{ code: number | null; out: string; err: string }>((done) => {
    const c = spawn("npx", ["tsx", "src/server.ts", "cloud", ...args], { env: { ...process.env, VERNOT_API_KEY: "", VERNOT_CLOUD: "", ...env(extra) } as NodeJS.ProcessEnv, cwd: process.cwd() });
    let out = "", err = "";
    c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { err += d; });
    c.on("close", (code) => done({ code, out, err }));
  });

  it("signup prints the API's message and exits 0", async () => {
    hits.length = 0;
    const r = await run(["signup", "pat@example.com", "--company", "Acme"]);
    expect(r.code).toBe(0);
    expect(r.err).toContain("We emailed the person a link.");
    expect(hits[0].body).toMatchObject({ email: "pat@example.com", company: "Acme" });
  });

  it("upgrade enterprise sends the form fields and prints where the person pays", async () => {
    hits.length = 0;
    const r = await run(["upgrade", "enterprise", "--stamps", "3000000", "--agents", "80", "--support", "pro", "--billing", "invoice"], { VERNOT_API_KEY: "vk_test_good" });
    expect(r.code).toBe(0);
    expect(r.err).toContain("The person confirms and pays here: https://dash.vernot.dev/account/#enterprise");
    expect(hits[0].body).toMatchObject({ product: "enterprise", billing: "invoice", input: { expected_stamps: 3_000_000, protected_agents: 80, support: "pro" } });
  });

  it("upgrade without a key exits 1 and says how to get one", async () => {
    const r = await run(["upgrade", "payg"]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/Never paste a key into a chat/);
  });

  it("prices with --stamps asks for a quote", async () => {
    hits.length = 0;
    expect((await run(["prices", "--stamps", "5000000"])).code).toBe(0);
    expect(hits[0]).toMatchObject({ url: "/api/vernot/enterprise/quote", body: { input: { expected_stamps: 5_000_000 }, billing: "card" } });
  });
});

describe("cloud MCP tools", () => {
  async function connect(extra: Record<string, string>) {
    const client = new Client({ name: "cloud-test", version: "0" });
    await client.connect(new StdioClientTransport({
      command: "npx", args: ["tsx", "src/server.ts"],
      env: { ...process.env, VERNOT_HOME: mkdtempSync(join(tmpdir(), "vernot-")), VERNOT_API_KEY: "", VERNOT_CLOUD: "", ...env(extra) } as Record<string, string>,
    }));
    return client;
  }
  const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name);

  it("are not listed by default", async () => {
    const c = await connect({});
    try { expect((await names(c)).filter((n) => n.startsWith("vernot_cloud"))).toEqual([]); } finally { await c.close(); }
  });

  it("with VERNOT_CLOUD=1: sign up, prepare Enterprise, read status; no tool takes a key", async () => {
    const c = await connect({ VERNOT_CLOUD: "1", VERNOT_API_KEY: "vk_test_good" });
    try {
      const tools = (await c.listTools()).tools.filter((t) => t.name.startsWith("vernot_cloud"));
      expect(tools.map((t) => t.name).sort()).toEqual(["vernot_cloud_prices", "vernot_cloud_signup", "vernot_cloud_upgrade", "vernot_cloud_upgrade_status"]);
      for (const t of tools) {
        expect(JSON.stringify(t.inputSchema)).not.toMatch(/api_?key/i);
        expect((t.annotations as any).openWorldHint).toBe(true);
        expect((t.annotations as any).destructiveHint).toBe(false);
      }
      hits.length = 0;
      const s: any = await c.callTool({ name: "vernot_cloud_signup", arguments: { email: "pat@example.com" } });
      expect(s.isError).toBe(false);
      expect(JSON.parse(s.content[0].text)).toMatchObject({ status: 202, signup: "open" });
      const u: any = await c.callTool({ name: "vernot_cloud_upgrade", arguments: { product: "enterprise", enterprise: { expected_stamps: 2000000, support: "std" } } });
      const ub = JSON.parse(u.content[0].text);
      expect(ub.review_url).toBe("https://dash.vernot.dev/account/#enterprise");
      expect(JSON.stringify(ub)).not.toContain("vk_test_good");
      expect(hits[1]).toMatchObject({ url: "/api/vernot/drafts", key: "vk_test_good", body: { product: "enterprise", input: { expected_stamps: 2000000 } } });
      const st: any = await c.callTool({ name: "vernot_cloud_upgrade_status", arguments: {} });
      expect(JSON.parse(st.content[0].text).draft).toEqual({ status: "awaiting" });
    } finally { await c.close(); }
  });

  it("report an API refusal as a tool error", async () => {
    const c = await connect({ VERNOT_CLOUD: "1", VERNOT_API_KEY: "vk_wrong" });
    try {
      const r: any = await c.callTool({ name: "vernot_cloud_upgrade_status", arguments: {} });
      expect(r.isError).toBe(true);
      expect(JSON.parse(r.content[0].text)).toMatchObject({ status: 401, error: "unauthorized" });
    } finally { await c.close(); }
  });
});
