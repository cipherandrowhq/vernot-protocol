// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { createIdentity } from "@vernotprotocol/sdk";
import { VoiceHub, vapiHandler, retellFunction, retellWebhook, elevenLabsWebhookTool, elevenLabsPostCall } from "../src";

async function setup() {
  const ran: unknown[] = [];
  const hub = new VoiceHub({ agent: await createIdentity(), tools: { pay: { run: (a: unknown) => { ran.push(a); return { ok: 1 }; } } } });
  return { hub, ran };
}
const makers: Record<string, (hub: VoiceHub, o?: any) => unknown> = {
  vapiHandler: (h, o) => vapiHandler(h, o),
  retellFunction: (h, o) => retellFunction(h, o),
  retellWebhook: (h, o) => retellWebhook(h, o),
  elevenLabsWebhookTool: (h, o) => elevenLabsWebhookTool(h, "pay", o),
  elevenLabsPostCall: (h, o) => elevenLabsPostCall(h, o),
};

describe("webhook verification is required (fail closed)", () => {
  for (const [name, make] of Object.entries(makers)) {
    it(`${name}: no verifier throws at construction, naming the opt-out`, async () => {
      const { hub } = await setup();
      expect(() => make(hub)).toThrow(/verify function is required/);
      expect(() => make(hub, {})).toThrow(/unsafeSkipVerify/);
      expect(() => make(hub, { unsafeSkipVerify: false })).toThrow(/required/);
      expect(() => make(hub, { verify: "yes" })).toThrow(/must be a function/);
    });
    it(`${name}: a verifier or the opt-out constructs`, async () => {
      const { hub } = await setup();
      expect(() => make(hub, { verify: () => true })).not.toThrow();
      expect(() => make(hub, { unsafeSkipVerify: true })).not.toThrow();
    });
  }

  it("a rejected request runs no tool and stamps nothing (401)", async () => {
    const { hub, ran } = await setup();
    const v = vapiHandler(hub, { verify: () => false });
    const r = await v({ message: { type: "tool-calls", call: { id: "c1" }, toolCallList: [{ id: "t", function: { name: "pay", arguments: "{}" } }] } }, {});
    expect(r.status).toBe(401);
    const body = JSON.stringify({ name: "pay", args: {}, call: { call_id: "c2" } });
    expect((await retellFunction(hub, { verify: () => false })(body, "forged")).status).toBe(401);
    expect((await retellWebhook(hub, { verify: () => false })(JSON.stringify({ event: "call_ended", call: { call_id: "c2" } }))).status).toBe(401);
    expect((await elevenLabsWebhookTool(hub, "pay", { verify: () => false })({ conversation_id: "c3" }, {})).status).toBe(401);
    expect((await elevenLabsPostCall(hub, { verify: () => false })("{}", "x")).status).toBe(401);
    expect(ran).toEqual([]);
    expect(hub.open).toBe(0);
  });

  it("a throwing or rejecting verifier never lets the request through", async () => {
    const { hub, ran } = await setup();
    const h = retellFunction(hub, { verify: async () => { throw new Error("kms down"); } });
    await expect(h(JSON.stringify({ name: "pay", args: {}, call: { call_id: "k" } }), "s")).rejects.toThrow();
    expect(ran).toEqual([]);
  });

  it("the opt-out accepts unsigned requests", async () => {
    const { hub, ran } = await setup();
    const r = await retellFunction(hub, { unsafeSkipVerify: true })(JSON.stringify({ name: "pay", args: { n: 1 }, call: { call_id: "u1" } }));
    expect(r.status).toBe(200);
    expect(ran).toEqual([{ n: 1 }]);
  });
});
