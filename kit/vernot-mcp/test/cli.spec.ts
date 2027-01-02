// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createIdentity, publicRecord } from "../../../src/vernot/sdk";
import { loadOrCreateIdentity } from "../../../src/vernot/identityFile";
import { withVernot } from "../../../src/vernot/wrap/mcp";
import { verifyTrail, parseTrail } from "../../../src/vernot/trail";
import { b64url } from "../../../src/vernot/mcpEnvelope";
import { MockKms } from "../../../src/vernot/kms/mockKms";
import { signingIdentity } from "../src/cli/keys";
import { checkTrace, makeTrace, type Trace } from "../src/cli/store";
import { startViewer, tamper, recordView } from "../src/cli/viewer";
import { demo } from "../src/cli/demo";
import { cli } from "../src/cli/main";

const fresh = () => mkdtempSync(join(tmpdir(), "vernot-cli-"));
const SERVER = ["tsx", "test/fixtures/order-server.ts"];

function proxied(home: string, extra: string[] = []) {
  return new StdioClientTransport({
    command: "npx", args: ["tsx", "src/server.ts", "run", "--quiet", ...extra, "--", "npx", ...SERVER],
    env: { ...process.env, VERNOT_HOME: home } as Record<string, string>,
  });
}

function trailOf(home: string) {
  const dir = join(home, "trails");
  const f = readdirSync(dir).find((x) => x.endsWith(".jsonl"))!;
  return { file: join(dir, f), meta: JSON.parse(readFileSync(join(dir, f.replace(/\.jsonl$/, ".meta.json")), "utf8")) };
}

describe("run (observe, the default)", () => {
  it("passes every call through untouched and keeps a signed trail that verifies", async () => {
    const home = fresh();
    const c = new Client({ name: "t", version: "0" });
    await c.connect(proxied(home));
    expect((await c.listTools()).tools.map((t) => t.name).sort()).toEqual(["fail", "place_order"]);
    const r: any = await c.callTool({ name: "place_order", arguments: { sku: "part 1182", qty: 40 } });
    expect(r.content[0].text).toBe("ordered 40 x part 1182");
    expect(r._meta).toBeUndefined();
    const f: any = await c.callTool({ name: "fail", arguments: {} });
    expect(f.isError).toBe(true);
    await c.close();
    await new Promise((res) => setTimeout(res, 500));

    const { file, meta } = trailOf(home);
    expect(meta.mode).toBe("observe");
    expect(JSON.stringify(meta)).not.toContain("order-server");
    const recs = parseTrail(readFileSync(file, "utf8"));
    expect(recs.map((x) => x.kind)).toEqual(["tool_call", "tool_result", "tool_call", "tool_result"]);
    expect(recs[0].values).toEqual({ arguments: { sku: "part 1182", qty: 40 } });
    const me = await loadOrCreateIdentity(join(home, "identity.json"));
    const rep = await verifyTrail(recs, [publicRecord(me)]);
    expect(rep.problems).toEqual([]);
    expect(rep.signer).toBe(me.keyId);
    // The call is marked as what --enforce would have done.
    expect(JSON.stringify(recs[0].envelope)).not.toContain("part 1182");
    const trace = makeTrace(file, false);
    expect(JSON.stringify(trace)).not.toContain("part 1182");
    expect((await checkTrace(trace, me.keyId)).ok).toBe(true);
    expect((await checkTrace(makeTrace(file, true), me.keyId)).ok).toBe(true);
  }, 60_000);
});

it.each([["setup", "--help"], ["setup", "--add", "-h"], ["add", "--help"], ["check", "--help"]])("%s %s shows the help and does nothing", async (...args) => {
  const said: string[] = [], log = console.log; console.log = (l: string) => { said.push(l); };
  try { expect(await cli(args.filter(Boolean))).toBe(0); } finally { console.log = log; }
  expect(said).toHaveLength(1); expect(said[0]).toContain("setup --add");
});

