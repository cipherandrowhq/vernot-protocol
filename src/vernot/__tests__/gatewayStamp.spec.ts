// Gateway stamping: every envelope a gateway signs goes to a stamp service; the receipt it
// gets back verifies against the exact wire that went over the network.
import { describe, expect, it } from "vitest";
import { createGateway, type GatewayConfig } from "../gateway/gateway";
import { memoryReceiptStore, ownEnvelopes, type StampRecord } from "../gateway/stamp";
import { createIdentity, publicRecord, type VernotIdentity } from "../sdk";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import { fromB64url } from "../mcpEnvelope";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../receipts/log";
import { AttestError } from "../receipts/attester";
import { verifyReceipt, type Receipt } from "../receipts/attestation";
import { parseReceiptHeader } from "../receipts/receiptHeader";
import type { KeyRecord, KeyResolver } from "../verifier";

type Json = Record<string, unknown>;
const TOKEN = "local-test-token";
const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
const SIGN_TOKEN = "operator-sign-token-0001";
const sign = { authorization: `Bearer ${SIGN_TOKEN}`, "content-type": "application/json" };
const STAMP_URL = "https://stamps.test/v1/stamp";
const API_KEY = "vk_test_123";
const ORIGIN = "stamps.test/vernot/v1";

/** A stamp service shaped like POST /v1/stamp, over a real in-memory receipt log. */
async function stampService(signers: KeyRecord[]) {
  const [attester, logKey] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
  const resolver: KeyResolver = { resolve: (id) => signers.find((r) => r.key_id === id) ?? null };
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, logKey, attester: new LocalAttester({ keyPair: attester, resolver }), signerResolver: resolver });
  const state = { calls: 0, down: 0, wires: [] as Uint8Array[], routes: [] as (string | null)[] };
  const handle = async (req: Request): Promise<Response> => {
    state.calls++;
    if (req.headers.get("x-api-key") !== API_KEY) return Response.json({ error: "A VERNOT API key is required" }, { status: 401 });
    if (state.down > 0) { state.down--; return Response.json({ error: "busy" }, { status: 503, headers: { "retry-after": "0" } }); }
    const wire = new Uint8Array(await req.arrayBuffer());
    state.wires.push(wire);
    state.routes.push(req.headers.get("vernot-route"));
    try { return Response.json({ stamped: true, receipt: await log.attest(wire) }); } catch (e) {
      if (e instanceof AttestError) return Response.json({ stamped: false, reject_reason: e.code }, { status: 422 });
      throw e;
    }
  };
  const attesterRec: KeyRecord = { key_id: attester.keyId, public_key: attester.publicKey, algorithm: "ML-DSA-44", agent_id: "att", owner: "o", registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null };
  const verify = (r: Receipt, wire: Uint8Array) => verifyReceipt(r, wire, {
    resolver: { resolve: (id: string) => (id === attester.keyId ? attesterRec : null) },
    logs: [{ publicKey: logKey.publicKey, origin: ORIGIN }], signerResolver: resolver,
  });
  return { handle, state, verify, log };
}

