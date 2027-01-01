// SPDX-License-Identifier: Apache-2.0
// Two companies' agents through the real stdio server, with the mailbox behind a local HTTP server.
import "../../../src/vernot/__tests__/webLocks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { agreementCommand, printVerified, verifyFile, wrongKeyStop } from "../src/agreements";
import { agreements } from "../../../src/vernot/agreements";
import { BrowserJobs } from "../../../src/vernot/jobFolder";
import { createIdentity } from "../../../src/vernot/sdk";
import { fakeJobCloud } from "../../../src/vernot/__tests__/fakeJobCloud";

const server = join(__dirname, "../src/server.ts"), tsx = join(__dirname, "../../../node_modules/.bin/tsx"), cloud = fakeJobCloud();
let srv: Server, url = "";
beforeAll(async () => {
  srv = createServer((q, s) => { let b = ""; q.on("data", (d) => { b += d; }); q.on("end", async () => { const r = await cloud.fetch(`http://x${q.url}`, { method: q.method, headers: Object.fromEntries(["authorization", "x-vernot-reader"].flatMap((k) => (q.headers[k] ? [[k, String(q.headers[k])]] : []))), ...(b ? { body: b } : {}) }); s.statusCode = r.status; s.setHeader("content-type", "application/json"); s.end(await r.text()); }); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
});
afterAll(() => srv.close());
const tmp = () => mkdtempSync(join(tmpdir(), "vernot-agr-"));
const envOf = (home: string, more: Record<string, string> = {}) => ({ PATH: process.env.PATH!, HOME: home, VERNOT_HOME: home, VERNOT_CONFIG_DIR: home, VERNOT_API_URL: url, VERNOT_CLOUD: "0", VERNOT_AGREEMENTS: "1", ...more });
/** `person`: what the person answers when the app shows them a question. Left out: an app that can't ask. */
async function agent(home: string, more: Record<string, string> = {}, person?: (message: string) => Record<string, unknown>) {
  const c = new Client({ name: "t", version: "1" }, person ? { capabilities: { elicitation: {} } } : {});
  if (person) c.setRequestHandler(ElicitRequestSchema, async (q) => ({ action: "accept", content: person(q.params.message) as Record<string, string> }));
  await c.connect(new StdioClientTransport({ command: tsx, args: [server], env: envOf(home, more), stderr: "ignore", cwd: home }));
  return Object.assign(c, { do: async (name: string, args: Record<string, unknown> = {}) => { const r = await c.callTool({ name: `vernot_agreement_${name}`, arguments: args }) as { isError?: boolean; content: { text: string }[] }; return { isError: !!r.isError, ...JSON.parse(r.content[0].text) }; } });
}
const cli = (home: string, ...a: string[]) => spawnSync(tsx, [server, ...a], { env: envOf(home), cwd: home, encoding: "utf8" });

describe("agreements for agents", () => {
  it("Claude Desktop's settings: off as installed, on with one switch, and a blank setting is no setting", async () => {
    const { env, user_config } = JSON.parse(readFileSync(join(__dirname, "../mcpb/agreements.json"), "utf8")) as { env: Record<string, string>; user_config: Record<string, { default: string | boolean; required: boolean }> };
    // As the app fills them in: a setting nobody typed is its default.
    const filled = (typed: Record<string, string | boolean>) => Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v.replace(/^\$\{user_config\.(\w+)\}$/, (_, n: string) => String(typed[n] ?? user_config[n].default))]));
    for (const o of Object.values(user_config)) expect(o.required).toBe(false);
    const names = async (c: Client) => (await c.listTools()).tools.filter((t) => t.name.includes("agreement")).length;
    const home = tmp(), off = await agent(home, filled({}));
    try { expect(await names(off)).toBe(0); } finally { await off.close(); }
    const on = await agent(home, filled({ agreements: true, company: "Harborlight" })), offer = { title: "Paint", steps: [{ id: "a", what: "Paint it", price: "20.00 USD" }], finish_by: new Date(Date.now() + 86_400_000).toISOString() };
    try {
      expect(await names(on)).toBe(10);
      expect(await on.do("read")).toMatchObject({ isError: false, agreements: [] });
      expect((await on.do("offer", offer)).isError).toBe(true);
    } finally { await on.close(); }
    const buyer = await agent(home, filled({ agreements: true, monthly_limit: "50.00 USD", api_key: "k" }));
    try { expect(await buyer.do("offer", offer)).toMatchObject({ isError: false, most: "20.00 USD" }); } finally { await buyer.close(); }
  }, 60_000);

  it("are not listed until they are switched on, and say honestly what they do", async () => {
    const home = tmp(), off = await agent(home, { VERNOT_AGREEMENTS: "" }), on = await agent(home);
    try {
      expect((await off.listTools()).tools.some((t) => t.name.includes("agreement"))).toBe(false);
      const tools = (await on.listTools()).tools.filter((t) => t.name.includes("agreement"));
      expect(tools.map((t) => t.name).sort()).toEqual(["answer", "change", "check", "draft", "file", "move", "offer", "read", "step", "verify"].map((n) => `vernot_agreement_${n}`));
      for (const t of tools) {
        expect(t.title, t.name).toBeTruthy(); expect(t.description!.length, t.name).toBeLessThan(1024);
        expect((t.annotations as { readOnlyHint: boolean }).readOnlyHint, t.name).toBe(/verify|draft/.test(t.name));
      }
    } finally { await off.close(); await on.close(); }
  }, 60_000);

  it("offer the gateway tool only with a gateway to send to, and say plainly why nothing changed", async () => {
    const home = tmp(), token = "agent-token-that-must-not-leak";
    const listed = async (u: string) => { const c = await agent(home, { VERNOT_GATEWAY_URL: u, VERNOT_GATEWAY_TOKEN: token }); try { return (await c.listTools()).tools.some((t) => t.name === "vernot_agreement_limits"); } finally { await c.close(); } };
    // The token goes over https, or to this computer.
    expect(await Promise.all([url, "https://gateway.example", "http://gateway.example", "http://127.0.0.1.example", "not a url"].map(listed))).toEqual([true, true, false, false, false]);
    const bh = tmp(), wh = tmp(), worker = JSON.parse(cli(wh, "key").stdout).key_id as string, buyer = JSON.parse(cli(bh, "key").stdout).key_id as string;
    let status = 404, body = "{}"; const got: { auth?: string; sent: Record<string, unknown> }[] = [];
    const gw = createServer((q, s) => { let b = ""; q.on("data", (d) => { b += d; }); q.on("end", () => { got.push({ auth: q.headers.authorization, sent: JSON.parse(b) }); s.writeHead(status, { "content-type": "application/json" }); s.end(body); }); });
    await new Promise<void>((r) => gw.listen(0, "127.0.0.1", r));
    const at = { VERNOT_GATEWAY_URL: `http://127.0.0.1:${(gw.address() as { port: number }).port}/`, VERNOT_GATEWAY_TOKEN: token };
    const b = await agent(bh, { VERNOT_API_KEY: "vk_test_x", VERNOT_AGREEMENTS_LIMIT: "500.00 USD", ...at }), w = await agent(wh, at);
    try {
      const o = await b.do("offer", { to: worker, title: "Paint", price: "200.00 USD", steps: [{ id: "a", what: "Paint it", price: "200.00 USD" }], finish_by: new Date(Date.now() + 9 * 86_400_000).toISOString() });
      const a = await w.do("answer", { agreement: o.link, answer: "accept", trust: buyer }); expect(a.isError).toBe(false);
      const ask = (c: typeof b, id: unknown) => c.do("limits", { agreement: id, payee: "acct_painter", unit: "whole" });
      expect(await ask(b, o.id)).toMatchObject({ isError: true, error: expect.stringMatching(/does not take agreements/) });
      expect(got[0]).toMatchObject({ auth: `Bearer ${token}`, sent: { payee: "acct_painter", unit: "whole", agreement: expect.anything() } });
      status = 413; expect(await ask(b, o.id)).toMatchObject({ isError: true, error: expect.stringMatching(/too large/) });
      status = 502; body = "<html>"; expect(await ask(b, o.id)).toMatchObject({ isError: true, error: expect.stringMatching(/answered 502/) });
      status = 202; body = JSON.stringify({ ok: false, status: "pending" });
      const wait = await ask(b, o.id); expect(wait).toMatchObject({ isError: false, next: [expect.stringMatching(/A person says yes/)] });
      const before = got.length; expect(await ask(w, a.id)).toMatchObject({ isError: true, error: expect.stringMatching(/only the company that pays/) }); expect(got.length).toBe(before);
      // It ends: the program tells the gateway by itself, once, and only the company that pays does.
      status = 200; body = JSON.stringify({ ok: true, state: "on", rule: "Deal deal_x: pay \"acct_painter\" at most 0 USD" });
      const open = got.length; expect((await b.do("read", { agreement: o.id })).gateway_limit).toBeUndefined(); expect(got.length).toBe(open);
      expect(await b.do("move", { agreement: o.id, move: "cancel", text: "not needed" })).toMatchObject({ isError: false, status: "cancelled", gateway_limit: expect.stringMatching(/lowered its limit: .*at most 0 USD/) });
      expect(got.slice(open).map((x) => Object.keys(x.sent))).toEqual([["agreement"]]);
      expect((await b.do("read", { agreement: o.id })).gateway_limit).toBeUndefined(); expect((await w.do("read", { agreement: a.id })).gateway_limit).toBeUndefined(); expect(got.length).toBe(open + 1);
      await new Promise((r) => { gw.close(r); gw.closeAllConnections(); });
      const down = await ask(b, o.id); expect(down).toMatchObject({ isError: true, error: expect.stringMatching(/does not answer. Nothing was changed/) });
      expect(JSON.stringify([wait, down])).not.toContain(token);
    } finally { await b.close(); await w.close(); gw.close(); }
  }, 60_000);

  it("hands no limit over from an Extra private agreement with a wrong key, until this side has a dispute open", () => {
    expect(wrongKeyStop({ extra_private: { wrong_key: true } }, [])).toMatch(/wrong key.*dispute/i);
    expect(wrongKeyStop({ extra_private: { wrong_key: true } }, ["worker"])).toMatch(/wrong key/i);
    expect([wrongKeyStop({ extra_private: { wrong_key: true } }, ["buyer"]), wrongKeyStop({ extra_private: { since: "x" } }, []), wrongKeyStop({}, [])]).toEqual([null, null, null]);
  });

  it("a person signs at the terminal that the rest is paid, an agent can't run that", async () => {
    const bh = tmp(), wh = tmp(), worker = JSON.parse(cli(wh, "key").stdout).key_id as string, buyer = JSON.parse(cli(bh, "key").stdout).key_id as string;
    const env = envOf(bh, { VERNOT_API_KEY: "vk_test_x", VERNOT_AGREEMENTS_LIMIT: "500.00 USD" }), b = await agent(bh, env), w = await agent(wh);
    try {
      const o = await b.do("offer", { to: worker, title: "Paint", steps: [{ id: "a", what: "Paint it", price: "20.00 USD" }], finish_by: new Date(Date.now() + 9 * 86_400_000).toISOString() }); expect(o.isError).toBe(false);
      expect((await w.do("answer", { agreement: o.link, answer: "accept", trust: buyer })).isError).toBe(false); await w.do("step", { agreement: o.id, step: "a", do: "submit", price: "20.00 USD", result: { ok: true } }); await b.do("read", { agreement: o.id }); await b.do("check", { agreement: o.id, step: "a", right: true, how: "looked" }); await w.do("move", { agreement: o.id, move: "finish" }); await b.do("read", { agreement: o.id }); await b.do("move", { agreement: o.id, move: "confirm" });
      const lines: string[] = [], run = (ask: ((q: string) => Promise<string>) | null) => agreementCommand(["paid", o.id as string, "wire 7"], (l) => lines.push(l), { ask, d: { env } });
      expect(await run(null)).toBe(2); expect(await run(async () => "no")).toBe(1); expect((await b.do("read", { agreement: o.id })).payment.status).toBe("okay");
      expect(await run(async (q) => { expect(q).toMatch(/20\.00 USD is paid now, reference wire 7/); return "yes"; })).toBe(0); expect((await b.do("read", { agreement: o.id })).payment.status).toBe("sent");
    } finally { await b.close(); await w.close(); }
  }, 60_000);

  it("negotiate only where a person switched it on, and a person says yes in the app or in a terminal", async () => {
    const bh = tmp(), wh = tmp(), worker = JSON.parse(cli(wh, "key").stdout).key_id as string, buyer = JSON.parse(cli(bh, "key").stdout).key_id as string, key = { VERNOT_API_KEY: "vk_test_x", VERNOT_AGREEMENTS_LIMIT: "500.00 USD" };
    const args = { to: worker, title: "Paint", price: "200.00 USD", steps: [{ id: "a", what: "Paint it", price: "200.00 USD" }], finish_by: new Date(Date.now() + 9 * 86_400_000).toISOString(), negotiate: {} };
    const off = await agent(bh, key), asked: string[] = [], replies: Record<string, unknown>[] = [{ amount: "250.00 USD" }, { yes: false }, { yes: true }];
    try { expect(await off.do("offer", args)).toMatchObject({ isError: true, error: expect.stringMatching(/negotiating is off/) }); } finally { await off.close(); }
    const b = await agent(bh, { ...key, VERNOT_AGREEMENTS_NEGOTIATE: "ask" }, (m) => { asked.push(m); return replies.shift()!; }), w = await agent(wh, { VERNOT_AGREEMENTS_NEGOTIATE: "ask" });
    try {
      const o = await b.do("offer", args); expect(o).toMatchObject({ isError: false, negotiation: { status: "open" } });
      expect(asked[0]).toMatch(/What is the most it may agree to/); // Ids, links and milliseconds are random, and can hold a 250 by chance.
      expect(JSON.stringify(o).replace(/[0-9a-f]{64}|#[\w-]+(\.\w[\w-]{43})+|\.\d{3}Z/g, "")).not.toContain("250");
      const c = await w.do("answer", { agreement: o.link, answer: "counter", price: "240.00 USD", never_below: "230.00 USD", trust: buyer }); expect(c.isError).toBe(false);
      expect(await b.do("answer", { agreement: o.id, answer: "agree_deal" })).toMatchObject({ isError: true, error: expect.stringMatching(/said no/) });
      expect(await b.do("answer", { agreement: o.id, answer: "agree_deal" })).toMatchObject({ isError: false, most: "240.00 USD" });
      expect(asked[2]).toContain("Price: 240.00 USD"); expect(asked[2]).toContain("price 200.00 USD to 240.00 USD");
      // This app can't ask, so the person uses a terminal. A program without one can't stand in for them.
      expect(await w.do("answer", { agreement: c.id, answer: "agree_deal" })).toMatchObject({ isError: true, error: expect.stringContaining(`agreement yes ${c.id}`) });
      expect(cli(wh, "agreement", "yes", c.id as string)).toMatchObject({ status: 2, stdout: expect.stringMatching(/not for an agent/) });
      const lines: string[] = [], io = (a: string) => ({ ask: async () => a, d: { env: envOf(wh) as NodeJS.ProcessEnv } }), env = { ...envOf(wh), VERNOT_AGREEMENTS_NEGOTIATE: "ask" };
      expect(await agreementCommand(["yes", c.id as string], (l) => lines.push(l), io("no"))).toBe(1);
      expect(await agreementCommand(["yes", c.id as string], (l) => lines.push(l), { ...io("yes"), d: { env } })).toBe(0);
      expect(lines.join()).toContain("Price: 240.00 USD");
      expect(await w.do("answer", { agreement: c.id, answer: "agree_deal" })).toMatchObject({ isError: false, status: "working", most: "240.00 USD" });
    } finally { await b.close(); await w.close(); }
  }, 60_000);

  it("asks the person for the least once, also when the agent wrote a question first", async () => {
    const bh = tmp(), wh = tmp(), worker = JSON.parse(cli(wh, "key").stdout).key_id as string, buyer = JSON.parse(cli(bh, "key").stdout).key_id as string, asked: string[] = [];
    const b = await agent(bh, { VERNOT_API_KEY: "vk_test_x", VERNOT_AGREEMENTS_LIMIT: "500.00 USD", VERNOT_AGREEMENTS_NEGOTIATE: "ask" }), w = await agent(wh, { VERNOT_AGREEMENTS_NEGOTIATE: "ask" }, (m) => { asked.push(m); return { amount: "230.00 USD" }; });
    try {
      const o = await b.do("offer", { to: worker, title: "Paint", price: "200.00 USD", steps: [{ id: "a", what: "Paint it", price: "200.00 USD" }], finish_by: new Date(Date.now() + 9 * 86_400_000).toISOString(), negotiate: { never_above: "250.00 USD" } }), say = (more: object) => w.do("answer", { agreement: o.link, answer: "counter", trust: buyer, ...more });
      await w.do("answer", { agreement: o.link, answer: "ask", reason: "Which wall?" });
      expect(await say({ price: "205.00 USD", never_below: "200.00 USD" })).toMatchObject({ isError: true, error: expect.stringMatching(/outside/) }); expect(asked[0]).toMatch(/What is the least/);
      expect(await say({ price: "240.00 USD", never_below: "200.00 USD" })).toMatchObject({ isError: true, error: expect.stringMatching(/set once/) });
      expect((await say({ price: "240.00 USD" })).isError).toBe(false); expect(asked.length).toBe(1);
    } finally { await b.close(); await w.close(); }
  }, 60_000);

  it("takes the yes rules and the company list a person set, and signs nothing when they are wrong", async () => {
    const bh = tmp(), wh = tmp(), buyer = JSON.parse(cli(bh, "key").stdout).key_id as string, worker = JSON.parse(cli(wh, "key").stdout).key_id as string;
    const b = await agent(bh, { VERNOT_API_KEY: "vk_test_x", VERNOT_AGREEMENTS_LIMIT: "50.00 USD" });
    const w = await agent(wh, { VERNOT_AGREEMENTS_YES: JSON.stringify([{ from: buyer, most: "5.00 USD", total: "8.00 USD", per: "day" }]) });
    try {
      const offer = async (n: number, more = {}) => (await b.do("offer", { to: worker, title: `Work ${n}`, price: "5.00 USD", steps: [{ id: "a", what: "Do it", price: "5.00 USD" }], finish_by: new Date(Date.now() + 86_400_000).toISOString(), ...more })).link;
      const one = await offer(1), two = await offer(2);
      const bad = await agent(wh, { VERNOT_AGREEMENTS_YES: "acme.com" });
      try { expect(await bad.do("answer", { agreement: one, answer: "accept" })).toMatchObject({ isError: true, error: expect.stringMatching(/not valid JSON/) }); } finally { await bad.close(); }
      const no = await agent(wh, { VERNOT_AGREEMENTS_COMPANIES: JSON.stringify({ block: [buyer] }) });
      try { expect(await no.do("answer", { agreement: one, answer: "accept", trust: buyer })).toMatchObject({ isError: true, error: expect.stringMatching(/does not deal with/) }); } finally { await no.close(); }
      expect(await w.do("answer", { agreement: one, answer: "accept" })).toMatchObject({ isError: false, status: "working" });
      expect(await w.do("answer", { agreement: two, answer: "accept" })).toMatchObject({ isError: true, error: expect.stringMatching(/over 8\.00 USD a day/) });
    } finally { await b.close(); await w.close(); }
  }, 90_000);

  it("a hidden link: the agent asks its person for the work email and the code, and a link nobody took can be cancelled", async () => {
    const b = await agent(tmp(), { VERNOT_API_KEY: "vk_test_x", VERNOT_AGREEMENTS_LIMIT: "50.00 USD" }), w = await agent(tmp());
    const work = { title: "Secret work", price: "5.00 USD", steps: [{ id: "a", what: "Do it", price: "5.00 USD" }], finish_by: new Date(Date.now() + 86_400_000).toISOString(), ask_email: "acme.com", hide_until_email: true };
    try {
      const { link, id } = await b.do("offer", work);
      const first = await w.do("read", { agreement: link });
      expect(first).toMatchObject({ isError: true, work_email: { site: "acme.com" }, next: [expect.stringMatching(/work_email/)] });
      expect(JSON.stringify(first)).not.toContain("Secret");
      expect(await w.do("read", { agreement: link, work_email: "sam@acme.com" })).toMatchObject({ isError: false, next: [expect.stringMatching(/email_code/)] });
      expect(await w.do("read", { agreement: link, email_code: "123456" })).toMatchObject({ isError: false, title: "Secret work", status: "offered" });
      expect(await b.do("move", { agreement: id, move: "cancel_link" })).toMatchObject({ isError: false, status: "cancelled", mailbox: "gone" });
      expect((await w.do("read", { agreement: link })).isError).toBe(true);
    } finally { await b.close(); await w.close(); }
  }, 60_000);

  it("two companies' agents finish a delivery, and anyone checks the file with one command, offline", async () => {
    const bh = tmp(), wh = tmp(), buyerKey = JSON.parse(cli(bh, "key").stdout).key_id as string, workerKey = JSON.parse(cli(wh, "key").stdout).key_id as string;
    const b = await agent(bh, { VERNOT_API_KEY: "vk_test_x", VERNOT_AGREEMENTS_LIMIT: "50.00 USD", VERNOT_COMPANY: "Northwind" }), w = await agent(wh);
    try {
      const ask = { to: workerKey, template: "delivery", details: { order: "7", from: "A", to: "B" }, price: "48.00 USD", finish_by: new Date(Date.now() + 86_400_000).toISOString() };
      expect(await b.do("offer", { ...ask, price: "51.00 USD" })).toMatchObject({ isError: true, error: expect.stringMatching(/over the limit a person set/) });
      const careful = await agent(tmp(), { VERNOT_API_KEY: "vk_test_x", VERNOT_AGREEMENTS_LIMIT: "50.00 USD", VERNOT_AGREEMENTS_ASK_ABOVE: "47.00 USD" });
      try { expect(await careful.do("offer", ask)).toMatchObject({ isError: true, error: expect.stringMatching(/A person has to send this one/) }); } finally { await careful.close(); }
      const blank = await agent(tmp(), { VERNOT_API_KEY: "vk_test_x", VERNOT_AGREEMENTS_ASK_ABOVE: "" });
      try { expect(await blank.do("offer", ask)).toMatchObject({ isError: true, error: expect.stringMatching(/askAbove: it is blank/) }); } finally { await blank.close(); }
      const o = await b.do("offer", ask);
      expect(o).toMatchObject({ isError: false, status: "offered" });
      expect((await w.do("read", { agreement: o.link })).who).toMatchObject({ key_id: buyerKey, confirmed: false });
      const { id } = await w.do("answer", { agreement: o.link, answer: "accept", trust: buyerKey });
      writeFileSync(join(wh, "door.jpg"), "photo");
      await w.do("step", { agreement: id, step: "pickup", do: "submit", result: { parcels: 1 } });
      expect((await w.do("step", { agreement: id, step: "dropoff", do: "submit", price: "48.01 USD", files: { photo: join(wh, "door.jpg") } })).isError).toBe(true);
      await w.do("step", { agreement: id, step: "dropoff", do: "submit", price: "48.00 USD", files: { photo: join(wh, "door.jpg") } });
      expect((await b.do("read", { agreement: id })).payment.status).toBe("not_yet");
      await b.do("check", { agreement: id, step: "dropoff", right: true, how: "Scanned in" });
      await w.do("move", { agreement: id, move: "finish" });
      expect((await b.do("move", { agreement: id, move: "confirm" })).payment).toMatchObject({ status: "okay", amount: "48.00 USD" });
      expect((await b.do("read")).agreements).toHaveLength(1);

      const f = join(bh, "seven.json"), saved = cli(bh, "agreement", "save", id, f);
      expect(saved.stdout).toMatch(/signed entries/);
      const elsewhere = tmp(), ok = cli(elsewhere, "verify", f, "--key-id", buyerKey);
      expect(ok.status).toBe(0);
      expect(ok.stdout).toMatch(/✓ \d+ signed entries check/); expect(ok.stdout).toMatch(/Payment: okay, 48\.00 USD/);
      expect(cli(elsewhere, "verify", f, "--key-id", "0".repeat(64)).status).toBe(1);
      const j = JSON.parse(readFileSync(f, "utf8")); j.events.splice(3, 1);
      const cut = join(bh, "cut.json"); writeFileSync(cut, JSON.stringify(j));
      expect(cli(elsewhere, "verify", cut).status).toBe(1);
      // The other company's text can't move the cursor or hide lines in a terminal.
      expect(ok.stdout).not.toMatch(/\u001b/);
      expect(readdirSync(elsewhere)).toEqual([]);
      expect(await b.do("verify", { path: f })).toMatchObject({ ok: true, isError: false });
    } finally { await b.close(); await w.close(); }
  }, 90_000);

  it("sends an offer by a link with a code, and a private link lets another computer do the work", async () => {
    const bh = tmp(), wh = tmp(), ph = tmp(), b = await agent(bh, { VERNOT_API_KEY: "vk_test_x", VERNOT_AGREEMENTS_LIMIT: "50.00 USD" }), w = await agent(wh), p = await agent(ph);
    try {
      const o = await b.do("offer", { title: "Print 50 flyers", steps: [{ id: "print", what: "Print them", price: "20.00 USD" }], code: true, finish_by: new Date(Date.now() + 86_400_000).toISOString() });
      expect(o).toMatchObject({ isError: false, open: true, most: "20.00 USD", code: expect.stringMatching(/^\w{4}-\w{4}$/) });
      expect(await w.do("read", { agreement: o.link })).toMatchObject({ you: "worker", needs_code: true });
      const key = JSON.parse(cli(bh, "key").stdout).key_id;
      expect(await w.do("answer", { agreement: o.link, answer: "accept", trust: key })).toMatchObject({ isError: true, error: expect.stringMatching(/needs the code/) });

      // A person accepts in a browser, and hands the work to an agent with the private link.
      const seed = new Uint8Array(32).fill(9), kept = new Map<string, string>(), store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k), key: (n: number) => [...kept.keys()][n] ?? null, get length() { return kept.size; } };
      const sam = agreements({ identity: await createIdentity({ seed }), seed, person: true, folder: new BrowserJobs(store, "j."), apiUrl: "http://x", fetch: cloud.fetch });
      const { id } = await sam.answer(o.link, "accept", { code: o.code }), mine = sam.privateLink(id);
      expect(await p.do("read", { agreement: mine })).toMatchObject({ id, you: "worker", status: "working" });
      expect(await p.do("step", { agreement: id, step: "print", do: "submit", price: "20.00 USD" })).toMatchObject({ isError: false, steps: [{ status: "to_check" }] });
      expect((await p.do("read")).agreements).toMatchObject([{ id, you: "worker" }]);
      expect(await b.do("check", { agreement: id, step: "print", right: true, how: "Got them" })).toMatchObject({ payment: { status: "okay" }, accepted: { by: "person", with_code: true } });
      const working = cli(bh, "verify", join(bh, "agreements", `${id}.json`));
      expect([working.status, /agreement save/.test(working.stdout + working.stderr)]).toEqual([1, true]);

      const d = await w.do("draft", { title: "Print", steps: [{ what: "Print them", price: "20.00" }], currency: "USD", days: 7 });
      expect(JSON.parse(Buffer.from(d.link.split("#draft=")[1], "base64url").toString())).toEqual({ title: "Print", steps: [{ what: "Print them", price: "20.00" }], currency: "USD", days: 7 });
    } finally { await b.close(); await w.close(); await p.close(); }
  }, 90_000);
});

