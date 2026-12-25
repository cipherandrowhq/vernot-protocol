// The real sidecar in its own process: the starter config saves state, a kill holds across a restart,
// and a gateway that saves nothing says so.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "vernot-state-"));
const bin = join(dir, "gateway.mjs");
const OP = "operator-token-for-tests", AGENT = "agent-token-for-tests-1";
type Json = Record<string, any>;
const run = (...a: string[]) => spawnSync(process.execPath, [bin, ...a], { cwd: dir, encoding: "utf8" });
const key = (n: string): Json => JSON.parse(run("keygen", `${n}.key`).stdout).peer;
let starter: Json, gw: Json, partner: Json, root: Json;
const live = new Set<ChildProcess>();

beforeAll(async () => {
  await build({ entryPoints: ["packaging/gateway-sidecar/server.ts"], bundle: true, platform: "node", format: "esm", target: "node20", outfile: bin, logLevel: "error" });
  expect(run("init", "--out", "starter.json").status).toBe(0);
  starter = JSON.parse(readFileSync(join(dir, "starter.json"), "utf8"));
  [gw, partner, root] = ["gw", "partner", "root"].map(key);
});
afterAll(() => { for (const c of live) c.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); });

/** The starter config with the blanks filled in and a control root. */
const filled = (o: Json = {}): Json => ({
  ...starter, peers: [{ ...partner, owner: "partner" }], routes: [{ ...starter.routes[0], url: "http://127.0.0.1:9/in/tools", peer: partner.key_id }],
  control: { roots: [{ key_id: root.key_id, public_key: root.public_key }] }, ...o,
});

async function start(name: string, cfg: Json) {
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(cfg));
  const port = await new Promise<number>((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
  const c = spawn(process.execPath, [bin], { cwd: dir, env: { PATH: process.env.PATH, PORT: String(port), HOST: "127.0.0.1", VERNOT_GATEWAY_CONFIG: join(dir, `${name}.json`),
    VERNOT_GATEWAY_KEY_FILE: join(dir, "gw.key"), VERNOT_GATEWAY_TOKEN: AGENT, VERNOT_GATEWAY_OPERATOR_TOKEN: OP } });
  live.add(c);
  let log = "";
  c.stdout.on("data", (d) => { log += d; }); c.stderr.on("data", (d) => { log += d; });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (c.exitCode !== null || i > 200) throw new Error(`gateway did not start: ${log}`);
    if (await fetch(`${url}/healthz`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return {
    url, log: () => log,
    session: async () => (await fetch(`${url}/v1/guard/sessions`, { method: "POST", headers: { authorization: `Bearer ${OP}` }, body: "{}" })).status,
    state: async () => (await fetch(`${url}/v1/console/state`, { headers: { authorization: `Bearer ${OP}` } })).json() as Promise<Json>,
    stop: () => new Promise<void>((r) => { live.delete(c); c.once("exit", () => r()); c.kill("SIGKILL"); }),
  };
}
const kill = (url: string) => run("revoke", "--root", "root.key", "--key-id", gw.key_id, "--post", url);

describe("sidecar saved state", () => {
  it("the starter config saves state, and its kill holds after a restart", async () => {
    expect(starter.state).toEqual({ sqlite: "./state.db" });
    let g = await start("a", filled());
    expect(await g.session()).toBe(201);
    expect((await g.state()).state_saved).toBe(true);
    expect(g.log()).toContain(join(dir, "state.db"));
    expect(g.log()).not.toContain("UNDOES A KILL");
    expect(kill(g.url).status).toBe(0);
    expect(await g.session()).toBe(403);
    await g.stop();
    g = await start("a", filled());
    expect(await g.session()).toBe(403);
    await g.stop();
  });

  it("two first starts at once share one state file and leave nothing else behind", async () => {
    const cfg = filled({ state: undefined });
    const [a, b] = await Promise.all([start("pair", cfg), start("pair", cfg)]);
    expect(kill(a.url).status).toBe(0);
    // The other one learns of the stop through the file they share.
    let refused = 0;
    for (let i = 0; i < 60 && refused !== 403; i++) { refused = await b.session(); if (refused !== 403) await new Promise((r) => setTimeout(r, 100)); }
    expect(refused).toBe(403);
    expect(readdirSync(dir).filter((f) => f.includes(".tmp"))).toEqual([]);
    await a.stop(); await b.stop();
  });

  it("a rule to do something only once still needs a state chosen on purpose", async () => {
    await expect(start("once", filled({ state: undefined, guard: { mode: "enforce", once: { tools: { key: ["/bill"] } } } }))).rejects.toThrow(/once needs saved state/);
    expect(existsSync(join(dir, "once.state.db"))).toBe(false);
  });

  it("a config that never mentions state saves it beside the config file, and its kill holds after a restart", async () => {
    const cfg = filled({ state: undefined });
    let g = await start("plain", cfg);
    expect((await g.state()).state_saved).toBe(true);
    expect(g.log()).toContain(join(dir, "plain.state.db"));
    // It holds session ids, so only this user reads it.
    expect(statSync(join(dir, "plain.state.db")).mode & 0o077).toBe(0);
    expect(g.log()).not.toContain("WARNING");
    expect(kill(g.url).status).toBe(0);
    expect(await g.session()).toBe(403);
    await g.stop();
    g = await start("plain", cfg);
    expect(await g.session()).toBe(403);
    await g.stop();
    // A saved file that no longer opens stops the start: carrying on in memory would undo that kill.
    for (const x of ["-wal", "-shm"]) rmSync(join(dir, `plain.state.db${x}`), { force: true });
    writeFileSync(join(dir, "plain.state.db"), "not a database ".repeat(400));
    await expect(start("plain", cfg)).rejects.toThrow(/state: .*plain\.state\.db/s);
  });

  it("without any controls, no state file is made", async () => {
    const g = await start("bare", filled({ state: undefined, guard: undefined, control: undefined }));
    expect(existsSync(join(dir, "bare.state.db"))).toBe(false);
    await g.stop();
  });

  // The long name leaves no room for ".state.db": the file can't be made, as on a read only disk.
  it.each([["a folder that can't be written", "x".repeat(248), undefined], ["SQLite in memory", "b", { sqlite: ":memory:" }]])("%s: the gateway starts, and warns at start and on its console", async (_n, name, state) => {
    const g = await start(name, filled({ state }));
    expect(g.log()).toContain("RESTARTING THIS GATEWAY UNDOES A KILL");
    expect((await g.state()).state_saved).toBe(false);
    await g.stop();
  });
});
