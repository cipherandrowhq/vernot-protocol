// SPDX-License-Identifier: Apache-2.0
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Stamper, createIdentity, publicRecord, verifyTrail, type TrailRecord } from "@vernotprotocol/sdk";
import { attioWebhook, chatbaseActions, type AttioOptions, type ChatbaseOptions } from "../src/index";

const identity = await createIdentity();
const peers = [publicRecord(identity)];
const secret = "a-long-made-up-secret";
const stamping = () => new Stamper({
  apiUrl: "https://api.vernot.test", apiKey: "k", signerPublicKey: identity.publicKey,
  fetch: (async () => new Response(JSON.stringify({ stamped: true, receipt: { id: "r1" } }))) as typeof fetch,
});
const refusing = () => new Stamper({
  apiUrl: "https://api.vernot.test", apiKey: "k", signerPublicKey: identity.publicKey,
  fetch: (async () => new Response(JSON.stringify({ stamped: false, reject_reason: "key_unknown" }), { status: 403 })) as typeof fetch,
});

describe("chatbaseActions", () => {
  const setup = (o: Partial<ChatbaseOptions> = {}) => {
    const records: TrailRecord[] = [], ran: unknown[] = [];
    const handle = chatbaseActions({
      identity, secret, onRecord: (r) => { records.push(r); }, ...o,
      actions: {
        issue_refund: async (a) => { ran.push(a); if (a.orderId === "bad") throw new Error("no such order"); return { refunded: a.orderId }; },
        big: () => "x".repeat(30_000),
        long: () => ({ id: 2 ** 60 }),
        odd: () => ({ n: 1n }),
      },
    });
    const post = (name: string, body: unknown, token = secret) => handle(new Request(`https://you.example/actions/${name}`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body),
    }));
    return { records, ran, handle, post };
  };

  it("signs the call and the answer, and keeps the conversation id out of the arguments", async () => {
    const { records, ran, post } = setup();
    const res = await post("issue_refund", { orderId: "A-1042", conversationId: "c1" });
    expect([res.status, await res.json()]).toEqual([200, { refunded: "A-1042" }]);
    expect(ran).toEqual([{ orderId: "A-1042" }]);
    expect((await verifyTrail(records, peers)).ok).toBe(true);
    expect(records.map((r) => r.kind)).toEqual(["tool_call", "tool_result"]);
  });
  it("runs and signs nothing for a wrong secret, an unknown action or a bad body", async () => {
    const { records, ran, post } = setup();
    expect((await post("issue_refund", {}, "wrong")).status).toBe(401);
    expect((await post("constructor", {})).status).toBe(404);
    expect((await post("issue_refund", "{")).status).toBe(400);
    expect((await post("issue_refund", [1])).status).toBe(400);
    expect(records.length + ran.length).toBe(0);
  });
  it("reads a GET action's query, and signs an error as one", async () => {
    const { records, handle, post } = setup();
    const got = await handle(new Request("https://you.example/actions/issue_refund?orderId=A-7", { headers: { authorization: `Bearer ${secret}` } }));
    expect(await got.json()).toEqual({ refunded: "A-7" });
    expect((await post("issue_refund", { orderId: "bad" })).status).toBe(500);
    expect(records).toHaveLength(4);
  });
  it("says the action ran when its answer cannot be sent, and does not sign that as a failure", async () => {
    const { records, post } = setup();
    for (const [name, note] of [["big", "20 KB"], ["odd", "JSON"]]) {
      const res = await post(name, {});
      expect(res.status).toBe(200);
      expect((await res.json()).note).toContain(note);
    }
    expect(records).toHaveLength(4);
    expect(records.filter((r) => /"isError":true/.test(JSON.stringify(r)))).toEqual([]);
  });
  it("signs an answer with a number JSON cannot carry exactly", async () => {
    const { records, post } = setup();
    expect((await post("long", {})).status).toBe(200);
    expect((await verifyTrail(records, peers)).unansweredCalls).toEqual([]);
  });
  it("answers 404 for a badly encoded name", async () => { expect((await setup().post("%ZZ", {})).status).toBe(404); });
  it("does not run the action when a required stamp is refused, or the record cannot be saved", async () => {
    const a = setup({ stamper: refusing(), stamp: "required" });
    expect((await a.post("issue_refund", { orderId: "A-1" })).status).toBe(503);
    const b = setup({ onRecord: () => { throw new Error("disk full"); } });
    expect((await b.post("issue_refund", { orderId: "A-1" })).status).toBe(503);
    const c = setup({ stamper: stamping(), onRecord: () => { throw new Error("disk full"); } });
    expect((await c.post("issue_refund", { orderId: "A-1" })).status).toBe(503);
    expect([...a.ran, ...b.ran, ...c.ran]).toEqual([]);
  });
  it("refuses a short secret", () => { expect(() => setup({ secret: "short" })).toThrow(TypeError); });
});

