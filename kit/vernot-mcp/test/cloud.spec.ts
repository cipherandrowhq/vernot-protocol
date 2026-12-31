// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import * as cloud from "../src/cloud";
import { custodyChallenge, custodyCheck, registerKey } from "../src/registerKey";
import { custody as evidence } from "../src/cli/ref";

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
      if (req.url === "/v1/account/usage") { if (req.headers["x-api-key"] !== "vk_test_good") { res.statusCode = 401; return res.end(JSON.stringify({ error: "unauthorized" })); } return res.end(JSON.stringify({ company_id: "co_1" })); }
      if (req.url === "/v1/keys") { res.statusCode = body.agent_id === "again" ? 409 : body.custody?.evidence ? 400 : 201; return res.end(JSON.stringify(res.statusCode === 400 ? { error: "custody_invalid", next: "Fix the proof" } : { key_id: "k", vernot_custody: body.custody })); }
      if (req.url === "/api/vernot/enterprise/prices") return res.end(JSON.stringify({ plans: ["free"] }));
      if (req.url === "/api/vernot/enterprise/quote") return res.end(JSON.stringify({ monthly_cents: 150000, review_reasons: [] }));
      if (req.url?.startsWith("/api/vernot/drafts")) {
        if (req.headers["x-api-key"] !== "vk_test_good") { res.statusCode = 401; return res.end(JSON.stringify({ error: "unauthorized" })); }
        if (req.method === "POST") { res.statusCode = 202; return res.end(JSON.stringify({ draft: { status: "awaiting" }, review_url: "https://dash.vernot.dev/account/#enterprise", next: "The owners got an email." })); }
        return res.end(JSON.stringify({ draft: { status: req.method === "DELETE" ? "discarded" : "awaiting" }, plan: "free" }));
      }
      if (req.url === "/api/vernot/account/exports") return res.end(JSON.stringify({ exports: { every: "week", status: "ok", destination: { label: "s3://acme-audit/vernot/" } } }));
      if (req.url === "/api/vernot/account/exports/run") { res.statusCode = 409; return res.end(JSON.stringify({ error: "no_destination", message: "An owner or admin sets the destination in the dashboard first." })); }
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

  it("uses a saved key only for VERNOT Cloud and this computer; another address needs VERNOT_API_KEY", () => {
    const cfg = mkdtempSync(join(tmpdir(), "vernot-cfg-")), proj = mkdtempSync(join(tmpdir(), "vernot-proj-"));
    writeFileSync(join(cfg, "api-key"), "vk_user\n");
    mkdirSync(join(proj, ".vernot")); writeFileSync(join(proj, ".vernot", "api-key"), "vk_project\n");
    const at = (u: string, k = "") => cloud.apiKey({ VERNOT_CONFIG_DIR: cfg, VERNOT_API_URL: u, VERNOT_API_KEY: k } as unknown as NodeJS.ProcessEnv, proj);
    for (const u of ["", "https://api.vernot.dev", "https://api.vernot.dev/", "http://127.0.0.1:9", "http://localhost:9"]) expect(at(u), u).toBe("vk_user");
    for (const u of ["https://preview.example.com", "https://api.vernot.dev.example.com", "https://api.vernot.dev@example.com", "https://api.vernot.dev:8443", "http://api.vernot.dev", "https://localhost.example.com", "not a url"]) {
      expect(at(u), u).toBeNull();
      expect(at(u, "vk_env"), u).toBe("vk_env");
    }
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
    expect(cloud.cloudEnabled(env())).toBe(false);
    expect(cloud.cloudEnabled(env({ VERNOT_CLOUD: "1" }))).toBe(true);
    expect(cloud.cloudEnabled(env({ VERNOT_API_KEY: "vk" }))).toBe(true);
    const cfg = mkdtempSync(join(tmpdir(), "vernot-cfg-"));
    writeFileSync(join(cfg, "api-key"), "vk_user\n");
    expect(cloud.cloudEnabled(env({ VERNOT_CONFIG_DIR: cfg }))).toBe(true);
    // The saved key only goes to VERNOT Cloud, so it does not list tools for another server.
    expect(cloud.cloudEnabled(env({ VERNOT_CONFIG_DIR: cfg, VERNOT_API_URL: "https://other.example" }))).toBe(false);
    expect(cloud.cloudEnabled(env({ VERNOT_CONFIG_DIR: cfg, VERNOT_API_KEY: "vk", VERNOT_CLOUD: "0" }))).toBe(false);
  });
});