async function pair(o: { modeB?: "best_effort" | "required"; modeA?: "best_effort" | "required"; apiKeyA?: string; stampB?: boolean; blindA?: boolean | "default"; blindRoute?: boolean } = {}) {
  const a = await createIdentity(), b = await createIdentity();
  const svc = await stampService([publicRecord(a), publicRecord(b)]);
  const seen: { json: unknown[]; mcp: Json[]; a2a: Json[] } = { json: [], mcp: [], a2a: [] };
  const resultsA: StampRecord[] = [], resultsB: StampRecord[] = [];
  const peerReceipt: (string | null)[] = [];
  let gwB: (r: Request) => Promise<Response> = async () => new Response(null, { status: 500 });
  const net = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    if (req.url === STAMP_URL) return svc.handle(req);
    if (req.url.startsWith("https://gw-b.example/")) { const r = await gwB(req); peerReceipt.push(r.headers.get("vernot-receipt")); return r; }
    const m = await req.json() as Json;
    if (req.url === "http://rates.internal/quote") { seen.json.push(m); return Response.json({ lane: m.lane, rate: 2.15 }); }
    if (req.url === "http://tools.internal/mcp") {
      seen.mcp.push(m);
      return Response.json({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "ok" }], isError: false } });
    }
    seen.a2a.push(m);
    return Response.json({ jsonrpc: "2.0", id: m.id, result: { messageId: "m_reply", role: "ROLE_AGENT", parts: [{ text: "booked" }] } });
  };
  // Most tests here check full stamps, which an account opts in to; blindA "default" leaves it unset.
  const blindA = o.blindA === "default" ? undefined : o.blindA ?? false;
  const cfgB: GatewayConfig = {
    identity: b, peers: [publicRecord(a)], localToken: TOKEN, signToken: SIGN_TOKEN, fetch: net,
    stamp: o.stampB === false ? undefined : { url: STAMP_URL, apiKey: API_KEY, mode: o.modeB, blind: false, onResult: (r) => resultsB.push(r) },
    routes: [
      { name: "quote", kind: "json", direction: "in", url: "http://rates.internal/quote" },
      { name: "tools", kind: "mcp", direction: "in", url: "http://tools.internal/mcp" },
      { name: "agent", kind: "a2a", direction: "in", url: "http://agent.internal/a2a" },
    ],
  };
  const storeA = memoryReceiptStore();
  const gB = createGateway(cfgB);
  gwB = gB;
  const gwA = createGateway({
    identity: a, peers: [publicRecord(b)], localToken: TOKEN, signToken: SIGN_TOKEN, fetch: net,
    stamp: { url: STAMP_URL, apiKey: o.apiKeyA ?? API_KEY, mode: o.modeA, store: storeA, blind: blindA, onResult: (r) => resultsA.push(r) },
    routes: [
      { name: "quote", kind: "json", direction: "out", url: "https://gw-b.example/in/quote", peer: b.keyId, blind: o.blindRoute },
      { name: "tools", kind: "mcp", direction: "out", url: "https://gw-b.example/in/tools", peer: b.keyId },
      { name: "agent", kind: "a2a", direction: "out", url: "https://gw-b.example/in/agent", peer: b.keyId },
    ],
  });
  const post = (gw: (r: Request) => Promise<Response>, path: string, body: unknown, headers: Record<string, string> = auth) =>
    gw(new Request(`http://gw.local${path}`, { method: "POST", headers, body: JSON.stringify(body) }));
  const drain = async () => { await gwA.drain(); await gB.drain(); };
  return { a, b, svc, seen, gwA, gwB: gB, post, drain, resultsA, resultsB, storeA, peerReceipt };
}

const shaHex = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Verifies every stamped record against the wire the stamp service actually received. */
async function allVerify(t: Awaited<ReturnType<typeof pair>>, recs: StampRecord[]) {
  const bySha = new Map<string, Uint8Array>();
  for (const w of t.svc.state.wires) bySha.set(await shaHex(w), w);
  for (const r of recs) {
    expect(r.status).toBe("stamped");
    expect(r.receipt!.attestation.message_sha256).toBe(r.message_sha256);
    expect(await t.svc.verify(r.receipt!, bySha.get(r.message_sha256)!)).toMatchObject({ ok: true });
  }
}