describe("attioWebhook", () => {
  const setup = (o: Partial<AttioOptions> = {}) => {
    const records: TrailRecord[] = [];
    const handle = attioWebhook({ identity, secret, onRecord: (r) => { records.push(r); }, ...o });
    const event = JSON.stringify({ webhook_id: "w1", events: [{ event_type: "record.updated", id: { workspace_id: "ws", record_id: "r" }, actor: { type: "workspace-member", id: "m" } }] });
    const send = (key = "d1", body = event, sig = createHmac("sha256", secret).update(event).digest("hex")) =>
      handle(new Request("https://you.example/attio", { method: "POST", headers: { "attio-signature": sig, "idempotency-key": key }, body }));
    return { records, send, event };
  };

  it("signs an event once, also when copies arrive together", async () => {
    const { records, send } = setup();
    const all = await Promise.all([send(), send(), send("d2")]);
    expect(all.map((r) => r.status)).toEqual([200, 200, 200]);
    await send();
    expect(records).toHaveLength(2);
    expect((await verifyTrail([records[0]], peers)).ok).toBe(true);
  });
  it("refuses a changed body or a wrong signature", async () => {
    const { records, send, event } = setup();
    expect((await send("d1", event.replace("updated", "deleted"))).status).toBe(401);
    expect((await send("d1", event, "zz")).status).toBe(401);
    expect(records).toEqual([]);
  });
  it("stops reading a body that is over the limit, with no content-length", async () => {
    let sent = 0;
    const body = new ReadableStream({ pull(c) { if (++sent > 1000) c.close(); else c.enqueue(new Uint8Array(1024)); } });
    const handle = attioWebhook({ identity, secret, onRecord: () => {}, maxBodyBytes: 10_000 });
    expect((await handle(new Request("https://you.example/attio", { method: "POST", body, duplex: "half" } as RequestInit))).status).toBe(413);
    expect(sent).toBeLessThan(20);
  });
  it.each([undefined, stamping()])("asks Attio to send again when it could not save, and then signs it", async (stamper) => {
    let broken = true;
    const saved: TrailRecord[] = [];
    const { send } = setup({ ...(stamper ? { stamper } : {}), onRecord: (r) => { if (broken) throw new Error("db down"); saved.push(r); } });
    expect((await send()).status).toBe(503);
    broken = false;
    expect((await send()).status).toBe(200);
    expect(saved).toHaveLength(1);
  });
  it("signs an event with a number JSON cannot carry exactly", async () => {
    const { records, send } = setup(), body = '{"id":1234567890123456789}';
    expect((await send("d9", body, createHmac("sha256", secret).update(body).digest("hex"))).status).toBe(200);
    expect(records).toHaveLength(1);
  });
  it("uses the shared record of what is done", async () => {
    const { records, send } = setup({ seen: (k) => k === "d1" });
    await send("d1");
    expect(records).toEqual([]);
  });
});