describe("registering this machine's key", () => {
  const home = mkdtempSync(join(tmpdir(), "vernot-home-"));
  const d = () => ({ env: env({ VERNOT_API_KEY: "vk_test_good", VERNOT_HOME: home }), cwd: empty });
  it("sends the public key, the proof and where the key is held", async () => {
    hits.length = 0;
    const r = await registerKey({ agent_name: "robot-7", custody: { class: "resident", kind: "hsm" } }, d());
    expect(r).toMatchObject({ ok: true, status: 201, body: { registered: true, record: { vernot_custody: { class: "resident", kind: "hsm" } } } });
    expect(hits.map((h) => h.url)).toEqual(["/v1/account/usage", "/v1/keys"]);
    expect(hits[1].body).toMatchObject({ agent_id: "robot-7", algorithm: "ML-DSA-44", custody: { class: "resident", kind: "hsm" } });
  });
  it("says when the key was there already, passes on a refused proof, and needs an API key", async () => {
    expect(await registerKey({ agent_name: "again", custody: { class: "software" } }, d())).toMatchObject({ ok: true, body: { already: true, message: expect.stringContaining("custody was not changed") } });
    expect(await registerKey({ agent_name: "robot-7", custody: { class: "bound", kind: "strongbox", evidence: { format: "android-key", x5c: [] } } }, d())).toMatchObject({ ok: false, status: 400, body: { error: "custody_invalid", message: "Fix the proof" } });
    expect(await registerKey({ agent_name: "robot-7" }, { env: env({ VERNOT_HOME: home }), cwd: empty })).toMatchObject({ ok: false, status: 401 });
  });
  it("gives the same challenge the registry checks", async () => {
    const r = await custodyChallenge({ agent_name: "robot-7", class: "bound" }, d());
    const want = evidence.custodyChallenge({ class: "bound", owner: "co_1", agent_id: "robot-7", key_id: String(r.body.key_id) });
    expect(r.body.challenge_hex).toBe(Buffer.from(want).toString("hex"));
    expect((await custodyChallenge({ agent_name: "robot-7", class: "resident" }, d())).body).not.toHaveProperty("key_id");
  });
});