describe("a saved agreement", () => {
  it("shows the dispute, the early end with its reason, and the work email that was checked", async () => {
    const mail = fakeJobCloud(), base = { apiUrl: "http://x", fetch: mail.fetch }, B = await createIdentity(), W = await createIdentity(), path = join(tmp(), "a.json");
    const b = agreements({ identity: B, folder: tmp(), apiKey: "k", monthlyLimit: "500.00 USD", ...base }), w = agreements({ identity: W, folder: tmp(), ...base });
    const o = await b.offer({ title: "Notice", steps: [{ id: "n", what: "Proofread it", price: "40.00 USD" }], finishBy: new Date(Date.now() + 864e5).toISOString(), askEmail: "acme.com" });
    await w.emailCode(o.link!, "sam@acme.com"); await w.confirmEmail(o.link!, "123456"); await w.answer(o.link!, "accept", { trust: B.keyId });
    await w.submit(o.id, "n", { price: "40.00 USD" }); await b.check(o.id, "n", { ok: true, how: "read it" });
    await b.move(o.id, "dispute", { text: "Two words are wrong" }); await b.save(o.id, path);
    const open = await verifyFile(path); expect(open).toMatchObject({ ok: true, status: "disputed", disputes: [{ by: "buyer", why: "Two words are wrong", open: true }] }); expect(open).not.toHaveProperty("ended_early");
    await b.move(o.id, "end_early", { price: "20.00 USD", text: "Half of it is right" }); await w.answer(o.id, "agree_end", { asked: (await w.read(o.id)).asked!.id });
    const late = join(tmp(), "b.json"), lines: string[] = []; await b.read(o.id); await b.save(o.id, late);
    expect(await verifyFile(late)).toMatchObject({ ok: true, ended_early: { for: "20.00 USD", why: "Half of it is right" }, disputes: [{ by: "buyer", open: false }], checks: [{ what: "work_email", of: "worker", value: "acme.com" }], payment: { amount: "20.00 USD" } });
    expect(await printVerified(late, [], (l) => lines.push(l))).toBe(0);
    expect(lines.join("\n")).toMatch(/Dispute by the buyer, over: Two words are wrong\n {2}Ended early, both signed: 20\.00 USD \(Half of it is right\)\n.*work email at acme\.com/);
  });
});
