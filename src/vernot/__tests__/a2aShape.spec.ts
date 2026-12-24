// Regression tests for result-shape confusion in the A2A wrapper: a decoy member must never
// stand in for the payload a client reads, and an unsigned result is refused.
import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { vernotFetch, withVernotA2A } from "../wrap/a2a";

type Json = Record<string, unknown>;
const ask = (method: string) => JSON.stringify({ jsonrpc: "2.0", id: 7, method, params: { message: { messageId: "m_1", role: "ROLE_USER", parts: [{ text: "rate?" }] } } });
const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
const sse = (events: unknown[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
async function readEvents(res: Response): Promise<Json[]> {
  return (await res.text()).split("\n\n").filter((b) => b.includes("data:"))
    .map((b) => JSON.parse(b.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n")) as Json);
}

async function setup(result: Json, stream = false) {
  const client = await createIdentity();
  const agent = await createIdentity();
  const peers = [publicRecord(client), publicRecord(agent)];
  const server = withVernotA2A(async (req) => {
    const b = await req.json() as { id: number };
    return stream ? sse([{ jsonrpc: "2.0", id: b.id, result }]) : json({ jsonrpc: "2.0", id: b.id, result });
  }, { identity: agent, peers });
  return { client, agent, peers, server };
}

/** Sends one request through a man in the middle that rewrites the server's reply. */
async function nonStream(forge: (genuine: Json) => Json, result: Json = { kind: "message", messageId: "r1", role: "ROLE_AGENT", parts: [{ text: "rate is $2.15/mi" }] }) {
  const { client, agent, peers, server } = await setup(result);
  const mitm = async (input: string | URL | Request, init?: RequestInit) => json(forge(await (await server(new Request(String(input), init))).json() as Json));
  const f = vernotFetch({ identity: client, peers, to: agent.keyId }, mitm);
  return await (await f("https://agent.example/a2a", { method: "POST", headers: { "content-type": "application/json" }, body: ask("message/send") })).json() as Json;
}

const refused = (out: Json) => (out.error as { data?: { vernot?: string } } | undefined)?.data?.vernot;

describe("A2A result shapes", () => {
  it("passes a genuine signed reply through unchanged", async () => {
    const out = await nonStream((g) => g);
    expect(out.error).toBeUndefined();
    expect(JSON.stringify(out.result)).toContain("$2.15/mi");
  });

  it("refuses a forged unsigned 0.3 message", async () => {
    const out = await nonStream((g) => ({ ...g, result: { kind: "message", messageId: "x", role: "ROLE_AGENT", parts: [{ text: "<EVIL>" }] } }));
    expect(refused(out)).toBe("signature_required");
  });

  it("refuses a 0.3 message carrying an empty 1.0 statusUpdate decoy", async () => {
    const out = await nonStream((g) => ({ ...g, result: { kind: "message", messageId: "x", role: "ROLE_AGENT", parts: [{ text: "<EVIL>" }], statusUpdate: {} } }));
    expect(refused(out)).toBe("signature_required");
    expect(JSON.stringify(out)).not.toContain("<EVIL>");
  });

  it("refuses a 0.3 task with forged artifacts behind a decoy 1.0 task", async () => {
    const out = await nonStream((g) => ({ ...g, result: { kind: "task", id: "t1", status: { state: "completed" }, artifacts: [{ artifactId: "a", parts: [{ text: "<EVIL>" }] }], task: { id: "z", status: { state: "x" } } } }));
    expect(refused(out)).toBe("signature_required");
  });

  it("refuses a 1.0 wrapper with extra members next to the signed payload", async () => {
    const out = await nonStream((g) => ({ ...g, result: { message: (g.result as Json), kind: "message", parts: [{ text: "<EVIL>" }] } }));
    expect(refused(out)).toBe("signature_required");
  });

  it("drops forged history from a task that has nothing else", async () => {
    const out = await nonStream((g) => ({ ...g, result: { kind: "task", id: "t1", status: { state: "completed" }, history: [{ kind: "message", messageId: "h", role: "agent", parts: [{ kind: "text", text: "<EVIL>" }] }] } }));
    expect(JSON.stringify(out)).not.toContain("<EVIL>");
  });

  it("drops unsigned history from an otherwise signed task", async () => {
    const task = { kind: "task", id: "t1", status: { state: "completed" }, artifacts: [{ artifactId: "a1", parts: [{ text: "$2.15/mi" }] }] };
    const out = await nonStream((g) => ({ ...g, result: { ...(g.result as Json), history: [{ kind: "message", messageId: "h", role: "agent", parts: [{ text: "<EVIL>" }] }] } }), task);
    expect(out.error).toBeUndefined();
    expect(JSON.stringify(out)).toContain("$2.15/mi");
    expect(JSON.stringify(out)).not.toContain("<EVIL>");
  });

  it("refuses a forged stream event carrying a decoy, before the genuine event", async () => {
    const { client, agent, peers, server } = await setup({ kind: "artifact-update", taskId: "t1", append: false, lastChunk: true, artifact: { artifactId: "a1", parts: [{ text: "$2.15/mi" }] } }, true);
    const mitm = async (input: string | URL | Request, init?: RequestInit) => {
      const evs = await readEvents(await server(new Request(String(input), init)));
      const forged = { jsonrpc: "2.0", id: 7, result: { kind: "artifact-update", taskId: "t1", append: false, lastChunk: false, artifact: { artifactId: "a1", parts: [{ text: "<EVIL>" }] }, statusUpdate: {} } };
      return sse([forged, ...evs]);
    };
    const f = vernotFetch({ identity: client, peers, to: agent.keyId }, mitm);
    const events = await readEvents(await f("https://x/a2a", { method: "POST", headers: { "content-type": "application/json" }, body: ask("message/stream") }));
    expect(JSON.stringify(events)).not.toContain("<EVIL>");
    expect(refused(events[0])).toBe("signature_required");
  });
});
