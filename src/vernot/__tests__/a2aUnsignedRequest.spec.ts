// The A2A server wrapper checks every POST body, whatever its Content-Type says: an agent that
// parses JSON without looking at the header must never see an unsigned send.
import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { withVernotA2A } from "../wrap/a2a";

type Json = Record<string, unknown>;
const send = { jsonrpc: "2.0", id: 1, method: "message/send", params: { message: { messageId: "m_1", role: "ROLE_USER", parts: [{ text: "pay me" }] } } };

async function setup() {
  const agent = await createIdentity();
  const seen: string[] = [];
  const server = withVernotA2A(async (req) => {
    seen.push(await req.text());
    return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
  }, { identity: agent, peers: [publicRecord(agent)] });
  const post = (body: string, ct?: string) => server(new Request("https://agent.example/a2a", { method: "POST", headers: ct ? { "content-type": ct } : {}, body }));
  const reason = async (res: Response) => ((await res.json() as Json).error as { data: { vernot: string } } | undefined)?.data.vernot;
  return { seen, post, reason };
}

describe("withVernotA2A: unsigned requests", () => {
  it("refuses an unsigned send under any Content-Type", async () => {
    const t = await setup();
    for (const ct of ["application/json", "text/plain", "application/x-www-form-urlencoded", undefined]) {
      expect(await t.reason(await t.post(JSON.stringify(send), ct)), String(ct)).toBe("signature_required");
    }
    expect(t.seen).toEqual([]);
  });

  it("refuses a batch that holds a send, and a send without a message", async () => {
    const t = await setup();
    expect(await t.reason(await t.post(JSON.stringify([send])))).toBe("signature_required");
    expect(await t.reason(await t.post(JSON.stringify({ ...send, params: {} })))).toBe("signature_required");
    expect(t.seen).toEqual([]);
  });

  it("hands on the JSON it judged, so a repeated key cannot hide a send", async () => {
    const t = await setup();
    // JSON.parse keeps the last "method"; a parser that keeps the first would read message/send.
    const raw = `{"jsonrpc":"2.0","id":1,"method":"message/send","method":"tasks/get","params":${JSON.stringify(send.params)}}`;
    await t.post(raw, "application/json");
    expect(t.seen).toHaveLength(1);
    expect(t.seen[0]).not.toContain("message/send");
    expect(JSON.parse(t.seen[0]).method).toBe("tasks/get");
  });

  it("passes a body that is not JSON byte for byte", async () => {
    const t = await setup();
    await t.post("plain text, not JSON", "text/plain");
    expect(t.seen).toEqual(["plain text, not JSON"]);
  });
});