describe("run --enforce", () => {
  it("refuses an unsigned call, runs a signed one and signs its result", async () => {
    const home = fresh();
    const proxyId = await loadOrCreateIdentity(join(home, "identity.json"));
    const agent = await createIdentity();
    const peersFile = join(home, "peers.json");
    writeFileSync(peersFile, JSON.stringify([{ key_id: agent.keyId, public_key: b64url(agent.publicKey) }]));

    const plain = new Client({ name: "t", version: "0" });
    await plain.connect(proxied(home, ["--enforce", "--peers", peersFile]));
    await expect(plain.callTool({ name: "place_order", arguments: { sku: "1", qty: 1 } })).rejects.toThrow(/vernot: signature_required/);
    await plain.close();

    const signed = new Client({ name: "t", version: "0" });
    await signed.connect(withVernot(proxied(home, ["--enforce", "--peers", peersFile]), {
      identity: agent, peers: [publicRecord(proxyId), publicRecord(agent)], to: proxyId.keyId,
    }) as any);
    expect((await signed.listTools()).tools.map((t) => t.name).sort()).toEqual(["fail", "place_order"]);
    const r: any = await signed.callTool({ name: "place_order", arguments: { sku: "1182", qty: 40 } });
    expect(r.content[0].text).toBe("ordered 40 x 1182");
    await signed.close();
  }, 60_000);

  it("refuses a duplicate-key line instead of forwarding it", async () => {
    const home = fresh();
    const out = execFileSync("npx", ["tsx", "src/server.ts", "run", "--enforce", "--", "npx", ...SERVER], {
      env: { ...process.env, VERNOT_HOME: home },
      input: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"fail","arguments":{}},"params":{"name":"place_order","arguments":{"sku":"x","qty":9}}}\n',
      encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
    });
    // Refused here, never forwarded: the server would have run place_order.
    expect(JSON.parse(out).error.data.vernot).toBe("invalid_json");
  }, 60_000);
});

describe("keys", () => {
  it("makes a local key once and reuses it", async () => {
    const home = fresh();
    const a = await signingIdentity({ env: { VERNOT_HOME: home } });
    const b = await signingIdentity({ env: { VERNOT_HOME: home } });
    expect(a.id.keyId).toBe(b.id.keyId);
    expect(a.id.alg).toBe("ML-DSA-44");
  });

  it("--kms signs with a key held in KMS, and a half-set config fails", async () => {
    const creds = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "s3cr3t" };
    const kms = new MockKms({ region: "us-east-1", credentials: creds });
    const pk = kms.createKey("alias/agent");
    const e = { AWS_REGION: "us-east-1", AWS_ACCESS_KEY_ID: creds.accessKeyId, AWS_SECRET_ACCESS_KEY: creds.secretAccessKey, VERNOT_KMS_ENDPOINT: "https://kms.test/" };
    const { id, source } = await signingIdentity({ kms: "aws:alias/agent", env: e, fetch: kms.fetch as typeof fetch });
    expect(id.publicKey).toEqual(pk);
    expect(id.secretKey.length).toBe(0);
    expect(source).toBe("AWS KMS alias/agent");
    await expect(signingIdentity({ kms: "aws:alias/agent", env: { AWS_REGION: "us-east-1" } })).rejects.toThrow(/AWS_ACCESS_KEY_ID/);
    await expect(signingIdentity({ kms: "vault:x", env: e })).rejects.toThrow(/aws:/);
  });
});

describe("trace verify", () => {
  it("catches a swapped signer and an edited value", async () => {
    const home = fresh();
    await demo({ fast: true, key: { env: { VERNOT_HOME: home } }, trailDir: join(home, "trails"), out: { write: () => true } as any });
    const { file } = trailOf(home);
    const full = makeTrace(file, true);
    expect((await checkTrace(full)).ok).toBe(true);
    const other = await createIdentity();
    expect((await checkTrace(full, other.keyId)).problems[0]).toMatch(/not the key you expected/);
    const swapped: Trace = { ...full, signer: { ...full.signer, key_id: other.keyId, public_key: b64url(other.publicKey) } };
    expect((await checkTrace(swapped)).ok).toBe(false);
    const edited = JSON.parse(JSON.stringify(full)) as Trace;
    (edited.records[0].values as any).arguments.qty = 4;
    expect((await checkTrace(edited)).ok).toBe(false);
  });
});

