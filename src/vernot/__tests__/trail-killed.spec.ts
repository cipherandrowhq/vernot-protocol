/** A program killed while a stamp is on its way must not take the signed record with it. */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Trail, verifyTrail, type TrailRecord } from "../trail";
import { TrailFile, loadTrail } from "../trailFile";
import { createIdentity, publicRecord } from "../sdk";
import type { Stamper } from "../stampQueue";
import { AgentStoppedError } from "../toolRefused";

const me = await createIdentity({ seed: new Uint8Array(32).fill(9) });
const cfg = { identity: me, peers: [publicRecord(me)] };
const newPath = () => join(mkdtempSync(join(tmpdir(), "killed-")), "t.jsonl");
const lines = (p: string) => readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l) as TrailRecord);
const pending = (p: string) => readdirSync(join(p, "..")).filter((n) => n.endsWith(".pending"));
const write = (p: string, recs: TrailRecord[], torn = "") => writeFileSync(p, recs.map((r) => JSON.stringify(r) + "\n").join("") + torn);
const leave = (p: string, recs: TrailRecord[], torn = "", name = "aa") => write(`${p}.${name.repeat(8)}.pending`, recs, torn);
const verified = async (recs: TrailRecord[], o = {}) => (await verifyTrail(recs, cfg.peers, o)).problems;
const stamper = { stamp: async () => ({ status: "stamped", receipt: { id: "r" } }) } as unknown as Stamper;
const options = (f: TrailFile) => ({ stamper, onSigned: f.signed, onRecord: f.add });
const made = async (n = 4) => {
  const t = new Trail(cfg);
  for (let i = 0; i < n; i++) await t.call(i, "t", { i });
  return t.records;
};

const child = (sdk: string) => `
import { writeFileSync } from "node:fs";
const load = async (f) => { const m = await import(${JSON.stringify(sdk)} + f); return m.default ?? m; };
const { Trail } = await load("trail.ts"), { TrailFile } = await load("trailFile.ts"), { createIdentity } = await load("sdk.ts");
const [path, stamp, before] = process.argv.slice(2);
let n = 0;
const stamper = { stamp: async () => {
  if (++n > Number(before)) { writeFileSync(path + ".sending", ""); await new Promise((r) => setTimeout(r, 60_000)); }
  return { status: "stamped", receipt: { id: n } };
} };
const file = new TrailFile(path);
const t = new Trail({ identity: await createIdentity({ seed: new Uint8Array(32).fill(9) }), peers: [] },
  { stamper, stamp, onSigned: file.signed, onRecord: file.add });
await t.call("a", "pay", { amount: 1200 });
await t.result("a", "paid");
await t.call("b", "email", {});
writeFileSync(path + ".done", "");
`;

