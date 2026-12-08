/** General agent message types (spec 5.1, 0x30–0x3A) sign and verify like any other type. */
import { describe, expect, it } from "vitest";
import { TYPE_MAP, REVERSE_TYPE } from "../codebook";
import { encodeVernotNQ, decodeVernotNQ, generateMLDSA44KeyPair } from "../encoderNQ";

const GENERAL: Record<string, number> = {
  agent_message: 0x30, agent_output: 0x31, tool_call: 0x32, tool_result: 0x33,
  task_request: 0x34, task_update: 0x35, task_result: 0x36, handoff: 0x37,
  approval_request: 0x38, approval_granted: 0x39, approval_denied: 0x3a,
};

describe("general agent types", () => {
  it("are registered with their codes", () => {
    for (const [name, code] of Object.entries(GENERAL)) {
      expect(TYPE_MAP[name]).toBe(code);
      expect(REVERSE_TYPE[code]).toBe(name);
    }
  });

  it("round-trip through NQ", async () => {
    const k = await generateMLDSA44KeyPair();
    for (const type of Object.keys(GENERAL)) {
      const msg = { id: `msg_${"0".repeat(32)}`, type, content: `a ${type}`, confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" };
      const r = await decodeVernotNQ(await encodeVernotNQ(msg, k.secretKey, k.publicKey), k.publicKey);
      expect(r.verified).toBe(true);
      expect(r.msg.type).toBe(type);
    }
  });
});