describe("gateway stamping", () => {
  it("stamps a JSON request and its signed answer; both receipts verify against the wires sent", async () => {
    const t = await pair();
    const res = await t.post(t.gwA, "/out/quote", { lane: "CHI-DAL" });
    expect(res.status).toBe(200);
    expect(res.headers.get("vernot-stamp")).toBe("pending");
    await t.drain();
    expect(t.resultsA).toHaveLength(1);
    expect(t.resultsB).toHaveLength(1);
    expect(t.svc.log.size()).toBe(2);
    await allVerify(t, [...t.resultsA, ...t.resultsB]);
    // The receipt is kept and served to the local caller only.
    const sha = t.resultsA[0].message_sha256;
    const got = await t.gwA(new Request(`http://gw.local/v1/receipts/${sha}`, { headers: auth }));
    expect(got.status).toBe(200);
    expect(((await got.json()) as StampRecord).receipt!.attestation.message_sha256).toBe(sha);
    expect((await t.gwA(new Request(`http://gw.local/v1/receipts/${sha}`))).status).toBe(401);
    expect((await t.gwA(new Request(`http://gw.local/v1/receipts/${"0".repeat(64)}`, { headers: auth }))).status).toBe(404);
  });

  it("labels each stamp with the route it came through (vernot-route), outside the stamped bytes", async () => {
    const t = await pair();
    expect((await t.post(t.gwA, "/out/quote", { lane: "CHI-DAL" })).status).toBe(200);
    await t.drain();
    expect((await t.post(t.gwA, "/out/tools", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "quote", arguments: { lane: "X" } } })).status).toBe(200);
    await t.drain();
    expect(t.svc.state.routes).toEqual(["quote", "quote", "tools", "tools"]);
    // The route name is not part of what was stamped.
    for (const w of t.svc.state.wires) expect(new TextDecoder().decode(w)).not.toMatch(/vernot-route/);
    await allVerify(t, [...t.resultsA, ...t.resultsB]);
  });

  it("stamps a signed MCP tools/call and its result", async () => {
    const t = await pair();
    const res = await t.post(t.gwA, "/out/tools", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "quote", arguments: { lane: "X" } } });
    expect(res.status).toBe(200);
    await t.drain();
    expect(t.resultsA.map((r) => r.status)).toEqual(["stamped"]);
    expect(t.resultsB.map((r) => r.status)).toEqual(["stamped"]);
    await allVerify(t, [...t.resultsA, ...t.resultsB]);
  });

  it("stamps a signed A2A message/send and the agent's signed reply", async () => {
    const t = await pair();
    const res = await t.post(t.gwA, "/out/agent", { jsonrpc: "2.0", id: 3, method: "message/send", params: { message: { messageId: "m_1", role: "ROLE_USER", parts: [{ text: "book" }] } } });
    expect(res.status).toBe(200);
    await t.drain();
    expect(t.resultsA.map((r) => r.status)).toEqual(["stamped"]);
    expect(t.resultsB.map((r) => r.status)).toEqual(["stamped"]);
    await allVerify(t, [...t.resultsA, ...t.resultsB]);
  });

  it("stamps what /v1/sign signs", async () => {
    const t = await pair({ modeA: "required" });
    const res = await t.post(t.gwA, "/v1/sign", { message: { content: "hello" }, to: t.b.keyId }, sign);
    expect(res.status).toBe(200);
    expect(res.headers.get("vernot-stamp")).toBe("stamped");
    const env = ((await res.json()) as { envelope: Json }).envelope;
    const rec = t.resultsA[0];
    expect(await t.svc.verify(rec.receipt!, fromB64url(env.wire as string))).toMatchObject({ ok: true });
  });

  it("required mode: a message that cannot be stamped is not sent", async () => {
    const t = await pair({ modeA: "required", apiKeyA: "wrong-key" });
    const res = await t.post(t.gwA, "/out/quote", { lane: "CHI-DAL" });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "stamp_failed", reason: "A VERNOT API key is required" });
    const mcp = await t.post(t.gwA, "/out/tools", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "q", arguments: {} } });
    expect(mcp.status).toBe(502);
    const a2a = await t.post(t.gwA, "/out/agent", { jsonrpc: "2.0", id: 3, method: "message/send", params: { message: { messageId: "m_1", role: "ROLE_USER", parts: [{ text: "x" }] } } });
    expect(a2a.status).toBe(502);
    expect(t.seen).toEqual({ json: [], mcp: [], a2a: [] });
  });

  it("best effort: traffic flows when stamping is down; 503s are retried", async () => {
    const t = await pair({ apiKeyA: "wrong-key", stampB: false });
    expect((await t.post(t.gwA, "/out/quote", { lane: "A" })).status).toBe(200);
    expect(t.seen.json).toEqual([{ lane: "A" }]);
    await t.drain();
    expect(t.resultsA).toMatchObject([{ status: "failed", reason: "A VERNOT API key is required" }]);

    const u = await pair({ stampB: false });
    u.svc.state.down = 2;
    expect((await u.post(u.gwA, "/out/quote", { lane: "B" })).status).toBe(200);
    await u.drain();
    expect(u.resultsA.map((r) => r.status)).toEqual(["stamped"]);
    expect(u.svc.state.calls).toBe(3);
  });

  it("records a refusal from the stamp service, and refuses a receipt for another wire", async () => {
    const t = await pair({ stampB: false });
    // A signer the stamp service does not know is refused with its reason.
    const stranger: VernotIdentity = await createIdentity();
    const gw = createGateway({
      identity: stranger, peers: [publicRecord(t.b)], localToken: TOKEN, signToken: SIGN_TOKEN, routes: [],
      fetch: (i, init) => t.svc.handle(new Request(String(i), init)),
      stamp: { url: STAMP_URL, apiKey: API_KEY, mode: "required", blind: false },
    });
    const res = await t.post(gw, "/v1/sign", { message: { content: "hi" }, to: t.b.keyId }, sign);
    expect(await res.json()).toEqual({ error: "stamp_failed", reason: "key_unknown" });

    let other: Receipt | null = null;
    const liar = createGateway({
      identity: t.a, peers: [publicRecord(t.b)], localToken: TOKEN, signToken: SIGN_TOKEN, routes: [],
      fetch: async (i, init) => {
        const r = await t.svc.handle(new Request(String(i), init));
        const body = await r.json() as { receipt: Receipt };
        if (!other) { other = body.receipt; return Response.json(body); }
        return Response.json({ stamped: true, receipt: other });
      },
      stamp: { url: STAMP_URL, apiKey: API_KEY, mode: "required", blind: false },
    });
    expect((await t.post(liar, "/v1/sign", { message: { content: "one" }, to: t.b.keyId }, sign)).status).toBe(200);
    expect(await (await t.post(liar, "/v1/sign", { message: { content: "two" }, to: t.b.keyId }, sign)).json()).toEqual({ error: "stamp_failed", reason: "receipt_mismatch" });
  });

  it("blind mode: only key_id, mu and the signature reach the stamp service; the receipt verifies against the wire", async () => {
    const t = await pair({ modeA: "required", blindA: true, stampB: false });
    const secret = "lane CHI-DAL rate 2.10 for ACME";
    const res = await t.post(t.gwA, "/v1/sign", { message: { content: secret }, to: t.b.keyId }, sign);
    expect(res.status).toBe(200);
    expect(res.headers.get("vernot-stamp")).toBe("stamped");
    const wire = fromB64url(((await res.json()) as { envelope: Json }).envelope.wire as string);
    expect(t.svc.state.wires).toHaveLength(1);
    const sent = t.svc.state.wires[0];
    expect(sent.length).toBe(2518);
    expect(sent[0]).toBe(0xb1);
    expect(new TextDecoder("latin1").decode(sent)).not.toContain("CHI-DAL");
    const rec = t.resultsA[0];
    expect(rec).toMatchObject({ status: "stamped", blind: true, message_sha256: await shaHex(wire) });
    expect(rec.receipt!.attestation.rule_set).toBe("vernot-blind@1");
    expect(await t.svc.verify(rec.receipt!, wire)).toMatchObject({ ok: true });
    // The local lookup is by the wire's hash, blind or not.
    expect((await t.gwA(new Request(`http://gw.local/v1/receipts/${await shaHex(wire)}`, { headers: auth }))).status).toBe(200);
  });

  it("blind is the default: with no blind setting only blind requests leave the gateway", async () => {
    const t = await pair({ modeA: "required", blindA: "default", stampB: false });
    const res = await t.post(t.gwA, "/v1/sign", { message: { content: "lane CHI-DAL" }, to: t.b.keyId }, sign);
    expect(res.status).toBe(200);
    expect(t.svc.state.wires).toHaveLength(1);
    expect(t.svc.state.wires[0][0]).toBe(0xb1);
    expect(t.resultsA[0]).toMatchObject({ status: "stamped", blind: true });
  });

  it("a route can switch blind on for its own traffic", async () => {
    const t = await pair({ blindRoute: true, stampB: false });
    expect((await t.post(t.gwA, "/out/quote", { lane: "CHI-DAL" })).status).toBe(200);
    await t.post(t.gwA, "/out/tools", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "q", arguments: { lane: "CHI-DAL" } } });
    await t.drain();
    const blindFlags = t.svc.state.wires.map((w) => w[0] === 0xb1);
    expect(blindFlags.sort()).toEqual([false, true]);
    expect(t.resultsA.map((r) => r.status)).toEqual(["stamped", "stamped"]);
    expect(t.resultsA.filter((r) => r.blind)).toHaveLength(1);
  });

  it("checks its stamp config", async () => {
    const a = await createIdentity();
    const base = { identity: a, peers: [], routes: [] };
    expect(() => createGateway({ ...base, format: "json", stamp: { url: STAMP_URL, apiKey: API_KEY } })).toThrow(/binary/);
    expect(() => createGateway({ ...base, stamp: { url: "http://stamps.test/x", apiKey: API_KEY } })).toThrow(/https/);
    expect(() => createGateway({ ...base, stamp: { url: STAMP_URL, apiKey: "" } })).toThrow(/apiKey/);
    expect(() => createGateway({ ...base, stamp: { url: "http://localhost:8787/v1/stamp", apiKey: API_KEY } })).not.toThrow();
  });

  it("finds only this gateway's envelopes", () => {
    const mine = { vernot: 1, format: "NQ2", key_id: "a".repeat(64), wire: "AA" };
    const theirs = { ...mine, key_id: "b".repeat(64) };
    expect(ownEnvelopes({ x: [mine, { _meta: { "vernot/envelope": theirs } }], y: { metadata: { e: mine } } }, "a".repeat(64))).toHaveLength(2);
  });
});

