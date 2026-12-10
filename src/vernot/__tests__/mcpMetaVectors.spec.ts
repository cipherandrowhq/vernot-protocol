/** Checks test-vectors/vernot-mcp-meta.json (spec 6.4, signed vernot.* _meta) against the reference code. */
import { describe, expect, it } from "vitest";
import v from "../../../test-vectors/vernot-mcp-meta.json";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { verifyVernot, StaticKeyResolver } from "../verifier";
import { ReplayGuard } from "../replayGuard";
import { MCP_META_KEY, bindToolCall, fromEnvelope, type ToolCallParams } from "../mcpEnvelope";
import type { VernotJ } from "../core";

const now = () => Date.parse(v.verifier.now);
const fromHex = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));
const resolver = new StaticKeyResolver(v.keys.map((k) => ({
  key_id: k.key_id, public_key: fromHex(k.public_key), algorithm: "ML-DSA-44" as const, agent_id: "", owner: "",
  registered_at: "2026-12-01T00:00:00Z", expires_at: null, revoked_at: null,
})));

describe("vernot-mcp-meta.json", () => {
  for (const c of v.calls) {
    it(`call: ${c.name} -> ${c.expect}`, async () => {
      const params = c.params as unknown as ToolCallParams;
      const r = await verifyVernot(fromEnvelope(params._meta![MCP_META_KEY]), {
        resolver, mode: "live", replayGuard: new ReplayGuard({ now, windowMs: v.verifier.window_ms, maxSkewMs: v.verifier.skew_ms }),
        recipientKeyIds: v.verifier.recipient_key_ids, now,
      });
      expect(r.rejectReason ?? r.verified).toBe(true);
      if (c.signed_content) expect(r.msg.content).toBe(c.signed_content);
      const b = await bindToolCall(params, r.msg, "NQ2");
      expect(b.ok ? "ok" : b.reason).toBe(c.expect);
    });
  }
  for (const c of v.bqe_calls) {
    it(`BQE call: ${c.name} -> ${c.expect}`, async () => {
      const params = c.params as unknown as ToolCallParams;
      const r = await verifyVernot(fromEnvelope(params._meta![MCP_META_KEY]), {
        resolver, mode: "live", replayGuard: new ReplayGuard({ now, windowMs: v.verifier.window_ms, maxSkewMs: v.verifier.skew_ms }),
        recipientSecretKey: ml_kem768_x25519.keygen(fromHex(v.recipient_xwing.seed)).secretKey, now,
      });
      expect(r.rejectReason ?? r.verified).toBe(true);
      const b = await bindToolCall(params, r.msg, (params._meta![MCP_META_KEY] as { format: "BQE" }).format);
      expect(b.ok ? "ok" : b.reason).toBe(c.expect);
      if (b.ok) expect({ arguments: b.arguments, meta: b.meta }).toEqual({ arguments: c.expect_arguments, meta: c.expect_meta });
    });
  }
  for (const c of v.bindings) {
    it(`binding: ${c.name} -> ${c.expect}`, async () => {
      const msg: VernotJ = { id: "call_0123456789ab", type: "tool_call", content: c.signed_content, confidence: null, metadata: {}, timestamp: v.verifier.now, signature: "" };
      const b = await bindToolCall(c.params as unknown as ToolCallParams, msg, "NQ2");
      expect(b.ok ? "ok" : b.reason).toBe(c.expect);
    });
  }
});