async function runAndKill(path: string, mode: string, before: number) {
  const script = join(path, "..", "child.mts");
  writeFileSync(script, child(join(__dirname, "..") + "/"));
  const p = spawn(process.execPath, ["--import=tsx", script, path, mode, String(before)], { cwd: join(__dirname, "../../.."), stdio: "inherit" });
  const gone = new Promise((r) => p.on("exit", r));
  const waitFor = [`${path}.sending`, ...(mode === "required" ? [] : [`${path}.done`])];
  const end = Date.now() + 40_000;
  while (!waitFor.every(existsSync) && p.exitCode === null && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  const reached = waitFor.every(existsSync);
  p.kill("SIGKILL");
  await gone;
  expect(reached).toBe(true);
}

describe("a program killed mid stamp", () => {
  it.each([
    ["best_effort", 0, ["tool_call", "tool_result", "tool_call"]],
    ["best_effort", 1, ["tool_call", "tool_result", "tool_call"]],
    ["ends", 0, ["tool_call", "tool_result", "tool_call"]],
    ["required", 0, ["tool_call"]],
    ["required", 1, ["tool_call", "tool_result"]],
  ] as const)("loses no signed record (%s, %i stamped before)", async (mode, before, kinds) => {
    const path = newPath();
    await runAndKill(path, mode, before);
    const recs = loadTrail(path);
    expect(recs.map((r) => r.kind)).toEqual(kinds);
    expect(await verified(recs)).toEqual([]);
    expect(recs.slice(0, before + 1).map((r) => r.stamp?.status)).toEqual([...Array(before).fill("stamped"), "pending"]);

    const file = new TrailFile(path); // the next run carries on, and the file is whole again
    const t = await Trail.resume(cfg, recs, { ...options(file), stamp: mode });
    for (const c of t.openCalls()) await t.result(c, "late");
    await t.seal();
    await t.flush();
    file.flush();
    expect(pending(path)).toEqual([]);
    expect(lines(path)).toEqual(loadTrail(path));
    expect(await verified(lines(path), { requireSealed: true })).toEqual([]);
  }, 60_000);
});

describe("Stop and summaries", () => {
  it.each(["best_effort", "required", "ends"] as const)("saves a stopped agent's call and its refusal before their stamps (%s)", async (stamp) => {
    const path = newPath(), file = new TrailFile(path), seen: Map<number, string | undefined>[] = [];
    const cloud = { stamp: async () => {
      seen.push(new Map(loadTrail(path).map((r) => [r.seq, r.stamp?.status])));
      return { status: "rejected", reason: "agent_stopped" };
    } } as unknown as Stamper;
    const t = new Trail(cfg, { ...options(file), stamper: cloud, stamp });
    for (const k of ["a", "b"]) await expect(t.call(k, "pay", { amount: 5 })).rejects.toThrow(AgentStoppedError);
    await t.flush();
    file.flush();
    // With "ends", the second call is stamped only because the agent is stopped.
    const stamped = stamp === "ends" ? [0, 2] : [0, 1, 2, 3];
    expect(seen.length).toBe(stamped.length);
    expect(stamped.map((n, i) => seen[i].get(n))).toEqual(stamped.map(() => "pending"));
    expect(pending(path)).toEqual([]);
    expect(lines(path).map((r) => r.kind)).toEqual(["tool_call", "tool_result", "tool_call", "tool_result"]);
    expect(await verified(lines(path))).toEqual([]);
  });

  it("saves the record before the summary runs", async () => {
    const path = newPath(), file = new TrailFile(path), seen: number[][] = [];
    const t = new Trail(cfg, { ...options(file), summary: () => { seen.push(loadTrail(path).map((r) => r.seq)); return "ok"; } });
    await t.call("a", "pay", {});
    await t.flush();
    expect(seen).toEqual([[0]]);
  });
});

describe("TrailFile", () => {
  it("keeps the file's shape and leaves nothing beside it", async () => {
    const path = newPath(), file = new TrailFile(path);
    let answer = () => {};
    const slow = { stamp: () => new Promise((r) => { answer = () => r({ status: "stamped", receipt: {} }); }) } as unknown as Stamper;
    const t = new Trail(cfg, { ...options(file), stamper: slow });
    await t.call("a", "pay", {});
    const [side] = pending(path);
    if (process.platform !== "win32") expect(statSync(join(path, "..", side)).mode & 0o777).toBe(0o600);
    expect(loadTrail(path).map((r) => r.seq)).toEqual([0]);
    answer();
    await t.flush();
    file.flush();
    expect(readdirSync(join(path, ".."))).toEqual(["t.jsonl"]);
    expect(lines(path).map((r) => r.stamp?.status)).toEqual(["stamped"]);
  });

  it("uses what was left only where it continues the file", async () => {
    const path = newPath(), recs = await made();
    write(path, recs.slice(0, 2));
    leave(path, recs.slice(1, 3), JSON.stringify(recs[3]).slice(0, 50)); // killed mid write, after one record had moved
    expect(loadTrail(path)).toEqual(recs.slice(0, 3));
    write(path, recs); // killed after the last record moved, before the .pending file went
    expect(loadTrail(path)).toEqual(recs);
    leave(path, await made(3)); // another trail's
    expect(loadTrail(path)).toEqual(recs);
    const fork = await Trail.resume(cfg, recs.slice(0, 1)); // an older version went on without the records left behind
    await fork.call("x", "t", {});
    write(path, fork.records);
    leave(path, recs.slice(1));
    expect(loadTrail(path)).toEqual(fork.records);
    write(path, recs.slice(0, 1)); // a gap is not papered over
    leave(path, recs.slice(2));
    expect((await verified(loadTrail(path)))[0]).toContain("expected seq 1");
    write(path, [recs[0], recs[2]]); // a record written past one whose stamp was still on its way
    leave(path, recs.slice(1, 3));
    expect(loadTrail(path)).toHaveLength(3);
    expect(await verified(loadTrail(path))).toEqual([]);
  });

  it("moves only this trail's leftovers into the file", async () => {
    const path = newPath(), recs = await made(3), other = await made(3);
    write(path, [recs[0], other[0]]);
    leave(path, recs.slice(1));
    leave(path, other.slice(1), "", "bb");
    let t = await Trail.resume(cfg, recs, { onRecord: new TrailFile(path).add });
    await t.seal();
    expect(lines(path)).toEqual([recs[0], other[0], ...recs.slice(1), t.records[3]]);
    expect(pending(path)).toEqual([`t.jsonl.${"bb".repeat(8)}.pending`]);
    write(path, recs.slice(0, 1));
    leave(path, recs.slice(1));
    t = await Trail.resume(cfg, recs.slice(0, 1), { onRecord: new TrailFile(path).add }); // without what was left: it stays
    await t.seal();
    expect(lines(path)).toEqual([recs[0], t.records[1]]);
    expect(pending(path)).toHaveLength(2);
  });

  it("loads the newest of two runs killed on one path, and nothing of another file", async () => {
    const path = newPath(), old = await made(2);
    await new Promise((r) => setTimeout(r, 5));
    const recent = await made(2);
    leave(path, old);
    leave(path, recent, "", "bb");
    leave(`${path}.b.jsonl`, await made(1));
    expect(loadTrail(path)).toEqual(recent);
    expect(loadTrail(`${path}.${"aa".repeat(8)}.pending`)).toEqual(old);
  });

  it("makes a line the kill cut short in the trail file whole again", async () => {
    const path = newPath(), recs = await made(3);
    write(path, recs.slice(0, 2), JSON.stringify(recs[2]).slice(0, 90));
    leave(path, recs.slice(2));
    expect(loadTrail(path)).toEqual(recs);
    let t = await Trail.resume(cfg, loadTrail(path), { onRecord: new TrailFile(path).add });
    await t.seal();
    expect(lines(path).slice(0, 3)).toEqual(recs);
    expect(await verified(lines(path), { requireSealed: true })).toEqual([]);
    write(path, recs.slice(0, 1), JSON.stringify(recs[1])); // whole, only its newline is missing
    t = await Trail.resume(cfg, loadTrail(path), { onRecord: new TrailFile(path).add });
    await t.seal();
    expect(lines(path)).toHaveLength(3);
    writeFileSync(path, `{"x\n${JSON.stringify(recs[0])}\n`); // damage anywhere else is still an error
    expect(() => loadTrail(path)).toThrow(SyntaxError);
  });

  it("writes nothing after a gap while the leftovers are out of reach", async () => {
    const path = newPath(), dir = join(path, ".."), recs = await made(2);
    write(path, recs.slice(0, 1));
    leave(path, recs.slice(1));
    const file = new TrailFile(path), t = await Trail.resume(cfg, loadTrail(path), { onRecord: file.add });
    renameSync(dir, `${dir}-gone`);
    await t.output("x");
    expect(() => file.flush()).toThrow("ENOENT");
    renameSync(`${dir}-gone`, dir);
    await t.seal();
    expect(lines(path).map((r) => r.seq)).toEqual([0, 1, 2, 3]);
    expect(await verified(lines(path))).toEqual([]);
  });

  it("warns once when it cannot save beside the file, and makes up for it with the next record", async () => {
    const path = newPath(), dir = join(path, ".."), file = new TrailFile(path), recs = await made(2);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    renameSync(dir, `${dir}-gone`);
    file.signed(recs[0]);
    renameSync(`${dir}-gone`, dir);
    file.signed(recs[1]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(loadTrail(path)).toEqual(recs);
  });

  it("keeps the leftovers of one trail while another on the same TrailFile settles", async () => {
    const path = newPath(), file = new TrailFile(path), [a] = await made(1), [b] = await made(1);
    file.signed(a);
    file.signed(b);
    file.add(b);
    expect(pending(path)).toHaveLength(1);
    file.add(a);
    expect(pending(path)).toEqual([]);
  });

  it("opens, verifies and resumes files from older versions", async () => {
    const path = newPath(), recs = await made(3);
    recs[0].stamp = { status: "stamped", receipt: { id: "r" } };
    recs[1].stamp = { status: "error", reason: "down" };
    write(path, recs);
    expect(loadTrail(path)).toEqual(recs);
    const file = new TrailFile(path), t = await Trail.resume(cfg, loadTrail(path), options(file));
    await t.seal();
    await t.flush();
    file.flush();
    expect(lines(path).slice(0, 3)).toEqual(recs);
    expect(await verified(lines(path), { requireSealed: true })).toEqual([]);
    expect(() => loadTrail(newPath())).toThrow("ENOENT");
  });

  it("keeps what it saved when its folder goes away and comes back", async () => {
    const path = newPath(), file = new TrailFile(path), dir = join(path, ".."), recs = await made(2);
    file.add(recs[0]);
    renameSync(dir, `${dir}-gone`);
    file.add(recs[1]);
    expect(() => file.flush()).toThrow("ENOENT");
    renameSync(`${dir}-gone`, dir);
    file.flush();
    expect(lines(path)).toEqual(recs);
  });

  it("says at once that this Node.js can't save trail files, not after the first tool call", () => {
    const p = process as unknown as { getBuiltinModule?: unknown }, had = p.getBuiltinModule;
    p.getBuiltinModule = undefined;
    try { expect(() => new TrailFile("t.jsonl")).toThrow("need Node.js 20.16"); } finally { p.getBuiltinModule = had; }
  });

  it("an error from onSigned does not stop the agent or lose the record", async () => {
    const got: TrailRecord[] = [];
    const t = new Trail(cfg, { stamper, onSigned: () => { throw new Error("no room"); }, onRecord: (r) => { got.push(r); } });
    await t.call("a", "pay", {});
    await t.flush();
    expect(got.map((r) => r.stamp?.status)).toEqual(["stamped"]);
  });
});
