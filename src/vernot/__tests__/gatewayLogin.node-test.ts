// @reads none (only files it makes itself)
// The gateway's browser sign in and key registration by API, against a mocked VERNOT Cloud.
//   npx vitest run -c vitest.state-node.config.mts src/vernot/__tests__/gatewayLogin.node-test.ts
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { login, registerRemote } from "../../../kit/vernot-gateway/src/login";
import { createIdentity } from "../sdk";
import { b64url } from "../mcpEnvelope";

const API = "https://api.example.test";
const KEY = "vn_test_SECRETSECRETSECRETSECRET0001";
const COMPANY = "11111111-2222-4333-8444-555555555555";

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

function harness(handler: Handler) {
  const lines: string[] = [];
  const calls: Array<{ url: string; init: RequestInit }> = [];
  let t = 0;
  const deps = {
    apiUrl: API,
    fetch: (async (u: string | URL | Request, init: RequestInit = {}) => { const url = String(u); calls.push({ url, init }); return handler(url, init); }) as typeof fetch,
    log: (l: string) => lines.push(`out ${l}`),
    err: (l: string) => lines.push(`err ${l}`),
    sleep: async (ms: number) => { t += ms; },
    now: () => t,
  };
  return { deps, lines, calls, elapsed: () => t };
}
const tmp = () => mkdtempSync(join(tmpdir(), "vgw-login-"));
const device = { device_code: "d".repeat(43), user_code: "BCDF-GHJK", expires_in: 600, interval: 5, verification_uri: "https://dash.example.test/account/", verification_uri_complete: "https://dash.example.test/account/#cli=BCDF-GHJK" };

describe("login", () => {
  it("prints one link and the code, saves the key with mode 600 and never prints it", async () => {
    let polls = 0;
    const h = harness((url) => {
      if (url.endsWith("/api/vernot/portal/cli/device")) return json(device);
      if (url.endsWith("/api/vernot/portal/cli/token")) return ++polls < 3 ? json({ error: "authorization_pending" }, 428) : json({ api_key: KEY, team: "Industry Frequency", token_type: "vernot_api_key" });
      return json({}, 404);
    });
    const file = join(tmp(), "api-key");
    const r = await login(["--out", file], h.deps);
    expect(r).toEqual({ ok: true, file, team: "Industry Frequency" });
    expect(readFileSync(file, "utf8").trim()).toBe(KEY);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(h.lines.filter((l) => l.includes("https://dash.example.test/account/#cli=BCDF-GHJK"))).toHaveLength(1);
    expect(h.lines.some((l) => l.includes("Code: BCDF-GHJK"))).toBe(true);
    expect(h.lines.join("\n")).not.toContain(KEY);
    expect(h.lines.join("\n")).not.toContain(device.device_code);
    // The device request names the tool on the approval sheet and carries the portal header.
    const start = h.calls[0];
    expect(JSON.parse(String(start.init.body)).client).toBe("vernot-gateway");
    expect((start.init.headers as Record<string, string>)["x-vernot-portal"]).toBe("1");
    expect(polls).toBe(3);
  });

  it("gives up when the code expires before approval", async () => {
    const h = harness((url) => url.endsWith("cli/device") ? json(device) : json({ error: "authorization_pending" }, 428));
    const file = join(tmp(), "api-key");
    const r = await login(["--out", file], h.deps);
    expect(r).toMatchObject({ ok: false, error: "expired" });
    expect(h.elapsed()).toBeGreaterThanOrEqual(600_000);
    expect(() => statSync(file)).toThrow();
    expect(h.lines.some((l) => l.startsWith("err ") && l.includes("expired"))).toBe(true);
  });

  it("stops when the server says the code expired", async () => {
    const h = harness((url) => url.endsWith("cli/device") ? json(device) : json({ error: "expired_token" }, 400));
    expect(await login(["--out", join(tmp(), "k")], h.deps)).toMatchObject({ ok: false, error: "expired" });
    expect(h.calls).toHaveLength(2);
  });

  it("reports a declined sign in", async () => {
    const h = harness((url) => url.endsWith("cli/device") ? json(device) : json({ error: "access_denied" }, 400));
    const file = join(tmp(), "api-key");
    const r = await login(["--out", file], h.deps);
    expect(r).toMatchObject({ ok: false, error: "denied" });
    expect(() => statSync(file)).toThrow();
  });

  it("waits longer after slow_down", async () => {
    let n = 0;
    const h = harness((url) => url.endsWith("cli/device") ? json(device) : ++n === 1 ? json({ error: "slow_down" }, 428) : json({ api_key: KEY, team: "" }));
    await login(["--out", join(tmp(), "k")], h.deps);
    expect(h.elapsed()).toBe(5_000 + 10_000);
  });

  it("keeps an existing key instead of making another", async () => {
    const h = harness(() => json(device));
    const file = join(tmp(), "api-key");
    writeFileSync(file, KEY + "\n", { mode: 0o600 });
    expect(await login(["--out", file], h.deps)).toMatchObject({ ok: true, reused: true });
    expect(h.calls).toHaveLength(0);
    expect(h.lines.join("\n")).not.toContain(KEY);
  });

  it("says so when Cloud cannot be reached", async () => {
    const h = harness(() => { throw new TypeError("fetch failed"); });
    expect(await login(["--out", join(tmp(), "k")], h.deps)).toMatchObject({ ok: false, error: "unreachable" });
  });

  it("refuses unknown arguments", async () => {
    const h = harness(() => json(device));
    expect(await login(["--bogus"], h.deps)).toMatchObject({ ok: false, error: "usage" });
    expect(h.calls).toHaveLength(0);
  });
});