describe("checking where a key is held", () => {
  const V = JSON.parse(readFileSync(new URL("../../../test-vectors/vernot-custody-log.json", import.meta.url), "utf8"));
  it("needs no API key, asks only for the key, and reports what it could not find", async () => {
    const asked: string[] = [];
    const f = (async (u: string, i: RequestInit) => { asked.push(u); expect(JSON.stringify(i.headers)).not.toMatch(/key/i); return u.endsWith("trust-keys") ? Response.json({ registry: { public_key: V.log.public_key } }) : new Response("{}", { status: 404 }); }) as unknown as typeof fetch;
    const r = await custodyCheck({ key_id: "AB".repeat(32) }, { env: env(), cwd: empty, fetch: f });
    expect(r).toMatchObject({ ok: false, status: 404, body: { error: "key_unknown", key_id: "ab".repeat(32) } });
    expect(asked.map((u) => new URL(u).pathname)).toEqual(["/api/vernot/trust-keys", `/api/vernot/public-keys/${"ab".repeat(32)}`]);
    expect((await custodyCheck({ key_id: "ab".repeat(32) }, { env: env(), cwd: empty, fetch: (async () => Response.json({})) as unknown as typeof fetch })).body.error).toBe("no_trust_keys");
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

  it("register and challenge", async () => {
    hits.length = 0;
    const home = { VERNOT_API_KEY: "vk_test_good", VERNOT_HOME: mkdtempSync(join(tmpdir(), "vernot-home-")) };
    const r = await run(["register", "robot-7", "--custody", "resident", "--custody-kind", "tpm2"], home);
    expect(r.code, r.err).toBe(0);
    expect(hits[1].body.custody).toEqual({ class: "resident", kind: "tpm2" });
    const c = await run(["challenge", "robot-7"], home);
    expect(JSON.parse(c.out).challenge_hex).toMatch(/^[0-9a-f]{64}$/);
    expect((await run(["register", "robot-7", "--proof", "x.json"], home)).code).toBe(2);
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

  const OFFLINE = ["vernot_check", "vernot_encrypt", "vernot_sign", "vernot_verify"];
  it("by default: the four offline tools and three to get connected, with nothing sent; VERNOT_CLOUD=0 leaves the four", async () => {
    hits.length = 0;
    const c = await connect({}), off = await connect({ VERNOT_CLOUD: "0", VERNOT_API_KEY: "vk_test_good" });
    try {
      expect((await names(c)).sort()).toEqual([...OFFLINE, "vernot_cloud_connect", "vernot_cloud_prices", "vernot_cloud_signup", "vernot_gateway_setup"].sort());
      expect((await names(off)).sort()).toEqual(OFFLINE);
      expect(c.getInstructions()).toContain("vernot_cloud_connect"); expect(off.getInstructions()).not.toContain("Cloud");
      expect(hits).toHaveLength(0);
    } finally { await c.close(); await off.close(); }
  });

  it("with VERNOT_CLOUD=1: sign up, prepare Enterprise, read status; no tool takes a key", async () => {
    const c = await connect({ VERNOT_CLOUD: "1", VERNOT_API_KEY: "vk_test_good" });
    try {
      const tools = (await c.listTools()).tools.filter((t) => t.name.startsWith("vernot_cloud"));
      expect(tools.map((t) => t.name).sort()).toEqual(["vernot_cloud_connect", "vernot_cloud_prices", "vernot_cloud_signup", "vernot_cloud_upgrade", "vernot_cloud_upgrade_status"]);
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

  it("audit exports: read the status, ask for past days, no argument for where they go", async () => {
    const c = await connect({ VERNOT_API_KEY: "vk_test_good" });
    try {
      const send = (await c.listTools()).tools.find((t) => t.name === "vernot_audit_export_send")!;
      expect(Object.keys((send.inputSchema as any).properties).sort()).toEqual(["from", "to"]);
      hits.length = 0;
      const s: any = await c.callTool({ name: "vernot_audit_exports_status", arguments: {} });
      expect(JSON.parse(s.content[0].text)).toMatchObject({ status: 200, exports: { every: "week", status: "ok" } });
      const r: any = await c.callTool({ name: "vernot_audit_export_send", arguments: { from: "2026-11-01", to: "2026-11-30" } });
      expect([r.isError, JSON.parse(r.content[0].text).error]).toEqual([true, "no_destination"]);
      expect(hits.find((h: any) => h.method === "POST")).toMatchObject({ method: "POST", url: "/api/vernot/account/exports/run", key: "vk_test_good", body: { from: "2026-11-01", to: "2026-11-30" } });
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

it("an answer that is lost halfway is an error, never an empty success", async () => {
  const half = (async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"plans"')); }, pull(c) { c.error(new DOMException("late", "TimeoutError")); } }))) as unknown as typeof fetch;
  await expect(cloud.prices({ fetch: half })).rejects.toThrow("late");
  expect(await cloud.prices({ fetch: (async () => new Response("a page", { status: 502 })) as unknown as typeof fetch })).toEqual({ ok: false, status: 502, body: {} });
});

describe("a connection that goes silent", () => {
  it("the chat tools with their own time limit open a new one for the next call", async () => {
    await fetch("data:,x"); // Node makes its connection pool at the first call
    const real = globalThis.fetch, seen: unknown[] = [];
    globalThis.fetch = ((_u: string, i: RequestInit & { dispatcher?: unknown }) => {
      seen.push(i.dispatcher);
      return seen.length === 1 ? new Promise((_ok, no) => i.signal!.addEventListener("abort", () => no(i.signal!.reason))) : Promise.resolve(Response.json({}));
    }) as unknown as typeof fetch;
    try {
      await expect(cloud.call("/v1/account/whoami", {}, cloud.within(30))).rejects.toMatchObject({ name: "TimeoutError" });
      expect((await cloud.call("/v1/account/whoami", {}, cloud.within(1000))).ok).toBe(true);
    } finally { globalThis.fetch = real; }
    expect(seen[0]).toBeUndefined();
    expect(seen[1]).toBeDefined();
  });
});
