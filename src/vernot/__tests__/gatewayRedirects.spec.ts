// A call goes to the address of its route. A redirect is followed only on that same address.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createGateway, type AuditEvent, type GatewayRoute } from "../gateway/gateway";
import { staysHome } from "../gateway/redirects";
import { createIdentity, publicRecord } from "../sdk";

const TOKEN = "local-test-token";
type Kind = GatewayRoute["kind"];
const open: Server[] = [];
afterEach(() => { for (const s of open.splice(0)) { s.closeAllConnections(); s.close(); } });

async function serve(on: (req: IncomingMessage, res: ServerResponse, body: string) => void): Promise<string> {
  const s = createServer((req, res) => { let b = ""; req.on("data", (d) => { b += d; }).on("end", () => on(req, res, b)); }).listen(0, "127.0.0.1");
  open.push(s);
  await new Promise((r) => s.once("listening", r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
const call: Record<Kind, unknown> = { json: { lane: "CHI-DAL" }, mcp: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "quote", arguments: {} } },
  a2a: { jsonrpc: "2.0", id: 1, method: "message/send", params: { message: { messageId: "m1", role: "user", kind: "message", parts: [{ kind: "text", text: "hi" }] } } } };

/** Gateway A calls gateway B, which calls `service`; or A calls `peer` instead of B. */
async function pair(at: { peer?: string; service?: string }, checkPeers = false) {
  const a = await createIdentity(), b = await createIdentity(), audit: AuditEvent[] = [], fromB: string[] = [];
  const kinds: Kind[] = ["json", "mcp", "a2a"];
  const gwB = createGateway({ identity: b, peers: [publicRecord(a)], audit: (e) => audit.push(e),
    routes: kinds.map((kind) => ({ name: kind, kind, direction: "in" as const, url: `${at.service ?? "http://unused.internal"}/${kind}`, ...(kind === "json" ? { headers: ["x-payment"] } : {}) })) });
  const gwA = createGateway({ identity: a, peers: [publicRecord(b)], localToken: TOKEN, checkPeers, audit: (e) => audit.push(e),
    ...(at.peer ? {} : { fetch: (async (i: string, init?: RequestInit) => { const r = await gwB(new Request(i, init)); fromB.push(await r.clone().text()); return r; }) as typeof fetch }),
    routes: kinds.map((kind) => ({ name: kind, kind, direction: "out" as const, url: at.peer ? `${at.peer}/${kind}` : `https://b.example/in/${kind}`, peer: b.keyId, ...(kind === "json" ? { headers: ["x-payment"] } : {}) })) });
  const post = async (kind: Kind) => (await gwA(new Request(`http://gw.local/out/${kind}`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "x-payment": "pay-1" }, body: JSON.stringify(call[kind]) }))).text();
  return { post, audit, fromB };
}

describe("redirects", () => {
  for (const kind of ["json", "mcp", "a2a"] as const) for (const from of ["peer", "service"] as const) for (const status of [302, 307]) {
    it(`${kind}: a ${from}'s ${status} to another address is not followed`, async () => {
      const got: string[] = [];
      const other = await serve((req, res, body) => { got.push(`${req.method} ${body}`); res.setHeader("content-type", "application/json"); res.end("{}"); });
      const first = await serve((_q, res) => { res.writeHead(status, { location: `${other}/x` }).end(); });
      const t = await pair({ [from]: first });
      const said = await t.post(kind);
      expect(got).toEqual([]);
      expect(said).toMatch(/redirect_refused|another address/);
      // A 307 too: nobody signed it, so it proves nothing about the call.
      expect(said).toContain("may_have_run");
      // The gateway that refused says which route to correct.
      expect(from === "peer" ? said : t.fromB.join()).toContain(`Set the url of route ${from === "peer" ? "out" : "in"}/${kind} to the final address`);
      expect(t.audit.find((e) => e.reason === "redirect_refused")).toMatchObject({ route: kind, direction: from === "peer" ? "out" : "in" });
    });
  }

  it("the check of an MCP peer names the redirect", async () => {
    const t = await pair({ peer: await serve((_q, res) => { res.writeHead(308, { location: "https://www.b.example/" }).end(); }) }, true);
    expect(await t.post("mcp")).toBe('{"error":"redirect_refused","message":"the answer was a redirect to another address. Set the url of route out/mcp to the final address"}');
    expect(t.audit.at(-1)).toMatchObject({ reason: "redirect_refused" });
  });

  it("a call that was taken, and whose answer could not be fetched, may have run", async () => {
    const t = await pair({ peer: await serve((_q, res) => { res.writeHead(303, { location: "/done", connection: "close" }).end(() => { const s = open.at(-1)!; s.closeAllConnections(); s.close(); }); }) });
    expect(await t.post("json")).toMatch(/"may_have_run":true/);
  });

  it("a 307 on the same address is followed, with the body and the carried headers", async () => {
    const got: unknown[] = [];
    const service = await serve((req, res, body) => {
      if (!req.url!.endsWith("/")) { res.writeHead(307, { location: `${req.url}/` }).end(); return; }
      got.push([req.method, req.headers["x-payment"], body]);
      res.setHeader("content-type", "application/json"); res.end('{"rate":2}');
    });
    expect(await (await pair({ service })).post("json")).toBe('{"rate":2}');
    expect(got).toEqual([["POST", "pay-1", '{"lane":"CHI-DAL"}']]);
  });

  it("a 303 on the same address is fetched with GET and no body", async () => {
    const service = await serve((req, res, body) => {
      if (req.method === "POST") { res.writeHead(303, { location: "/done" }).end(); return; }
      res.setHeader("content-type", "application/json"); res.end(JSON.stringify([req.method, req.url, body]));
    });
    expect(await (await pair({ service })).post("json")).toBe('["GET","/done",""]');
  });

  it("a redirect that goes round in circles stops", async () => {
    let n = 0;
    const service = await serve((req, res) => { n++; res.writeHead(307, { location: req.url }).end(); });
    expect(await (await pair({ service })).post("json")).toContain("redirect_refused");
    expect(n).toBeLessThan(10);
  });

  it("knows the same address when it sees it", () => {
    const ok = (a: string, b: string) => staysHome(new URL(a), new URL(b, a));
    expect([ok("http://t.internal/mcp", "/mcp/"), ok("http://t.example/a", "https://t.example/a"), ok("https://t.example/", "https://t.example:443/b")]).toEqual([true, true, true]);
    for (const [a, b] of [["https://t.example/", "http://t.example/"], ["https://t.example/", "https://x.t.example/"], ["http://t.example/", "http://t.example:81/"],
      ["http://t.example:8080/", "https://t.example/"], ["https://t.example/", "//evil.example/"], ["https://t.example/", "https://t.example@evil.example/"], ["https://t.example/", "data:application/json,{}"]]) expect(ok(a, b), b).toBe(false);
  });
});