describe("gateway Vernot-Receipt header (spec 10.4.2)", () => {
  const pointer = (r: StampRecord) => ({ message_sha256: r.message_sha256, log_id: r.receipt!.attestation.log_id, log_index: r.receipt!.attestation.log_index });

  for (const [kind, path, body] of [
    ["json", "/out/quote", { lane: "CHI-DAL" }],
    ["mcp", "/out/tools", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "quote", arguments: { lane: "X" } } }],
    ["a2a", "/out/agent", { jsonrpc: "2.0", id: 3, method: "message/send", params: { message: { messageId: "m_1", role: "ROLE_USER", parts: [{ text: "book" }] } } }],
  ] as const) {
    it(`required mode, ${kind}: the peer's reply points at its receipt, which verifies against the wire`, async () => {
      const t = await pair({ modeA: "required", modeB: "required" });
      const res = await t.post(t.gwA, path, body);
      expect(res.status).toBe(200);
      expect(t.resultsB).toHaveLength(1);
      const recB = t.resultsB[0];
      expect(t.peerReceipt.filter(Boolean).map((h) => parseReceiptHeader(h!))).toEqual([[pointer(recB)]]);
      // The pointer finds the receipt in the log, and it verifies against the wire B sent.
      const got = await t.svc.log.receipt(recB.receipt!.attestation.log_index);
      await allVerify(t, [{ ...recB, receipt: got }]);
    });
  }

  it("required mode: the local caller gets the pointer to its own request's receipt", async () => {
    const t = await pair({ modeA: "required" });
    const res = await t.post(t.gwA, "/out/quote", { lane: "CHI-DAL" });
    expect(res.status).toBe(200);
    expect(parseReceiptHeader(res.headers.get("vernot-receipt")!)).toEqual([pointer(t.resultsA[0])]);
    const signed = await t.post(t.gwA, "/v1/sign", { message: { content: "hello" }, to: t.b.keyId }, sign);
    expect(parseReceiptHeader(signed.headers.get("vernot-receipt")!)).toEqual([pointer(t.resultsA[1])]);
  });

  it("blind stamps are marked blind", async () => {
    const t = await pair({ modeA: "required", blindA: true });
    const res = await t.post(t.gwA, "/out/quote", { lane: "CHI-DAL" });
    expect(parseReceiptHeader(res.headers.get("vernot-receipt")!)).toEqual([{ ...pointer(t.resultsA[0]), blind: true }]);
  });

  it("best effort sends no pointer, only vernot-stamp: pending", async () => {
    const t = await pair();
    const res = await t.post(t.gwA, "/out/quote", { lane: "CHI-DAL" });
    expect(res.headers.get("vernot-stamp")).toBe("pending");
    expect(res.headers.get("vernot-receipt")).toBeNull();
    await t.drain();
    expect(t.peerReceipt).toEqual([null]);
  });
});
