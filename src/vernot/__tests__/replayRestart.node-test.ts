// @reads none (only files it makes itself)
// SPDX-License-Identifier: Apache-2.0
// A restart empties an in-memory seen-set. No message accepted before it may pass after it, also from a
// sender whose clock runs ahead (spec 11.2). The gateway keeps those senders in a small file.
import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aheadFile, fileAheadLog } from "../../../kit/vernot-gateway/src/run";
import { createGateway } from "../gateway/gateway";
import { ReplayGuard } from "../replayGuard";
import { createIdentity, publicRecord } from "../sdk";

const T0 = Date.parse("2027-01-01T12:00:00.000Z"), A = "a".repeat(64), B = "b".repeat(64);
const ok = { ok: true }, stale = { ok: false, reason: "stale" };
const newFile = () => join(mkdtempSync(join(tmpdir(), "ahead-")), "gw.json.ahead");
/** A path that cannot be written: its folder is a file. */
const underFile = () => { const f = newFile(); writeFileSync(f, ""); return join(f, "x"); };
afterEach(() => { vi.restoreAllMocks(); });

describe("fast senders across a restart", () => {
  const start = (file: string, clock: { t: number }) =>
    new ReplayGuard({ now: () => clock.t, notBeforeMs: clock.t, aheadLog: fileAheadLog(file, () => clock.t) });

  for (const ahead of [1, 999, 1_000, 20_000, 30_000]) {
    it(`signed ${ahead} ms ahead: accepted at once, and stale after a restart 1 ms later`, async () => {
      const file = newFile(), clock = { t: T0 };
      expect(await start(file, clock).check(A, "m", T0 + ahead)).toEqual(ok);
      clock.t++;
      const next = start(file, clock);
      for (const t of [T0 + 1, T0 + ahead, T0 + ahead + 1_000, T0 + 200_000]) { clock.t = t; expect(await next.check(A, "m", T0 + ahead)).toEqual(stale); }
    });
  }

  it("after the restart the fast sender's next messages pass, and other senders are not touched", async () => {
    const file = newFile(), clock = { t: T0 };
    await start(file, clock).check(A, "m", T0 + 20_000);
    clock.t += 1_500;
    const next = start(file, clock);
    expect(await next.check(A, "m2", clock.t + 20_000)).toEqual(ok);
    expect(await next.check(B, "m", clock.t)).toEqual(ok);
  });

  it("inside one run nothing is refused for being earlier than the sender's last message", async () => {
    const clock = { t: T0 }, g = start(newFile(), clock);
    expect(await g.check(A, "1", T0 + 20_000)).toEqual(ok);
    expect(await g.check(A, "2", T0 + 10_000)).toEqual(ok);
    expect(await g.check(A, "3", T0)).toEqual(ok);
  });

  it("survives two restarts in a row, and drops senders once their time has passed", async () => {
    const file = newFile(), clock = { t: T0 };
    await start(file, clock).check(A, "m", T0 + 20_000);
    clock.t += 1_000;
    await start(file, clock).check(B, "x", clock.t + 20_000);
    clock.t += 1_000;
    expect(await start(file, clock).check(A, "m", T0 + 20_000)).toEqual(stale);
    clock.t += 60_000;
    await start(file, clock).check(B, "y", clock.t + 5_000);
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")))).toEqual([B]);
  });

  it("no file for senders with a correct clock, and one save a second for a busy fast one", async () => {
    const file = newFile(), clock = { t: T0 };
    await start(file, clock).check(A, "m", T0);
    expect(existsSync(file)).toBe(false);
    const save = vi.fn(), g = new ReplayGuard({ now: () => T0, notBeforeMs: T0, aheadLog: { save } });
    for (let i = 0; i < 500; i++) await g.check(A, `m${i}`, T0 + 1_000 + i);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("a save that throws refuses the message; a folder that cannot be written warns once and accepts", async () => {
    const g = new ReplayGuard({ now: () => T0, notBeforeMs: T0, aheadLog: { save: () => { throw new Error("disk"); } } });
    expect(await g.check(A, "m", T0 + 1_000)).toEqual({ ok: false, reason: "unavailable" });
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = start(underFile(), { t: T0 });
    expect(await h.check(A, "m", T0 + 1_000)).toEqual(ok);
    expect(await h.check(A, "n", T0 + 9_000)).toEqual(ok);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("checkWritable warns at start, before any message", () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    fileAheadLog(newFile()).checkWritable();
    expect(warn).not.toHaveBeenCalled();
    fileAheadLog(underFile()).checkWritable();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("warns again when writing fails a second time after it worked, and tries again at once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ahead-")), file = join(dir, "sub", "f"), warn = vi.spyOn(console, "error").mockImplementation(() => {});
    writeFileSync(join(dir, "sub"), ""); // a file where the folder should be
    const log = fileAheadLog(file, () => T0);
    const g = new ReplayGuard({ now: () => T0, notBeforeMs: T0, aheadLog: log });
    await g.check(A, "1", T0 + 100);
    expect(warn).toHaveBeenCalledTimes(1);
    rmSync(join(dir, "sub"));
    await g.check(A, "2", T0 + 101); // the same second: the failed save was not counted as done
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ [A]: T0 + 1_000 });
    rmSync(join(dir, "sub"), { recursive: true });
    writeFileSync(join(dir, "sub"), "");
    await g.check(A, "3", T0 + 5_000);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("two processes that overlap on one file keep each other's senders", () => {
    const file = newFile(), old = fileAheadLog(file, () => T0), next = fileAheadLog(file, () => T0);
    old.save(A, T0 + 20_000);
    next.save(B, T0 + 5_000);
    old.save(B, T0 + 1_000);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ [A]: T0 + 20_000, [B]: T0 + 5_000 });
  });

  it("a file that turns unreadable does not erase the senders this process knows", () => {
    const file = newFile(), log = fileAheadLog(file, () => T0);
    vi.spyOn(console, "error").mockImplementation(() => {});
    log.save(A, T0 + 20_000);
    writeFileSync(file, "{not json");
    log.save(B, T0 + 5_000);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ [A]: T0 + 20_000, [B]: T0 + 5_000 });
  });

  it("slow saves that overlap never move a sender's time back", async () => {
    const kept = new Map<string, number>(); let n = 0;
    const save = async (k: string, t: number) => { await new Promise((r) => setTimeout(r, n++ ? 1 : 20)); kept.set(k, t); };
    const g = new ReplayGuard({ now: () => T0, notBeforeMs: T0, aheadLog: { save } });
    await Promise.all([g.check(A, "1", T0 + 20_000), g.check(A, "2", T0 + 10_000), g.check(A, "3", T0 + 25_000)]);
    expect(kept.get(A)).toBe(T0 + 26_000);
  });

  it("the file goes where the setting says, else beside the receipts, else beside the config", () => {
    expect(aheadFile({ VERNOT_GATEWAY_AHEAD_FILE: "/s/a", VERNOT_GATEWAY_RECEIPT_DIR: "/r" }, "/c.json")).toBe("/s/a");
    expect(aheadFile({ VERNOT_GATEWAY_RECEIPT_DIR: "/r" }, "/c.json")).toBe(join("/r", "ahead-8787"));
    expect(aheadFile({ PORT: "8788" }, "/c.json")).toBe("/c.json.ahead-8788");
  });

  it("a time written while this clock was wrong does not lock the sender out", async () => {
    const file = newFile(), clock = { t: T0 + 86_400_000 };
    await start(file, clock).check(A, "m", clock.t + 1_000);
    clock.t = T0;
    const g = start(file, clock);
    clock.t = T0 + 31_000;
    expect(await g.check(A, "n", clock.t)).toEqual(ok);
  });

  it("a damaged file: the start waits until nothing accepted before it can pass, then the file is good again", async () => {
    const file = newFile(), clock = { t: T0 }, warn = vi.spyOn(console, "error").mockImplementation(() => {});
    writeFileSync(file, "{not json");
    const log = fileAheadLog(file, () => clock.t, async (ms) => { clock.t += ms; });
    await log.ready();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(clock.t).toBe(T0 + 31_000);
    const g = new ReplayGuard({ now: () => clock.t, notBeforeMs: clock.t, aheadLog: log });
    expect(await g.check(A, "m", T0 + 30_000)).toEqual(stale);
    expect(await g.check(A, "n", clock.t)).toEqual(ok);
    const wait = vi.fn();
    await fileAheadLog(file, () => clock.t, wait).ready();
    expect(wait).not.toHaveBeenCalled();
  });

  it("a damaged file: a start that is cut short goes on waiting where it stopped, and another gateway's notes stay", async () => {
    const file = newFile(), clock = { t: T0 };
    vi.spyOn(console, "error").mockImplementation(() => {});
    writeFileSync(file, "");
    void fileAheadLog(file, () => clock.t, () => new Promise(() => {})).ready(); // stopped during the wait
    clock.t += 20_000;
    const running = fileAheadLog(file, () => clock.t);
    const next = fileAheadLog(file, () => clock.t, async (ms) => { running.save(A, clock.t + 30_000); clock.t += ms; });
    await next.ready();
    expect(clock.t).toBe(T0 + 31_000);
    expect(next.loaded!.get(A)).toBe(T0 + 50_000);
    expect(JSON.parse(readFileSync(file, "utf8"))[A]).toBe(T0 + 50_000);
  });

  it("a clock that steps back after a sender's time has passed: its messages stay refused", async () => {
    const file = newFile(), clock = { t: T0 }, g = start(file, clock);
    expect(await g.check(A, "m", T0 + 10_000)).toEqual(ok);
    clock.t = T0 + 12_000;
    expect(await g.check(B, "m", T0 + 20_000)).toEqual(ok); // another save
    clock.t = T0 + 7_000;
    expect(await g.check(A, "m2", T0 + 10_500)).toEqual(ok);
    clock.t = T0 + 8_000;
    const next = start(file, clock);
    expect(await next.check(A, "m", T0 + 10_000)).toEqual(stale);
    expect(await next.check(A, "m2", T0 + 10_500)).toEqual(stale);
  });

  it("a clock that steps back just before the restart: the saved time is kept whole", async () => {
    const file = newFile(), clock = { t: T0 };
    await start(file, clock).check(A, "m", T0 + 30_000);
    clock.t = T0 - 10_000;
    const next = start(file, clock);
    clock.t = T0 + 1_000;
    expect(await next.check(A, "m", T0 + 30_000)).toEqual(stale);
  });

  for (const text of ["[]", "null", "1", `{"${A}":"1798800020000"}`]) {
    it(`a file holding ${text.slice(0, 5)} is damaged, not empty`, async () => {
      const file = newFile(), wait = vi.fn(async () => {});
      vi.spyOn(console, "error").mockImplementation(() => {});
      writeFileSync(file, text);
      await fileAheadLog(file, () => T0, wait).ready();
      expect(wait).toHaveBeenCalledWith(31_000);
    });
  }

  it("a time far ahead is cut once, in the file too", async () => {
    const file = newFile();
    writeFileSync(file, JSON.stringify({ [A]: T0 + 86_400_000 }));
    await fileAheadLog(file, () => T0).ready();
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ [A]: T0 + 31_000 });
  });

  it("makes the folder when it is not there yet", () => {
    const file = join(mkdtempSync(join(tmpdir(), "ahead-")), "receipts", "ahead");
    expect(fileAheadLog(file, () => T0).save(A, T0 + 5_000)).toBe(true);
    expect(fileAheadLog(file, () => T0).loaded!.get(A)).toBe(T0 + 5_000);
  });

  it("a file that cannot be replaced leaves no temporary files behind", () => {
    const dir = mkdtempSync(join(tmpdir(), "ahead-")), file = join(dir, "f");
    vi.spyOn(console, "error").mockImplementation(() => {});
    mkdirSync(file);
    expect(fileAheadLog(file, () => T0).save(A, T0 + 5_000)).toBe(false);
    expect(readdirSync(dir)).toEqual(["f"]);
  });
});

