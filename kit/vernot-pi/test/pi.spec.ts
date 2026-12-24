// SPDX-License-Identifier: Apache-2.0
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createIdentity, parseTrail, publicRecord, verifyTrail } from "@vernotprotocol/sdk";
import { vernotPi, type VernotPiOptions } from "../src/index";
import { TrailFile } from "../src/trailFile";

const identity = await createIdentity();
const peers = [publicRecord(identity)];

function load(opts: VernotPiOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pi-"));
  const on: Record<string, (e: any, ctx?: any) => any> = {};
  const commands: Record<string, any> = {};
  vernotPi({ identity, dir, ...opts })({ on: (n, h) => { on[n] = h; }, registerCommand: (n, o) => { commands[n] = o; } });
  const trails = () => readdirSync(dir).map((f) => parseTrail(readFileSync(join(dir, f), "utf8")));
  return { on, commands, dir, trails };
}
const call = (id: string, extra = {}) => ({ toolCallId: id, toolName: "bash", input: { command: "ls" }, ...extra });
const end = (id: string, isError = false) => ({ toolCallId: id, result: { content: [{ type: "text", text: "README.md" }] }, isError });
const cloud = (ok: boolean) => (async (url: string | URL | Request) => {
  const path = new URL(String(url)).pathname;
  if (path === "/v1/account/usage") return new Response(JSON.stringify({ company_id: "co_test" }));
  if (path === "/v1/keys") return new Response("{\"ok\":true}", { status: 201 });
  return new Response(JSON.stringify(ok ? { stamped: true, receipt: { id: "r1" } } : { stamped: false, reject_reason: "key_unknown" }), { status: ok ? 200 : 403 });
}) as typeof fetch;

describe("the Pi extension", () => {
  it("writes one sealed trail per session, readable only by its owner", async () => {
    const { on, trails, dir } = load();
    for (const id of ["a", "b"]) {
      expect(await on.tool_call(call(id))).toBeUndefined();
      await on.tool_execution_end(end(id, id === "b"));
      await on.session_shutdown({});
    }
    expect(trails()).toHaveLength(2);
    for (const recs of trails()) {
      expect(recs.map((r) => r.kind)).toEqual(["tool_call", "tool_result", "task_result"]);
      const rep = await verifyTrail(recs, peers);
      expect(rep.ok && rep.sealed).toBe(true);
    }
    expect(statSync(join(dir, readdirSync(dir)[0])).mode & 0o077).toBe(0);
  });

  it("pairs results that arrive out of order", async () => {
    const { on, trails } = load();
    await Promise.all([on.tool_call(call("a")), on.tool_call(call("b", { parentToolCallId: "p" }))]);
    await on.tool_execution_end(end("b"));
    await on.tool_execution_end(end("a"));
    await on.session_shutdown({});
    expect((await verifyTrail(trails()[0], peers)).ok).toBe(true);
  });

  it("an API key that cannot work only blocks calls that need a stamp", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const o = { apiKey: "vn_live_SECRET\nX", fetch: cloud(true) };
    expect(await load(o).on.tool_call(call("a"))).toBeUndefined();
    expect(String(warn.mock.calls[0])).toContain("without stamping");
    expect(String(warn.mock.calls)).not.toContain("SECRET");
    warn.mockRestore();
    const out = await load({ ...o, stamp: "required" }).on.tool_call(call("a"));
    expect(out.block).toBe(true);
    expect(out.reason).not.toContain("SECRET");
  });

  it("blocks a call whose required stamp is refused, and lets a stamped one through", async () => {
    const no = load({ apiKey: "k", stamp: "required", fetch: cloud(false) });
    const out = await no.on.tool_call(call("a"));
    expect(out.block).toBe(true);
    expect(out.reason).toContain("could not sign this call");
    await no.on.tool_execution_end(end("a", true));
    const yes = load({ apiKey: "k", stamp: "required", fetch: cloud(true) });
    expect(await yes.on.tool_call(call("a"))).toBeUndefined();
  });

  it("blocks when a stamp is required and there is no Cloud key, and when the trail cannot be written", async () => {
    expect((await load({ stamp: "required" }).on.tool_call(call("a"))).block).toBe(true);
    expect((await load({ dir: "/dev/null/nope" }).on.tool_call(call("a"))).block).toBe(true);
  });

  it("blocks calls while a stamped record cannot be saved, then writes the missing ones", async () => {
    const { on, dir, trails } = load({ apiKey: "k", fetch: cloud(true) });
    const settle = () => new Promise((r) => setTimeout(r, 50));
    expect(await on.tool_call(call("a"))).toBeUndefined();
    await settle();
    renameSync(dir, `${dir}-gone`);
    await on.tool_execution_end(end("a"));
    await settle();
    expect((await on.tool_call(call("b"))).block).toBe(true);
    renameSync(`${dir}-gone`, dir);
    expect(await on.tool_call(call("c"))).toBeUndefined();
    await on.tool_execution_end(end("c"));
    await on.session_shutdown({});
    const recs = trails()[0];
    expect(recs.map((r) => r.kind)).toEqual(["tool_call", "tool_result", "tool_call", "tool_result", "task_result"]);
    expect((await verifyTrail(recs, peers)).problems).toEqual([]);
  });

  it("blocks a stamped call whose own record cannot be saved, and closes without throwing", async () => {
    const { on, dir } = load({ apiKey: "k", fetch: cloud(true) });
    expect(await on.tool_call(call("a"))).toBeUndefined();
    await new Promise((r) => setTimeout(r, 50));
    renameSync(dir, `${dir}-gone`);
    expect((await on.tool_call(call("b"))).block).toBe(true);
    const said: string[] = [];
    await on.session_shutdown({}, { ui: { notify: (m: string) => said.push(m) } });
    expect(said[0]).toContain("could not save");
  });

  it("runs calls while VERNOT Cloud cannot be reached, unless a stamp is required", async () => {
    const fetch = (async () => { throw new Error("offline"); }) as typeof globalThis.fetch;
    expect(await load({ apiKey: "k", fetch }).on.tool_call(call("a"))).toBeUndefined();
    expect((await load({ apiKey: "k", stamp: "required", fetch }).on.tool_call(call("a"))).block).toBe(true);
  });

  it("removes a half written line before it tries again", () => {
    const file = new TrailFile(), rec = (n: number) => ({ seq: n }) as any;
    file.path = join(mkdtempSync(join(tmpdir(), "pi-")), "t.jsonl");
    file.add(rec(0));
    let fail = true;
    file.append = (path, data, opts) => { if (!fail) return appendFileSync(path, data, opts); appendFileSync(path, data.slice(0, 4)); throw new Error("disk full"); };
    file.add(rec(1));
    expect(() => file.flush()).toThrow("disk full");
    fail = false;
    file.add(rec(2));
    expect(readFileSync(file.path, "utf8").trim().split("\n").map((l) => JSON.parse(l).seq)).toEqual([0, 1, 2]);
  });

  it("/vernot reports the trail", async () => {
    const { on, commands } = load();
    const said: string[] = [];
    const ctx = { ui: { notify: (m: string) => said.push(m) } };
    await commands.vernot.handler("", ctx);
    await on.tool_call(call("a"));
    await commands.vernot.handler("", ctx);
    expect(said[0]).toContain("no tool call");
    expect(said[1]).toContain("chain checks out");
  });
});
