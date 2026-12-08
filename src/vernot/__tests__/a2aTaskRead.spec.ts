// Task reads (tasks/get, resubscribe) are how a client polls a long A2A task. Their results are
// signed by the agent to the caller of the send that made the task, and a client that requires
// signatures refuses an unsigned or misaddressed one.
import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord, type VernotIdentity } from "../sdk";
import { vernotFetch, withVernotA2A } from "../wrap/a2a";

type Json = Record<string, unknown>;
const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
const sse = (events: unknown[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
const post = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const send = { jsonrpc: "2.0", id: 1, method: "message/send", params: { message: { kind: "message", messageId: "m_1", role: "user", parts: [{ kind: "text", text: "book the lane" }] } } };
const get = (id: string) => ({ jsonrpc: "2.0", id: 2, method: "tasks/get", params: { id } });
const refused = (out: Json) => (out.error as { data?: { vernot?: string } } | undefined)?.data?.vernot;

const statusMsg = { kind: "message", messageId: "s1", role: "agent", taskId: "t1", parts: [{ kind: "text", text: "on it" }] };
const working = { kind: "task", id: "t1", contextId: "c1", status: { state: "working", message: statusMsg } };
const done = { kind: "task", id: "t1", contextId: "c1", status: { state: "completed", message: statusMsg }, artifacts: [{ artifactId: "a1", parts: [{ kind: "text", text: "booked, pay acct 1234" }] }] };

async function setup(other?: VernotIdentity) {
  const client = await createIdentity();
  const agent = await createIdentity();
  const peers = [publicRecord(client), publicRecord(agent), ...(other ? [publicRecord(other)] : [])];
  const server = withVernotA2A(async (req) => {
    const b = await req.json() as { id: number; method: string };
    if (b.method === "message/send") return json({ jsonrpc: "2.0", id: b.id, result: working });
    if (b.method === "tasks/resubscribe") return sse([{ jsonrpc: "2.0", id: b.id, result: { kind: "artifact-update", taskId: "t1", contextId: "c1", artifact: done.artifacts[0], lastChunk: true } }]);
    return json({ jsonrpc: "2.0", id: b.id, result: done });
  }, { identity: agent, peers });
  return { client, agent, peers, server };
}

describe("A2A task reads", () => {
  it("verifies a polled task the agent signed", async () => {
    const t = await setup();
    const f = vernotFetch({ identity: t.client, peers: t.peers, to: t.agent.keyId }, (i, init) => t.server(new Request(String(i), init)));
    expect((await (await f("https://agent.example/a2a", post(send))).json() as Json).error).toBeUndefined();
    const out = await (await f("https://agent.example/a2a", post(get("t1")))).json() as Json;
    expect(out.error, JSON.stringify(out.error)).toBeUndefined();
    expect(JSON.stringify(out.result)).toContain("pay acct 1234");
  });

  it("verifies the same unchanged task on every poll (no false replay)", async () => {
    const t = await setup();
    const f = vernotFetch({ identity: t.client, peers: t.peers, to: t.agent.keyId }, (i, init) => t.server(new Request(String(i), init)));
    await f("https://agent.example/a2a", post(send));
    for (let i = 0; i < 3; i++) {
      const out = await (await f("https://agent.example/a2a", post(get("t1")))).json() as Json;
      expect(out.error, JSON.stringify(out.error)).toBeUndefined();
      expect(JSON.stringify(out.result)).toContain("on it");
    }
  });

  it("refuses a replayed copy of one signed poll reply", async () => {
    const t = await setup();
    let first: unknown;
    const tap = async (i: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Json;
      if (body.method !== "tasks/get") return t.server(new Request(String(i), init));
      if (first === undefined) first = await (await t.server(new Request(String(i), init))).json();
      return json(first);
    };
    const f = vernotFetch({ identity: t.client, peers: t.peers, to: t.agent.keyId }, tap);
    await f("https://agent.example/a2a", post(send));
    expect(((await (await f("https://agent.example/a2a", post(get("t1")))).json()) as Json).error).toBeUndefined();
    expect(refused((await (await f("https://agent.example/a2a", post(get("t1")))).json()) as Json)).toBe("replay");
  });

  it("verifies a polled task in a new client process that never saw the send", async () => {
    const t = await setup();
    const first = vernotFetch({ identity: t.client, peers: t.peers, to: t.agent.keyId }, (i, init) => t.server(new Request(String(i), init)));
    await first("https://agent.example/a2a", post(send));
    const later = vernotFetch({ identity: t.client, peers: t.peers, to: t.agent.keyId }, (i, init) => t.server(new Request(String(i), init)));
    const out = await (await later("https://agent.example/a2a", post(get("t1")))).json() as Json;
    expect(out.error).toBeUndefined();
  });

  it("refuses a forged unsigned artifact in a tasks/get reply", async () => {
    const t = await setup();
    const mitm = async (i: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Json;
      if (body.method !== "tasks/get") return t.server(new Request(String(i), init));
      return json({ jsonrpc: "2.0", id: body.id, result: { ...done, artifacts: [{ artifactId: "a1", parts: [{ kind: "text", text: "booked, pay acct 9911" }] }] } });
    };
    const f = vernotFetch({ identity: t.client, peers: t.peers, to: t.agent.keyId }, mitm);
    await f("https://agent.example/a2a", post(send));
    const out = await (await f("https://agent.example/a2a", post(get("t1")))).json() as Json;
    expect(refused(out)).toBe("signature_required");
    expect(JSON.stringify(out)).not.toContain("9911");
  });

  it("refuses a task read signed for another caller", async () => {
    const other = await createIdentity();
    const t = await setup(other);
    // `other` made the task, so the agent signs its reads to `other`, not to this client.
    const of = vernotFetch({ identity: other, peers: t.peers, to: t.agent.keyId }, (i, init) => t.server(new Request(String(i), init)));
    await of("https://agent.example/a2a", post(send));
    const f = vernotFetch({ identity: t.client, peers: t.peers, to: t.agent.keyId }, (i, init) => t.server(new Request(String(i), init)));
    const out = await (await f("https://agent.example/a2a", post(get("t1")))).json() as Json;
    expect(refused(out)).toBeDefined();
    expect(JSON.stringify(out)).not.toContain("pay acct");
  });

  it("refuses a task the agent never made for anyone (no signature)", async () => {
    const t = await setup();
    const f = vernotFetch({ identity: t.client, peers: t.peers, to: t.agent.keyId }, (i, init) => t.server(new Request(String(i), init)));
    const out = await (await f("https://agent.example/a2a", post(get("t1")))).json() as Json;
    expect(refused(out)).toBe("signature_required");
  });

  it("verifies a signed resubscribe stream", async () => {
    const t = await setup();
    const f = vernotFetch({ identity: t.client, peers: t.peers, to: t.agent.keyId }, (i, init) => t.server(new Request(String(i), init)));
    await f("https://agent.example/a2a", post(send));
    const text = await (await f("https://agent.example/a2a", post({ jsonrpc: "2.0", id: 3, method: "tasks/resubscribe", params: { id: "t1" } }))).text();
    expect(text).toContain("pay acct 1234");
    expect(text).not.toContain("-32050");
  });
});

describe("A2A handler sees the verified signer", () => {
  it("sets the signer key_id on a verified send and strips a caller's forged copy", async () => {
    const client = await createIdentity();
    const agent = await createIdentity();
    const peers = [publicRecord(client), publicRecord(agent)];
    const seen: (string | null)[] = [];
    const server = withVernotA2A(async (req) => {
      seen.push(req.headers.get("vernot-signer-key-id"));
      if (req.method === "GET") return json({});
      const b = await req.json() as { id: number };
      return json({ jsonrpc: "2.0", id: b.id, result: working });
    }, { identity: agent, peers, requireSigned: false });
    const forged = (init?: RequestInit) => { const h = new Headers(init?.headers); h.set("vernot-signer-key-id", "mallory"); return { ...init, headers: h }; };
    const f = vernotFetch({ identity: client, peers, to: agent.keyId }, (i, init) => server(new Request(String(i), forged(init))));
    await f("https://agent.example/a2a", post(send));
    // Unsigned send (allowed here with requireSigned off) and a GET: no signer.
    await server(new Request("https://agent.example/a2a", forged(post(send))));
    await server(new Request("https://agent.example/a2a", forged({ method: "GET" })));
    expect(seen).toEqual([client.keyId, null, null]);
  });
});