describe("demo JSON output", () => {
  it("prints one JSON result without narration", async () => {
    const home = fresh();
    vi.stubEnv("VERNOT_HOME", home);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      expect(await cli(["demo", "--json", "--no-save"])).toBe(0);
      expect(log).toHaveBeenCalledTimes(1);
      const result = JSON.parse(String(log.mock.calls[0][0]));
      expect(result.steps).toHaveLength(6);
      expect(result.trailOk && result.tamperCaught).toBe(true);
      expect(write).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      write.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});

describe("demo", () => {
  it("catches every attack and the edited trail", async () => {
    const home = fresh();
    const lines: string[] = [];
    const r = await demo({ fast: true, save: false, key: { env: { VERNOT_HOME: home } }, out: { write: (s: string) => lines.push(s) } as any });
    expect(r.steps.map((s) => s.outcome)).toEqual(["verified", "binding_mismatch", "bad_signature", "replay", "sender_mismatch", "signature_required"]);
    expect(r.trailOk && r.tamperCaught).toBe(true);
    expect(lines.join("")).not.toContain("\x1b[");
  });
});

describe("trail viewer", () => {
  it("flags a trail whose signer is not this machine's key or a pinned peer", async () => {
    const home = fresh();
    const dir = join(home, "trails");
    await demo({ fast: true, key: { env: { VERNOT_HOME: home } }, trailDir: dir, out: { write: () => true } as any });
    const list0 = (await import("../src/cli/store")).listTrails(dir);
    const signer = list0[0].key_id;
    for (const [trusted, want] of [[[signer], true], [["0".repeat(64)], false]] as const) {
      const { server, url } = await startViewer({ dir, port: 0, trustedKeyIds: [...trusted] });
      try {
        const t = await (await fetch(url + "api/trail/" + list0[0].file)).json();
        expect(t.report.ok).toBe(true);
        expect(t.signer_pinned).toBe(want);
      } finally { server.close(); }
    }
    const html = await (await import("../src/cli/viewer-page")).VIEWER_HTML;
    expect(html).toContain("Signer not pinned");
  });

  it("serves local requests only, shows records and catches a tampered copy", async () => {
    const home = fresh();
    const dir = join(home, "trails");
    await demo({ fast: true, key: { env: { VERNOT_HOME: home } }, trailDir: dir, out: { write: () => true } as any });
    const { server, url } = await startViewer({ dir, port: 0 });
    try {
      const list = await (await fetch(url + "api/trails")).json();
      expect(list).toHaveLength(1);
      const t = await (await fetch(url + "api/trail/" + list[0].file)).json();
      expect(t.report.ok).toBe(true);
      expect(t.records[0].view.name).toBe("place_order");
      expect(t.records[2].view.action).toBe("refused");
      const tm = await (await fetch(url + `api/tamper/${list[0].file}?seq=0`)).json();
      expect(tm.report.ok).toBe(false);
      const ex = await fetch(url + "api/export/" + list[0].file);
      expect(ex.headers.get("content-disposition")).toMatch(/\.trace\.json/);
      expect((await ex.json()).redacted).toBe(true);
      expect((await fetch(url + "api/trail/..%2Fidentity.json")).status).toBe(404);
      const html = await (await fetch(url)).text();
      expect(html).toContain("VERNOT");
      // A page on another origin that rebinds its name to 127.0.0.1 still sends its own Host.
      const port = new URL(url).port;
      const rebound = await new Promise<number>((res) => {
        import("node:http").then(({ request }) => {
          const q = request({ host: "127.0.0.1", port, path: "/api/trails", headers: { host: `evil.example:${port}` } }, (r) => res(r.statusCode!));
          q.end();
        });
      });
      expect(rebound).toBe(421);
    } finally { server.close(); }
    const one = (await import("../src/cli/store")).readRecords(join(dir, readdirSync(dir).find((f) => f.endsWith(".jsonl"))!));
    expect(tamper(one, 0).what).toMatch(/edited/);
  });
});

describe("serverName", () => {
  it("names the package, never other arguments", async () => {
    const { serverName } = await import("../src/cli/run");
    expect(serverName("npx", ["-y", "@modelcontextprotocol/server-postgres", "postgresql://u:p@h/db"])).toBe("server-postgres");
    expect(serverName("npx", ["@scope/pkg@1.2.3"])).toBe("pkg");
    expect(serverName("uvx", ["mcp-server-git", "--repository", "/x"])).toBe("mcp-server-git");
    expect(serverName("/usr/local/bin/my-server", ["--token", "abc"])).toBe("my-server");
    expect(serverName("docker", ["run", "-e", "TOKEN=abc", "mcp/fetch"])).toBe("docker");
  });
});

describe("run --enforce, review fixes", () => {
  it("refuses a captured signed call replayed after the proxy restarts", async () => {
    const home = fresh();
    const proxyId = await loadOrCreateIdentity(join(home, "identity.json"));
    const agent = await createIdentity();
    const peersFile = join(home, "peers.json");
    writeFileSync(peersFile, JSON.stringify([{ key_id: agent.keyId, public_key: b64url(agent.publicKey) }]));
    // Capture what a signing client puts on the wire.
    let wire: unknown;
    const inner = { start: async () => {}, close: async () => {}, send: async (m: unknown) => { wire = m; } };
    const w = withVernot(inner as any, { identity: agent, peers: [publicRecord(proxyId), publicRecord(agent)], to: proxyId.keyId });
    await w.send({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "place_order", arguments: { sku: "1182", qty: 40 } } } as any);
    const runOnce = () => execFileSync("npx", ["tsx", "src/server.ts", "run", "--quiet", "--enforce", "--peers", peersFile, "--", "npx", ...SERVER], {
      env: { ...process.env, VERNOT_HOME: home }, input: JSON.stringify(wire) + "\n", encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
    });
    expect(runOnce()).toMatch(/ordered 40 x 1182/);
    // A new proxy process: the call id is still on disk.
    expect(JSON.parse(runOnce()).error.data.vernot).toBe("replay");
  }, 60_000);

  it("refuses a trail record replayed as a call, even when the proxy's own key is listed as a peer", async () => {
    const home = fresh();
    const proxyId = await loadOrCreateIdentity(join(home, "identity.json"));
    const peersFile = join(home, "peers.json");
    writeFileSync(peersFile, JSON.stringify([{ key_id: proxyId.keyId, public_key: b64url(proxyId.publicKey) }]));
    // A record the proxy signed into its own trail, as a shared trace would carry it.
    const { Trail } = await import("../../../src/vernot/trail");
    const t = new Trail({ identity: proxyId, peers: [publicRecord(proxyId)] });
    await t.call("k", "place_order", { sku: "1182", qty: 40 });
    await t.flush();
    const line = JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "place_order", arguments: { sku: "1182", qty: 40 }, _meta: { "vernot/envelope": t.records[0].envelope } } });
    const out = execFileSync("npx", ["tsx", "src/server.ts", "run", "--quiet", "--enforce", "--peers", peersFile, "--", "npx", ...SERVER], {
      env: { ...process.env, VERNOT_HOME: home }, input: line + "\n", encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
    });
    expect(JSON.parse(out).error.data.vernot).toBe("key_unknown");
  }, 60_000);

  it("refuses a trail record a trusted peer addressed to the proxy", async () => {
    const home = fresh();
    const proxyId = await loadOrCreateIdentity(join(home, "identity.json"));
    const agent = await createIdentity();
    const peersFile = join(home, "peers.json");
    writeFileSync(peersFile, JSON.stringify([{ key_id: agent.keyId, public_key: b64url(agent.publicKey) }]));
    const { Trail } = await import("../../../src/vernot/trail");
    const t = new Trail({ identity: agent, peers: [publicRecord(agent)] }, { to: proxyId.keyId });
    await t.call("k", "place_order", { sku: "1182", qty: 40 });
    await t.flush();
    const line = JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "place_order", arguments: { sku: "1182", qty: 40 }, _meta: { "vernot/envelope": t.records[0].envelope } } });
    const out = execFileSync("npx", ["tsx", "src/server.ts", "run", "--quiet", "--enforce", "--peers", peersFile, "--", "npx", ...SERVER], {
      env: { ...process.env, VERNOT_HOME: home }, input: line + "\n", encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
    });
    expect(JSON.parse(out).error.data.vernot).toBe("trail_record_not_a_call");
  }, 60_000);

  it("answers a request it refuses to parse, so the client does not hang", async () => {
    const home = fresh();
    const out = execFileSync("npx", ["tsx", "src/server.ts", "run", "--quiet", "--enforce", "--", "npx", ...SERVER], {
      env: { ...process.env, VERNOT_HOME: home },
      input: '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"a","name":"b"}}\n',
      encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
    });
    expect(JSON.parse(out)).toMatchObject({ id: 7, error: { code: -32050, data: { vernot: "invalid_json" } } });
  }, 60_000);

  it("survives the server exiting while the client still writes", async () => {
    const home = fresh();
    const r = spawnSync("npx", ["tsx", "src/server.ts", "run", "--quiet", "--", "node", "-e", "process.exit(3)"], {
      env: { ...process.env, VERNOT_HOME: home }, input: "x\n".repeat(20000), encoding: "utf8",
    });
    expect(r.status).toBe(3);
    expect(r.stderr).not.toMatch(/EPIPE|Unhandled/);
  }, 60_000);
});