describe("registerRemote", () => {
  async function files() {
    const dir = tmp();
    const id = await createIdentity();
    const keyFile = join(dir, "a.key"), apiKeyFile = join(dir, "api-key");
    writeFileSync(keyFile, JSON.stringify({ alg: id.alg, key_id: id.keyId, public_key: b64url(id.publicKey), secret_key: b64url(id.secretKey) }), { mode: 0o600 });
    writeFileSync(apiKeyFile, KEY + "\n", { mode: 0o600 });
    return { keyFile, apiKeyFile, id };
  }
  const usage = () => json({ company_id: COMPANY, month: "2026-12", stamps: 0 });

  it("registers with proof of possession and sends no secret key", async () => {
    const { keyFile, apiKeyFile, id } = await files();
    const h = harness((url, init) => {
      if (url === `${API}/v1/account/usage`) return usage();
      if (url === `${API}/v1/keys` && init.method === "POST") return json({ key_id: id.keyId, agent_id: "gateway:acme-7f3a-a", owner: COMPANY }, 201);
      return json({}, 404);
    });
    const r = await registerRemote(keyFile, "gateway:acme-7f3a-a", apiKeyFile, h.deps);
    expect(r).toEqual({ ok: true, status: "registered", keyId: id.keyId, agentId: "gateway:acme-7f3a-a" });
    const post = h.calls.find((c) => c.url === `${API}/v1/keys`)!;
    const body = JSON.parse(String(post.init.body));
    expect(body).toMatchObject({ agent_id: "gateway:acme-7f3a-a", algorithm: "ML-DSA-44" });
    expect(typeof body.pop.signature_b64).toBe("string");
    expect(String(post.init.body)).not.toContain(b64url(id.secretKey));
    expect((post.init.headers as Record<string, string>)["X-API-Key"]).toBe(KEY);
    expect(h.lines.join("\n")).not.toContain(KEY);
  });

  it("says the name is taken when another account holds it", async () => {
    const { keyFile, apiKeyFile } = await files();
    const h = harness((url) => url.endsWith("/v1/account/usage") ? usage() : json({ error: "agent belongs to another owner" }, 403));
    const r = await registerRemote(keyFile, "gateway:edge-a", apiKeyFile, h.deps);
    expect(r).toMatchObject({ ok: false, error: "name_taken", message: "Another account already holds gateway:edge-a; pick another name" });
    expect(h.lines).toContain("err vernot-gateway: Another account already holds gateway:edge-a; pick another name");
  });

  it("accepts a key already registered under the same name on this account", async () => {
    const { keyFile, apiKeyFile, id } = await files();
    const h = harness((url) => {
      if (url.endsWith("/v1/account/usage")) return usage();
      if (url.endsWith("/v1/keys")) return json({ error: "key already registered" }, 409);
      if (url.endsWith(`/v1/keys/${id.keyId}`)) return json({ key_id: id.keyId, agent_id: "gateway:acme-7f3a-a", owner: COMPANY });
      return json({}, 404);
    });
    expect(await registerRemote(keyFile, "gateway:acme-7f3a-a", apiKeyFile, h.deps)).toMatchObject({ ok: true, status: "already_registered" });
  });

  it("refuses a key already registered under another name", async () => {
    const { keyFile, apiKeyFile, id } = await files();
    const h = harness((url) => {
      if (url.endsWith("/v1/account/usage")) return usage();
      if (url.endsWith("/v1/keys")) return json({ error: "key already registered" }, 409);
      if (url.endsWith(`/v1/keys/${id.keyId}`)) return json({ key_id: id.keyId, agent_id: "gateway:old", owner: COMPANY });
      return json({}, 404);
    });
    expect(await registerRemote(keyFile, "gateway:new", apiKeyFile, h.deps)).toMatchObject({ ok: false, error: "registered_other_name" });
  });

  it("explains a key without the keys scope and a refused key", async () => {
    const { keyFile, apiKeyFile } = await files();
    const scope = harness((url) => url.endsWith("/v1/account/usage") ? usage() : json({ error: "scope_required", scope: "vernot:keys", message: "This API key cannot do this." }, 403));
    expect(await registerRemote(keyFile, "gateway:x", apiKeyFile, scope.deps)).toMatchObject({ ok: false, error: "scope" });
    const refused = harness(() => json({ error: "Unauthorized" }, 401));
    expect(await registerRemote(keyFile, "gateway:x", apiKeyFile, refused.deps)).toMatchObject({ ok: false, error: "api_key" });
  });

  it("checks its inputs before calling Cloud", async () => {
    const { keyFile, apiKeyFile } = await files();
    const h = harness(() => json({}, 500));
    expect(await registerRemote(keyFile, "gateway/bad", apiKeyFile, h.deps)).toMatchObject({ ok: false, error: "usage" });
    const empty = join(tmp(), "empty");
    writeFileSync(empty, "");
    expect(await registerRemote(keyFile, "gateway:x", empty, h.deps)).toMatchObject({ ok: false, error: "usage" });
    expect(await registerRemote(join(tmp(), "missing.key"), "gateway:x", apiKeyFile, h.deps)).toMatchObject({ ok: false, error: "usage" });
    expect(h.calls).toHaveLength(0);
  });
});
