// SPDX-License-Identifier: Apache-2.0
// The real @a2a-js/sdk client against a signed agent (no network). Skipped when the SDK is not installed;
// the daily integration check installs the newest one and refuses a skip.
import { describe, expect, it } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { vernotFetch, withVernotA2A } from "../wrap/a2a";

const optional = (name: string): Promise<any> => import(/* @vite-ignore */ name).catch(() => undefined);
const a2a = await optional("@a2a-js/sdk/client");

const card = { name: "rates", description: "x", version: "1", supportedInterfaces: [{ url: "https://agent.example/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
  capabilities: {}, defaultInputModes: ["text/plain"], defaultOutputModes: ["text/plain"], skills: [] };
const message = { message: { messageId: "m-1", role: 1, parts: [{ content: { $case: "text", value: "book CHI-DAL" } }] } };

describe.skipIf(!a2a).each(["binary", "json"] as const)("the official A2A client, %s", (format) => {
  const setup = async () => {
    const me = await createIdentity(), agent = await createIdentity({ hybrid: true }), peers = [publicRecord(me), publicRecord(agent)], seen: any[] = [];
    const handler = withVernotA2A(async (req: Request) => {
      const body: any = await req.json();
      seen.push(body);
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { message: { messageId: "reply-1", role: "ROLE_AGENT", parts: [{ text: "booked at 2.15" }] } } });
    }, { identity: agent, peers, format });
    const wire = (async (u: any, init: any) => handler(new Request(String(u), init))) as typeof fetch;
    const client = async (fetchImpl: typeof fetch) => new a2a.ClientFactory(a2a.ClientFactoryOptions.createFrom(a2a.ClientFactoryOptions.default, { transports: [new a2a.JsonRpcTransportFactory({ fetchImpl })] })).createFromAgentCard(card);
    return { seen, wire, client, signed: vernotFetch({ identity: me, peers, to: agent.keyId, format }, wire) as typeof fetch };
  };
  it("a signed message arrives and the signed reply comes back", async () => {
    const s = await setup();
    const res = await (await s.client(s.signed)).sendMessage(message);
    expect(JSON.stringify(s.seen[0].params.message.parts)).toContain("book CHI-DAL");
    expect(JSON.stringify(res)).toContain("booked at 2.15");
  });
  it("an unsigned message never reaches the agent", async () => {
    const s = await setup();
    await expect((await s.client(s.wire)).sendMessage(message)).rejects.toThrow();
    expect(s.seen).toEqual([]);
  });
});
