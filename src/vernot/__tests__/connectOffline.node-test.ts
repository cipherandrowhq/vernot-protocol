// @reads none (only files it makes itself)
/** connect() without Cloud, on a real disk: what the agent tried is signed and kept, and the next run sends it. */
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { formatSecret } from "../askWire";
import { atTheTop, connect, type ConnectOptions } from "../connect";
import { createIdentity, publicRecord } from "../sdk";
import { redactTrail, verifyTrail } from "../trail";
import { loadTrail } from "../trailFile";

const SEED = new Uint8Array(32).fill(7), API_KEY = `vn_test_${"k".repeat(43)}`, KEY = formatSecret("guest-desk", API_KEY, SEED), home = process.cwd();
const go = { answer: { do: "go" }, ruled: true, ready: 0 };
let said: string[], waiting: (string | null)[];
/** `net`: down, slow down (429) or up. Counts the receipts that got through. */
function cloud(net: { is: "down" | "full" | "up" }) {
  const got = { stamps: 0 };
  return { got, fetch: (async (url: string, init: RequestInit) => {
    if (net.is === "down") throw new TypeError("fetch failed");
    if (String(url).endsWith("/agent/calls")) return Response.json(JSON.parse(String(init.body)).op === "call" ? go : { ready: 0 });
    waiting.push(new Headers(init.headers).get("vernot-waiting"));
    if (net.is === "full") return Response.json({ error: "stamp_rate_limited" }, { status: 429, headers: { "Retry-After": "30" } });
    got.stamps++; return Response.json({ stamped: true, receipt: { id: `r${got.stamps}` } });
  }) as unknown as typeof fetch };
}
function agent(c: { fetch: typeof fetch }, o: ConnectOptions = {}) {
  return atTheTop(() => {
    const done: unknown[] = [], v = connect({ env: { VERNOT_KEY: KEY }, fetch: c.fetch, ...o });
    return { v, done, refund: v.tool("refund", async (a: { guest: string; amount: number }) => { done.push(a); return `paid ${a.guest}`; }, { amount: "amount" }) };
  });
}
/** The next run of the program, a minute later. */
async function laterRun(c: { fetch: typeof fetch }) {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
  try { const b = agent(c); await b.refund({ guest: "bob", amount: 1 }); await b.v.flush(); return b; } finally { vi.useRealTimers(); }
}
const files = () => (existsSync("trails") ? readdirSync("trails").filter((f) => f.endsWith(".jsonl")) : []);
const all = (dir: string): string => readdirSync(dir, { withFileTypes: true }).map((f) => (f.isDirectory() ? all(join(dir, f.name)) : readFileSync(join(dir, f.name), "utf8"))).join("\n");

beforeEach(() => { process.chdir(mkdtempSync(join(tmpdir(), "offline-"))); said = []; waiting = []; vi.spyOn(console, "error").mockImplementation((...a) => void said.push(a.join(" "))); });
afterEach(() => { process.chdir(home); vi.restoreAllMocks(); });

it("with no internet the tool does not run, the try is signed here, and the next run sends its receipts", async () => {
  const net = { is: "down" as "down" | "up" }, c = cloud(net), a = agent(c);
  expect(await a.refund({ guest: "ann", amount: 5 })).toMatch(/^NOT DONE\. The rules/);
  await a.v.flush(300);
  expect(a.done).toEqual([]);
  const file = join("trails", files()[0]);
  expect(loadTrail(file).map((r) => [r.kind, r.stamp?.status])).toEqual([["tool_call", "pending"], ["tool_result", "pending"]]);
  expect(said.join("\n")).toContain("2 receipts are not sent yet. They wait in trails/unsent, and the next run sends them.");
  expect(readFileSync("trails/.gitignore", "utf8")).toBe("*\n");
  expect(all("trails/unsent")).not.toMatch(/ann|vn_test_/);

  net.is = "up"; const b = await laterRun(c);
  expect(b.done).toHaveLength(1); expect(c.got.stamps).toBe(4);
  expect(loadTrail(file).map((r) => r.stamp?.status)).toEqual(["stamped", "stamped"]);
});

it("receipts refused for speed are kept, say how many wait, and go out on the next run", async () => {
  const net = { is: "full" as "full" | "up" }, c = cloud(net), a = agent(c);
  await a.refund({ guest: "ann", amount: 5 }); await a.v.flush(300);
  expect(a.done).toHaveLength(1); expect(c.got.stamps).toBe(0); expect(said.join("\n")).toContain("not sent yet");
  expect(waiting.some((x) => /^\d+;disk$/.test(x ?? ""))).toBe(true);
  net.is = "up"; await laterRun(c);
  expect(c.got.stamps).toBe(4);
});

it("without a key the try is noted in a file of its own, with nothing of the call when details may be taken out", async () => {
  const c = cloud({ is: "up" }), a = agent(c, { env: {} });
  expect(await a.refund({ guest: "Ann Example", amount: 5 })).toMatch(/^NOT DONE\. This agent is not fully set up/);
  const line = JSON.parse(readFileSync("trails/not-signed.log", "utf8"));
  expect(line).toMatchObject({ tool: "refund", ran: false, arguments: { guest: "Ann Example", amount: 5 }, note: "Not signed: this program had no working key." });
  if (process.platform !== "win32") expect(statSync("trails/not-signed.log").mode & 0o77).toBe(0);
  await agent(c, { env: {}, redactable: true }).refund({ guest: "bob", amount: 5 });
  expect(readFileSync("trails/not-signed.log", "utf8")).not.toContain("bob");
});

it("redactable: a guest's details can be taken out of the file, and the record still checks out", async () => {
  const a = agent(cloud({ is: "up" }), { redactable: true }); await a.refund({ guest: "Ann Example", amount: 5 }); await a.v.flush();
  const records = loadTrail(join("trails", files()[0])); expect(JSON.stringify(records)).toContain("Ann Example");
  const clean = redactTrail(records); expect(JSON.stringify(clean)).not.toContain("Ann Example");
  expect((await verifyTrail(clean, [publicRecord(await createIdentity({ seed: SEED }))])).ok).toBe(true);
});

it("keeps nothing on a host that loses its disk, or where the program saves its own records", async () => {
  const c = cloud({ is: "down" }), a = agent(c, { save: () => {} }); await a.refund({ guest: "ann", amount: 5 }); await a.v.flush(200);
  expect(existsSync("trails")).toBe(false); expect(said.join("\n")).toContain("lost if this program ends now");
});
