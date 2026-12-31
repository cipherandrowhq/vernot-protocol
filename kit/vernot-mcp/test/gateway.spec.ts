// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { gatewayInChat, nodeProblem, programIn, q, toolFrom, type GatewayDeps } from "../src/gateway";
import { gateway } from "../src/cli/gateway";

/** One tar entry, with whatever header a test wants to be wrong. */
const entry = (name: string, body = "", kind = "0", prefix = "") => {
  const h = Buffer.alloc(512), b = Buffer.from(body);
  h.write(name, 0); h.write("0000600\0", 100); h.write(`${b.length.toString(8).padStart(11, "0")}\0`, 124); h.write(kind, 156); h.write("ustar\0", 257); h.write(prefix, 345);
  return Buffer.concat([h, b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
};
const D = "vernot-gateway-sidecar-abc1234", PROGRAM = "// the gateway\n";
const tgz = (...e: Buffer[]) => gzipSync(Buffer.concat([...e, Buffer.alloc(1024)]));
const GOOD = tgz(entry(`${D}/`, "", "5"), entry(`${D}/README.txt`, "hi"), entry(`${D}/gateway.mjs`, PROGRAM));

const KEY = `vn_live_${"a".repeat(43)}`, TICKET = `vngw_${"t".repeat(43)}`, LICENCE = "L".repeat(1750);
let device: any, token: any[], file: Buffer, told: { size?: number; sha256?: string }, hits: any[] = [], oldServer = false, srv: Server, url = "";
const approved = () => ({ api_key: KEY, licence_key: LICENCE, gateway: { id: "x", name: "Office" }, download: { ticket: TICKET, version: "abc1234", size: file.length, sha256: createHash("sha256").update(file).digest("hex"), ...told } });
beforeAll(async () => {
  srv = createServer((q, s) => {
    let b = ""; q.on("data", (x) => { b += x; }); q.on("end", () => {
      const at = q.url!.split("/portal/")[1], body = JSON.parse(b || "{}"); hits.push({ at, body });
      const say = (status: number, v: unknown) => { s.statusCode = status; s.setHeader("content-type", "application/json"); s.end(JSON.stringify(v)); };
      if (at === "cli/device") return device.status ? say(device.status, device.body) : say(200, { ...(oldServer ? {} : { gateway: body.gateway?.id }), device_code: "secret-device", user_code: "BCDF-GHJK", interval: 5, expires_in: 600, verification_uri_complete: "https://dash.vernot.dev/account/#cli=BCDF-GHJK" });
      if (at === "cli/cancel") return say(body.api_key === KEY ? 200 : 404, { revoked: true });
      if (at === "cli/token") { const t = token.length > 1 ? token.shift() : token[0]; return say(t === "ok" ? 200 : 428, t === "ok" ? approved() : { error: t }); }
      if (at === "cli/gateway" && body.ticket === TICKET) { s.end(file); return; }
      say(404, {});
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(srv.address() as any).port}`;
});
afterAll(() => srv.close());
beforeEach(() => { device = {}; token = ["ok"]; file = GOOD; told = {}; hits = []; oldServer = false; });
/** Whether the setup gave its key back. */
const back = () => hits.filter((h) => h.at === "cli/cancel" && h.body.api_key === KEY).length;

/** Stands in for the gateway program: writes the files its setup writes. The real one runs in harness/agent-setup/gateway.mjs. */
function computer(o: { rules?: string; slow?: boolean; setup?: number; link?: number; stop?: string } = {}) {
  const home = mkdtempSync(join(tmpdir(), "vernot-gw-")), ran: string[][] = [], envs: NodeJS.ProcessEnv[] = [], started: NodeJS.ProcessEnv[] = [], clock = { t: 1_000_000 }, left: string[] = [];
  const d: GatewayDeps = {
    home, env: { PATH: process.env.PATH, VERNOT_API_URL: url, VERNOT_GATEWAY_TOKEN: "another gateway's", PORT: "9999" }, now: () => clock.t, patience: 5000, ...(o.slow ? { patience: 30 } : {}),
    sleep: async (ms) => { if (o.slow) await new Promise((r) => setTimeout(r, 5)); else clock.t += ms; },
    fetch: (async (u: any, i: any) => (String(u).includes("/healthz") ? new Response(JSON.stringify({ key_id: "k" })) : fetch(u, i))) as typeof fetch,
    start: (a, x) => { ran.push(a); started.push(x.env); },
    run: async (a, x) => {
      ran.push(a); envs.push(x.env);
      const at = (n: string) => a.indexOf(n) + 1, dir = a[1] === "setup" ? a[at("--dir")] : a[2];
      if (a[1] === "setup") {
        left.push(...readdirSync(dir));
        if (o.setup) return { code: o.setup, said: `bank did not start ${KEY}` };
        if (o.rules) writeFileSync(join(dir, "rules.txt"), o.rules);
        writeFileSync(join(dir, "gateway.json"), "{}"); writeFileSync(join(dir, "gateway.key"), '{"key_id":"k"}'); writeFileSync(join(dir, "gateway.env"), `PORT=${a[at("--port")]}\n`); writeFileSync(join(dir, "agent.json"), '{"mcpServers":{"bank":{}}}');
      }
      if (a[1] === "link") return { code: o.link ?? 0, said: "Cloud did not answer" };
      if (a[1] === "stop-test") return { code: o.stop ? 1 : 0, said: o.stop ?? "Stop tested: the gateway refused the test agent 2 seconds after it was stopped." };
      return { code: 0, said: "" };
    },
  };
  const made = () => (existsSync(join(home, "vernot-gateways")) ? readdirSync(join(home, "vernot-gateways")) : []);
  return { d, home, ran, envs, started, left, made, ask: gatewayInChat(d) };
}

describe("from a chat", () => {
  it("shows the person everything first, and changes nothing until they approve", async () => {
    token = ["authorization_pending"];
    const c = computer({ slow: true }), r = await c.ask({ name: "Office" });
    expect(r.body).toMatchObject({ done: false, link: "https://dash.vernot.dev/account/#cli=BCDF-GHJK", code: "BCDF-GHJK" });
    expect((r.body.after_approval as string[]).join()).toMatch(/SHA-256.*"Office" in a new folder.*practice bank.*API key.*Stop works/);
    expect((await c.ask()).body).toMatchObject({ code: "BCDF-GHJK", done: false });
    expect([c.made(), c.ran, JSON.stringify(r).includes("secret-device")]).toEqual([[], [], false]);
    expect(hits[0].body).toMatchObject({ gateway: { name: "Office", id: expect.stringMatching(/^gateway-[0-9a-f]{8}$/), tools: [{ name: "bank", run: "vernot-gateway practice-bank" }] } });
    expect((await c.ask({ name: "Billing" })).body.not_used).toContain('"Office", which was still open');
    token = ["access_denied"];
  });

  it("starts the gateway from its folder alone, so `update` can close it and start it again", async () => {
    const c = computer();
    await c.ask();
    await vi.waitFor(() => expect(c.started).toHaveLength(1));
    expect(Object.keys(c.started[0]).filter((k) => /^(PORT|HOST|VERNOT_.*)$/i.test(k))).toEqual([]);
    expect(c.envs.at(-1)!.VERNOT_API_URL).toBe(url);
  });

  it("hears of an approval by itself, however late the chat says so", async () => {
    const c = computer();
    await c.ask();
    await vi.waitFor(() => expect(c.ran.map((a) => a[1])).toContain("stop-test"));
    expect((await c.ask()).body.result).toBe("Gateway linked, stop tested");
  });

  it("a setup that ended while nobody asked is told of, and never stands in for a new one", async () => {
    const c = computer();
    await c.ask({ name: "Office" });
    await vi.waitFor(() => expect(c.ran.map((a) => a[1])).toContain("stop-test"));
    await new Promise((r) => setTimeout(r, 20));
    expect((await c.ask({ name: "Billing" })).body).toMatchObject({ done: false, code: "BCDF-GHJK", earlier: { setup_of: "Office", result: "Gateway linked, stop tested", folder: join(c.home, "vernot-gateways", "office"), close: expect.any(String) } });
    expect(hits.filter((h) => h.at === "cli/device").map((h) => h.body.gateway.name)).toEqual(["Office", "Billing"]);
  });

  it("two different questions at once each get their own answer", async () => {
    token = ["authorization_pending"];
    const c = computer({ slow: true }), [a, b, same] = await Promise.all([c.ask({ name: "Office" }), c.ask({ name: "Billing" }), c.ask({ name: "Office" })]);
    expect([a.body.not_used, same.body.not_used]).toEqual([undefined, undefined]);
    expect(b.body.not_used).toContain("Office");
    expect(hits.filter((h) => h.at === "cli/device")).toHaveLength(1);
    token = ["access_denied"];
  });

  it("stops asking when the chat closes before the approval", async () => {
    token = ["authorization_pending"];
    const c = computer({ slow: true });
    await c.ask(); process.stdin.emit("end"); await new Promise((r) => setTimeout(r, 40));
    const n = hits.length; token = ["ok"]; await new Promise((r) => setTimeout(r, 60));
    expect([hits.length, c.ran]).toEqual([n, []]);
  });

  it("calls a broken line that, not a wrong file", async () => {
    const c = computer(), f = c.d.fetch!;
    c.d.fetch = (async (u: any, i: any) => (String(u).endsWith("cli/gateway") ? new Response(new ReadableStream({ pull(x) { x.error(new Error("reset")); } })) : f(u, i))) as typeof fetch;
    await c.ask();
    expect((await c.ask()).body).toMatchObject({ error: "download_failed", message: expect.stringContaining("did not finish") });
    expect([c.made(), back()]).toEqual([[], 1]);
  });

  it("asks for no approval on a server that knows no gateways", async () => {
    oldServer = true;
    expect((await computer().ask()).body.error).toBe("gateway_unavailable");
  });

  it("then downloads, checks, sets up, links, starts and tests it", async () => {
    const c = computer();
    await c.ask({ name: "Office", tools: [{ name: "crm", run: "npx -y crm-server" }] });
    const r = await c.ask(), dir = join(c.home, "vernot-gateways", "office");
    expect(r).toMatchObject({ ok: true, body: { done: true, result: "Gateway linked, stop tested", name: "Office", folder: dir } });
    expect(c.ran.map((a) => a[1])).toEqual(["setup", "link", "start", "stop-test"]);
    expect(c.ran[0]).toEqual(expect.arrayContaining(["--tool", "crm=npx -y crm-server"]));
    expect(c.left.sort()).toEqual(["cloud.id", "cloud.key", "cloud.licence", "gateway.mjs"]);
    expect(readFileSync(join(dir, "gateway.mjs"), "utf8")).toBe(PROGRAM);
    if (process.platform !== "win32") expect([statSync(dir).mode & 0o77, statSync(join(dir, "cloud.key")).mode & 0o77]).toEqual([0, 0]);
    expect(c.envs[0]).toMatchObject({ VERNOT_API_URL: url }); // and nothing set for another gateway
    expect(c.envs[0]).not.toHaveProperty("VERNOT_GATEWAY_TOKEN"); expect(c.envs[0]).not.toHaveProperty("PORT");
    expect(JSON.stringify(r)).not.toMatch(/vn_live_|vngw_/);
  });

  it("gives each gateway its own folder and port, also when the first is not running", async () => {
    const c = computer();
    await c.ask(); await c.ask(); await c.ask({ name: "Office" }); await c.ask();
    const [a, b] = c.ran.filter((x) => x[1] === "setup").map((x) => [x[x.indexOf("--dir") + 1], x[x.indexOf("--port") + 1]]);
    expect(c.made().sort()).toEqual(["office", "office-2"]);
    expect(a[1]).not.toBe(b[1]);
  });

  it("two setups at the same moment never get one port", async () => {
    const a = computer(), b = computer(); // two people on one computer
    let here = 0, both = () => {};
    const met = new Promise<void>((r) => { both = r; });
    for (const c of [a, b]) { const run = c.d.run!; c.d.run = async (w, o) => { if (w[1] === "setup") { if (++here === 2) both(); await met; } return run(w, o); }; }
    await Promise.all([a.ask(), b.ask()]);
    const [x, y] = await Promise.all([a.ask(), b.ask()]);
    expect([x.ok, y.ok]).toEqual([true, true]);
    expect(x.body.port).not.toBe(y.body.port);
    expect(readdirSync(tmpdir()).filter((f) => f.startsWith("vernot-gateway-port-"))).toEqual([]);
  });

  it("runs nothing when the download is not the file it was told to expect", async () => {
    for (const wrong of [{ sha256: "0".repeat(64) }, { size: 3 }, { size: GOOD.length + 1 }]) {
      const c = computer(); told = wrong;
      await c.ask();
      expect(await c.ask()).toMatchObject({ ok: false, body: { error: "wrong_file" } });
      expect([c.ran, c.made(), back()]).toEqual([[], [], 1]); hits = [];
    }
  });

  it("says why when the person declines, the code ends, or Cloud has no gateway", async () => {
    const c = computer();
    token = ["access_denied"]; await c.ask(); expect((await c.ask()).body.error).toBe("declined");
    token = ["expired_token"]; await c.ask(); expect((await c.ask()).body.error).toBe("code_expired");
    device = { status: 404, body: {} }; expect((await c.ask()).body.error).toBe("gateway_unavailable");
    device = {}; expect((await c.ask()).body.code).toBe("BCDF-GHJK"); // starts over
    expect(c.made()).toEqual([]);
  });

  it("leaves nothing after a failed setup, and never repeats a key", async () => {
    const c = computer({ setup: 1 });
    await c.ask(); const r = await c.ask();
    expect(r.body).toMatchObject({ error: "setup_failed", message: expect.stringMatching(/bank did not start \[key\].*Its new API key was revoked/) });
    expect([c.made(), back()]).toEqual([[], 1]);
  });

  it("does not say tested when it is not", async () => {
    const a = computer({ stop: "Stop is not proven: the gateway still let it through." });
    await a.ask(); expect(await a.ask()).toMatchObject({ ok: false, body: { result: "Gateway linked, stop not proven", problem: expect.stringContaining("still let it through") } });
    const b = computer({ link: 1 });
    await b.ask(); expect(await b.ask()).toMatchObject({ ok: false, body: { result: "Gateway set up, not linked", problem: expect.stringContaining(" link ") } });
    expect(b.ran.map((x) => x[1])).not.toContain("stop-test");
  });

  it("refuses a tool that would read as an option", async () => {
    const c = computer();
    for (const t of [{ name: "a b", run: "x" }, { name: "a", run: "--dir=/" }, { name: "a", run: "x\ny" }, { name: "a", run: "x | y" }, { name: "a", run: "x $KEY" }, { name: "a", run: "x 'y" }, { name: "a", run: "~/x" }, { name: "a", run: "localhost:9100/mcp" }, { name: "a", run: "ws://x" }]) expect((await c.ask({ tools: [t] })).body.error).toBe("bad_tool");
    expect(hits).toEqual([]);
  });
});

describe("the archive", () => {
  it("is refused unless it is plain files in one folder", () => {
    expect(programIn(GOOD).toString()).toBe(PROGRAM);
    const g = entry(`${D}/gateway.mjs`, PROGRAM);
    for (const [why, bad] of Object.entries({
      "not gzip": Buffer.from("no"), "no program": tgz(entry(`${D}/README.txt`)), "two programs": tgz(g, g), "a path up": tgz(entry(`${D}/../gateway.mjs`, "x")), "an absolute path": tgz(entry("/etc/gateway.mjs", "x")),
      "a link": tgz(g, entry(`${D}/x`, "", "2")), "a prefix": tgz(entry(`${D}/gateway.mjs`, PROGRAM, "0", "/tmp")), "cut off": gzipSync(g.subarray(0, 514)),
    })) expect(() => programIn(bad), why).toThrow(/not a gateway archive/);
  });
});

describe("in a terminal", () => {
  it("asks for a name, lets the gateway ask its own questions, and says the result", async () => {
    const c = computer(), said: string[] = [], asked: string[] = [], opened: string[] = [];
    const code = await gateway([], { ...c.d, say: (s) => said.push(s), ask: async (q) => { asked.push(q); return ""; }, open: (u) => opened.push(u) });
    expect([code, asked.length, opened]).toEqual([0, 2, ["https://dash.vernot.dev/account/#cli=BCDF-GHJK"]]);
    expect(asked[1]).toContain("Make a receipt for each call?"); // no answer means no
    expect(c.ran.some((a) => a.includes("receipts") || a.includes("--on"))).toBe(false);
    expect(c.ran[0]).not.toContain("--tool");
    expect(said.join("\n")).toContain("Gateway linked, stop tested.");
    expect(said.join("\n")).not.toMatch(/vn_live_|vngw_|secret-device/);
  });
  it.each([[[], "Calls through it get no receipt."], [["--receipts"], "Each call through it gets a receipt"]])("asking nothing, it still says what receipts use (%j)", async (flag, says) => {
    file = tgz(entry(`${D}/`, "", "5"), entry(`${D}/gateway.mjs`, `${PROGRAM}\n// receipts on|off`));
    const c = computer(), said: string[] = [];
    expect(await gateway(["--tool", "bank=vernot-gateway practice-bank", "--wait", ...flag], { ...c.d, say: (x) => said.push(x), open: () => {} })).toBe(0);
    expect(said.join("\n")).toContain(says);
    expect(said.join("\n")).toContain("each call uses 2 of your plan's receipts");
  });
  describe("a gateway that can ask only above an amount", () => {
    const PAYS = "Guard mode: shadow\nRead spend for bank to call pay_bill from /amount\n";
    beforeEach(() => { file = tgz(entry(`${D}/`, "", "5"), entry(`${D}/gateway.mjs`, `${PROGRAM}\n// rules [folder] [--on] [--ask-over <dollars>] [--yes]`)); });
    it("the command suggests 500 dollars and turns nothing on", async () => {
      const c = computer({ rules: PAYS }), said: string[] = [];
      expect(await gateway(["--tool", "bank=vernot-gateway practice-bank", "--wait"], { ...c.d, say: (x) => said.push(x), open: () => {}, ask: null })).toBe(0);
      expect(said.join("\n")).toMatch(/To be asked only over 500 dollars:\n  node .* --on --ask-over 500\n/);
      expect(c.ran.some((a) => a.includes("--on"))).toBe(false);
    });
    it.each([["$1,500", ["--ask-over", "1500"]], ["", []]])("asks for the amount after a yes (%j)", async (amount, args) => {
      const c = computer({ rules: PAYS });
      expect(await gateway(["--tool", "bank=vernot-gateway practice-bank"], { ...c.d, say: () => {}, open: () => {}, ask: async (q) => (q.startsWith("Turn protection on") ? "y" : q.startsWith("Ask you before payments") ? amount : "") })).toBe(0);
      expect(c.ran.find((a) => a.includes("--on"))!.slice(3)).toEqual(["--on", ...args, "--yes"]);
    });
    it("the chat gets the command and is told to ask for the amount", async () => {
      const c = computer({ rules: PAYS });
      await c.ask();
      const { body } = await c.ask() as { body: Record<string, string> };
      expect(body.turn_protection_on_for_payments_over_500_dollars).toMatch(/--on --ask-over 500 --yes$/);
      expect(body.next).toContain("suggest 500 dollars");
      expect(c.ran.some((a) => a.includes("--on"))).toBe(false);
    });
    it("suggests no amount where no tool pays", async () => {
      const c = computer({ rules: "Guard mode: shadow\nHold notes to call add_note for approval\n" }), said: string[] = [];
      expect(await gateway(["--tool", "notes=x", "--wait"], { ...c.d, say: (x) => said.push(x), open: () => {}, ask: null })).toBe(0);
      expect(said.join("\n")).toContain("--on");
      expect(said.join("\n")).not.toContain("500");
    });
  });
  it("a window closed during setup leaves no folder and no key behind", async () => {
    const c = computer(), exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never), before = process.listenerCount("SIGTERM"), run = c.d.run!;
    let at: string[] = [], left: number | undefined;
    try {
      await gateway([], { ...c.d, say: () => {}, ask: async () => "", open: () => {}, run: async (a, o) => {
        if (a[1] !== "setup") return run(a, o);
        at = c.made();
        process.emit("SIGINT", "SIGINT"); // the questions answer Ctrl C themselves
        expect([c.made(), back()]).toEqual([["office"], 0]);
        process.emit("SIGTERM", "SIGTERM");
        await vi.waitFor(() => expect(exit).toHaveBeenCalled());
        left = exit.mock.calls[0]?.[0] as number;
        expect([c.made(), back()]).toEqual([[], 1]);
        return { code: 130, said: "" };
      } });
    } finally { exit.mockRestore(); }
    expect([at, left, c.made(), process.listenerCount("SIGTERM")]).toEqual([["office"], 130, [], before]);
  });
  it("closed during the download it gives the key back and makes no folder", async () => {
    const c = computer(), f = c.d.fetch!, exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    try {
      await gateway([], { ...c.d, say: () => {}, ask: async () => "", open: () => {}, fetch: (async (u: any, i: any) => {
        if (String(u).endsWith("cli/gateway")) { process.emit("SIGINT", "SIGINT"); await vi.waitFor(() => expect(exit).toHaveBeenCalled()); expect(back()).toBe(1); }
        return f(u, i);
      }) as typeof fetch });
    } finally { exit.mockRestore(); }
    expect([c.made(), c.ran]).toEqual([[], []]);
  });
  it("without a terminal it needs --wait and a tool, and says so before asking Cloud", async () => {
    const c = computer(), said: string[] = [];
    expect(await gateway(["--name", "x"], { ...c.d, say: (s) => said.push(s), ask: null })).toBe(2);
    expect([hits, said.join()]).toEqual([[], expect.stringContaining("vernot_gateway_setup")]);
    expect(await gateway(["--tool", "a=b", "--wait", "--nope"], { ...c.d, say: () => {}, ask: null })).toBe(2);
    expect(await gateway(["--tool", "bank=http://localhost:1/mcp", "--tool", "crm=x", "--key", "bank:BANK_KEY", "--wait", "--no-browser"], { ...c.d, env: { ...c.d.env, BANK_KEY: "x" }, say: () => {}, ask: null })).toBe(0);
    expect(c.ran[0].join(" ")).toContain("--tool bank=http://localhost:1/mcp --tool crm=x --key bank:BANK_KEY");
  });
});

it("checks --key, --env and --agent before the approval", async () => {
  for (const a of [["--key", "bank:K"], ["--tool", "bank=x", "--key", "other:K"], ["--tool", "bank=x", "--env", "K"], ["--tool", "bank=x", "--env", "bank:K:x-api-key"], ["--tool", "bank=x", "--env", "bank:VERNOT_X"], ["--tool", "bank=x", "--key", "bank:K"], ["--tool", "bank=https://b.example", "--env", "bank:K"], ["--tool", "bank=http://b.example", "--key", "bank:K"], ["--tool", "bank=x", "--env", "bank:NOT_SET"], ["--tool", "bank=x", "--env", "bank:PORT"], ["--tool", "bank=https://b.example", "--key", "bank:PATH:cookie"],
    ["--tool", "bank=https://b.example", "--key", "bank:PATH", "--key", "bank:PATH"], ["--tool", "bank=https://b.example", "--key", "bank:SPACED"]]) {
    const said: string[] = [];
    expect(await gateway([...a, "--name", "x"], { ...computer().d, env: { VERNOT_API_URL: url, PATH: "/x", SPACED: "a b", PORT: "1" }, say: (s) => said.push(s), ask: async () => "", open: () => {} }), a.join()).toBe(1);
    expect(said.at(-1)).toMatch(/--(key|env)|plain http|not set here|holds a space/);
  }
  expect(hits).toEqual([]);
  const c = computer(); // the gateway's own questions take an agent's name
  expect(await gateway(["--agent", "billing bot"], { ...c.d, say: () => {}, ask: async () => "", open: () => {} })).toBe(0);
  expect(c.ran[0]).toContain("billing bot");
  const j = computer(); // a plain JSON service, written the way the gateway takes it
  expect(await gateway(["--tool", "json:bank=http://127.0.0.2:1/x", "--key", "bank:K", "--name", "x"], { ...j.d, env: { ...j.d.env, K: "k" }, say: () => {}, ask: async () => "", open: () => {} })).toBe(0);
  expect(j.ran[0]).toContain("json:bank=http://127.0.0.2:1/x");
});

it("prints paths that work when pasted, on every system", () => {
  expect([q("/home/a/b", false), q("/home/it's $HOME/`x`", false)]).toEqual(["/home/a/b", `'/home/it'\\''s $HOME/\`x\`'`]);
  expect([q("C:\\Users\\Ann\\g", true), q("C:\\Users\\Ann B\\g", true)]).toEqual(["C:/Users/Ann/g", '"C:/Users/Ann B/g"']);
});

it("needs Node 22.13", () => {
  expect([nodeProblem("22.12.0"), nodeProblem("20.19.0")].every((x) => x?.includes("22.13"))).toBe(true);
  expect([nodeProblem("22.13.0"), nodeProblem("24.1.0")]).toEqual([null, null]);
  expect(toolFrom("a=http://x/?b=c")).toEqual({ name: "a", run: "http://x/?b=c" });
});
