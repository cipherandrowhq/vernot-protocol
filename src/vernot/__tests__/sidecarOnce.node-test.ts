// guard.once in the real sidecar process: a hard kill while a payment is on its way, a restart, and two
// processes on one state file. The far end is a real gateway over HTTP, signing its answers.
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGateway } from "../gateway/gateway";
import { createIdentity, keyRecordFromJson, keyRecordToJson, publicRecord, type VernotIdentity } from "../sdk";

type Json = Record<string, any>;
const dir = mkdtempSync(join(tmpdir(), "vernot-once-"));
const bin = join(dir, "gateway.mjs");
const OP = "operator-token-for-tests", AGENT = "agent-token-for-tests-1";
const run = (args: string[], env: Json = {}) => spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
const live = new Set<ChildProcess>();
let far: VernotIdentity, farUrl = "", server: Server, gw: Json;
const paid: Json[] = [];
let hold: Promise<void> | null = null, letGo = () => {};
// A test that fails part way must not leave the next one's payment held.
afterEach(() => { letGo(); hold = null; });

const freePort = () => new Promise<number>((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });

beforeAll(async () => {
  await build({ entryPoints: ["packaging/gateway-sidecar/server.ts"], bundle: true, platform: "node", format: "esm", target: "node20", outfile: bin, logLevel: "error" });
  gw = JSON.parse(run(["keygen", "gw.key"]).stdout).peer;
  far = await createIdentity();
  const handler = createGateway({
    identity: far, peers: [keyRecordFromJson({ algorithm: "ML-DSA-44", ...gw })], localToken: "x".repeat(20),
    routes: [{ name: "pay", kind: "json", direction: "in", url: "http://pay.internal/pay" }],
    fetch: async (_u, init) => { paid.push(JSON.parse(String(init?.body))); if (hold) await hold; return Response.json({ paid: true }); },
  });
  server = createServer((q, s) => {
    let b = "";
    q.on("data", (d) => { b += d; }).on("end", async () => {
      const r = await handler(new Request(`http://far${q.url}`, { method: "POST", headers: { "content-type": "application/json" }, body: b }));
      s.writeHead(r.status, { "content-type": "application/json" }).end(await r.text());
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  farUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/in/pay`;
}, 60_000);
afterAll(() => { for (const c of live) c.kill("SIGKILL"); server?.close(); rmSync(dir, { recursive: true, force: true }); });

// Another test file can take the free port before the gateway listens on it: then pick a new one.
async function start(db: string, tries = 5): Promise<Awaited<ReturnType<typeof startOn>>> {
  try { return await startOn(db, await freePort()); }
  catch (e) { if (tries > 1 && /EADDRINUSE/.test(String(e))) return start(db, tries - 1); throw e; }
}

async function startOn(db: string, port: number) {
  const file = join(dir, `${db}.json`);
  writeFileSync(file, JSON.stringify({
    peers: [keyRecordToJson(publicRecord(far))], state: { sqlite: `./${db}.db` },
    routes: [{ name: "pay", kind: "json", direction: "out", url: farUrl, peer: far.keyId }],
    guard: { mode: "enforce", sessions: "caller", defaultEffect: "reversible_write", once: { pay: { key: ["/vendor", "/invoice"] } } },
  }));
  const c = spawn(process.execPath, [bin], { cwd: dir, env: { PATH: process.env.PATH, PORT: String(port), HOST: "127.0.0.1", VERNOT_GATEWAY_CONFIG: file,
    VERNOT_GATEWAY_KEY_FILE: join(dir, "gw.key"), VERNOT_GATEWAY_TOKEN: AGENT, VERNOT_GATEWAY_OPERATOR_TOKEN: OP } });
  live.add(c);
  let log = "";
  c.stdout.on("data", (d) => { log += d; }); c.stderr.on("data", (d) => { log += d; });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (c.exitCode !== null || i > 200) throw new Error(`gateway did not start: ${log}`);
    // Whoever holds the port may answer, or never answer. Ours has opened its state file and still runs 100 ms later.
    if (await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(1_000) }).then((r) => r.ok, () => false)) {
      await new Promise((r) => setTimeout(r, 100));
      if (c.exitCode === null && log.includes("state saved")) break;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return {
    url,
    pay: async (invoice: string, session = "s1") => {
      const r = await fetch(`${url}/out/pay`, { method: "POST", headers: { authorization: `Bearer ${AGENT}`, "content-type": "application/json", "vernot-session": session }, body: JSON.stringify({ vendor: "Acme", invoice, amount: 100 }) });
      return { status: r.status, body: await r.json() as Json };
    },
    cli: (...a: string[]) => run([...a, "--gateway", url], { VERNOT_GATEWAY_OPERATOR_TOKEN: OP }),
    kill: () => new Promise<void>((r) => { live.delete(c); c.once("exit", () => r()); c.kill("SIGKILL"); }),
  };
}

it("a hard kill while the payment is on its way: after the restart the retry is stopped, and other invoices go", async () => {
  paid.length = 0;
  hold = new Promise((r) => { letGo = r; });
  let g = await start("a");
  const cut = g.pay("INV-1").catch(() => "connection lost");
  while (!paid.length) await new Promise((r) => setTimeout(r, 10));
  await g.kill();
  expect(await cut).toBe("connection lost");
  letGo(); hold = null;
  g = await start("a");
  expect(await g.pay("INV-1", "after-restart")).toMatchObject({ status: 409, body: { reason: "repeat_in_progress", first: { status: "sending" } } });
  expect((await g.pay("INV-2")).status).toBe(200);
  expect(await g.pay("INV-2")).toMatchObject({ status: 409, body: { reason: "repeat_done" } });
  expect(paid.map((p) => p.invoice)).toEqual(["INV-1", "INV-2"]);
  await g.kill();
  g = await start("a");
  expect(await g.pay("INV-2")).toMatchObject({ status: 409, body: { reason: "repeat_done" } });
  await g.kill();
});

it("two gateway processes on one state file: twenty calls at once, one payment", async () => {
  paid.length = 0;
  const [x, y] = [await start("b"), await start("b")];
  const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? x : y).pay("INV-7", `agent-${i}`)));
  expect(paid).toHaveLength(1);
  expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
  expect(rs.filter((r) => r.status === 409)).toHaveLength(19);
  await x.kill(); await y.kill();
});

it("the command line lists what nobody knows and settles it", async () => {
  paid.length = 0;
  const g = await start("c");
  const good = farUrl;
  expect(g.cli("repeats").stdout).toContain("Nothing needs checking.");
  await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
  // Nothing listens: the call never left, so it may go again.
  expect((await g.pay("INV-3")).status).toBe(502);
  // Something listens but answers with nonsense: nobody knows.
  const port = Number(new URL(good).port);
  const odd = createServer((_q, s) => { s.writeHead(502).end("<html>"); });
  await new Promise<void>((r) => odd.listen(port, "127.0.0.1", () => r()));
  expect((await g.pay("INV-3")).status).toBe(502);
  expect(await g.pay("INV-3")).toMatchObject({ status: 409, body: { reason: "repeat_outcome_unknown" } });
  const list = g.cli("repeats");
  expect(list.status).toBe(0);
  expect(list.stdout).toContain("INV-3");
  const id = JSON.parse(g.cli("repeats", "--json").stdout).records[0].id;
  expect(g.cli("settle", id, "perhaps").status).toBe(2);
  expect(g.cli("settle", id, "done").status).toBe(0);
  expect(g.cli("repeats").stdout).toContain("Nothing");
  expect(await g.pay("INV-3")).toMatchObject({ body: { reason: "repeat_done" } });
  await new Promise<void>((r) => { odd.close(() => r()); odd.closeAllConnections(); });
  await g.kill();
});
