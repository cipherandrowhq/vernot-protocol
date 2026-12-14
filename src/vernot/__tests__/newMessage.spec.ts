// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord, vernot, newMessage, nowIso, MESSAGE_TYPES } from "../index";

describe("newMessage", () => {
  it("builds a message that signs and verifies with no other fields", async () => {
    const me = await createIdentity();
    const them = await createIdentity();
    const peers = [publicRecord(me, "a", "o"), publicRecord(them, "b", "o")];
    const env = await vernot({ identity: me, peers }).sign(newMessage("task_request", "Order 40 units"), them.keyId);
    const r = await vernot({ identity: them, peers }).verify(env, { from: me.keyId });
    expect(r.verified).toBe(true);
    expect(r.msg.content).toBe("Order 40 units");
  });

  it("carries structured content as JSON text and keeps metadata", async () => {
    const order = { sku: "1182", qty: 40, price: 12.5 };
    const m = newMessage("tool_call", JSON.stringify(order), { metadata: { tool: "place_order" }, confidence: 0.9 });
    expect(JSON.parse(m.content)).toEqual(order);
    expect(m.metadata).toEqual({ tool: "place_order" });
    expect(m.confidence).toBe(0.9);
    expect(m.signature).toBe("");
  });

  it("uses the one accepted timestamp form", () => {
    expect(nowIso(0)).toBe("1970-01-01T00:00:00.000Z");
    expect(newMessage("agent_message", "hi").timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it("names the allowed types when the type is unknown", () => {
    expect(MESSAGE_TYPES).toContain("task_request");
    expect(() => newMessage("whatever", "x")).toThrow(/unknown type "whatever".*task_request/);
  });

  it("refuses non-string content with a hint", () => {
    expect(() => newMessage("agent_message", { a: 1 } as unknown as string)).toThrow(/JSON.stringify/);
  });
});