describe("run: vernot.* _meta members", () => {
  const ECHO = ["node", "test/fixtures/echo-server.mjs"];
  const capOf = (s: string) => ({ vernot: 1, format: "NQ2", key_id: "k", wire: `cap-for-${s}` });

  /** A signed tools/call line from a trusted agent, and the proxy home it is addressed to. */
  async function setup() {
    const home = fresh();
    const proxyId = await loadOrCreateIdentity(join(home, "identity.json"));
    const agent = await createIdentity();
    const peersFile = join(home, "peers.json");
    writeFileSync(peersFile, JSON.stringify([{ key_id: agent.keyId, public_key: b64url(agent.publicKey) }]));
    const sent: any[] = [];
    const inner = { start: async () => {}, close: async () => {}, send: async (m: unknown) => { sent.push(JSON.parse(JSON.stringify(m))); } };
    const w = withVernot(inner as any, { identity: agent, peers: [publicRecord(proxyId), publicRecord(agent)], to: proxyId.keyId });
    const sign = async (id: number, meta: Record<string, unknown>) => {
      await w.send({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "pay", arguments: { amount: 100 }, _meta: meta } } as any);
      return sent[sent.length - 1];
    };
    return { home, peersFile, sign };
  }

  /** Runs the proxy over the echo server and returns the params the server saw, by JSON-RPC id. */
  function seen(home: string, args: string[], lines: unknown[]) {
    const out = execFileSync("npx", ["tsx", "src/server.ts", "run", "--quiet", ...args, "--", ...ECHO], {
      env: { ...process.env, VERNOT_HOME: home }, input: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
    });
    const byId: Record<string, any> = {};
    for (const l of out.trim().split("\n")) { const m = JSON.parse(l); byId[m.id] = m.result ? JSON.parse(m.result.content[0].text) : m; }
    return byId;
  }

  for (const mode of [[], ["--enforce"]]) {
    it(`${mode[0] ?? "observe"}: a verified call reaches the server with its signed members, an unverified one without any`, async () => {
      const s = await setup();
      const good = await s.sign(1, { "vernot.cap": capOf("s1"), "vernot.session": "s1", progressToken: 7 });
      const changed = await s.sign(2, { "vernot.cap": capOf("s1") });
      changed.params._meta["vernot.cap"] = capOf("s2");
      const unsigned = { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "pay", arguments: { amount: 1 }, _meta: { "vernot.cap": capOf("s3"), progressToken: 1 } } };
      const r = seen(s.home, [...mode, "--peers", s.peersFile], [good, changed, unsigned]);
      expect(r[1]._meta["vernot.cap"]).toEqual(capOf("s1"));
      expect(r[1]._meta["vernot.session"]).toBe("s1");
      expect(r[1]._meta.progressToken).toBe(7);
      if (mode.length) {
        expect(r[2].error.data.vernot).toBe("binding_mismatch");
        expect(r[3].error.data.vernot).toBe("signature_required");
      } else {
        // Observe refuses nothing, but no unverified vernot.* member reaches the server.
        expect(Object.keys(r[2]._meta).filter((k) => k.startsWith("vernot."))).toEqual([]);
        expect(r[3]._meta).toEqual({ progressToken: 1 });
      }
      // The trail shows which capability authorised the verified call.
      const me = await loadOrCreateIdentity(join(s.home, "identity.json"));
      const recs = parseTrail(readFileSync(trailOf(s.home).file, "utf8")).filter((x) => x.kind === "tool_call");
      const views = await Promise.all(recs.map((x) => recordView(x, [publicRecord(me)])));
      const metas = views.map((x) => x.metadata ?? {});
      const verified = metas.filter((x) => (x.vernot_proxy as { verified?: boolean }).verified);
      expect(verified.map((x) => x.vernot_meta)).toEqual([{ "vernot.cap": capOf("s1"), "vernot.session": "s1" }]);
      // Only signed members are recorded.
      expect(metas.filter((x) => x.vernot_meta !== undefined)).toHaveLength(1);
    }, 60_000);
  }

  it("observe: batched calls reach the server without vernot.* members", async () => {
    const s = await setup();
    const good = await s.sign(1, { "vernot.cap": capOf("s1") });
    const batch = [good, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "pay", arguments: {}, _meta: { "vernot.cap": capOf("s2"), x: 1 } } }];
    // The server echoes the line it got back to the client.
    const out = execFileSync("npx", ["tsx", "src/server.ts", "run", "--quiet", "--peers", s.peersFile, "--", "node", "-e", "process.stdin.pipe(process.stdout)"], {
      env: { ...process.env, VERNOT_HOME: s.home }, input: JSON.stringify(batch) + "\n", encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
    });
    const got = JSON.parse(out.trim());
    expect(got.map((x: any) => Object.keys(x.params._meta).filter((k) => k.startsWith("vernot.")))).toEqual([[], []]);
    expect(got[1].params._meta.x).toBe(1);
  }, 60_000);
});