it("the gateway: a message from a peer 20 s ahead runs once, also after a restart", async () => {
  const a = await createIdentity(), b = await createIdentity(), file = newFile(), clock = { t: Date.now() };
  const wires: string[] = [];
  let ran = 0;
  const post = (gw: (r: Request) => Promise<Response>, path: string, body: string) =>
    gw(new Request(`http://gw${path}`, { method: "POST", body, headers: { authorization: "Bearer local-test-token", "content-type": "application/json" } }));
  const sender = createGateway({
    identity: a, peers: [publicRecord(b)], localToken: "local-test-token", now: () => clock.t + 20_000,
    fetch: async (_u, init) => { wires.push(String(init!.body)); return Response.json({}); },
    routes: [{ name: "pay", kind: "json", direction: "out", url: "https://b.example/in/pay", peer: b.keyId }],
  });
  const receiver = () => createGateway({
    identity: b, peers: [publicRecord(a)], localToken: "local-test-token", now: () => clock.t, aheadLog: fileAheadLog(file, () => clock.t),
    fetch: async () => { ran++; return Response.json({ paid: true }); },
    routes: [{ name: "pay", kind: "json", direction: "in", url: "http://pay.internal/" }],
  });
  await post(sender, "/out/pay", "{\"amount\":5}");
  expect((await post(receiver(), "/in/pay", wires[0])).status).toBe(200);
  clock.t += 2_000;
  const restarted = receiver();
  expect((await post(restarted, "/in/pay", wires[0])).status).toBe(403);
  await post(sender, "/out/pay", "{\"amount\":6}");
  expect((await post(restarted, "/in/pay", wires[1])).status).toBe(200);
  expect(ran).toBe(2);
});
