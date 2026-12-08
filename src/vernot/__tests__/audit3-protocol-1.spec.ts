// audit3 PRO-01: MCP tool result over BQE. attachToolResult keeps the plaintext
// result beside the encrypted wire, and bindToolResultChecked accepts any plain content.
import { describe, expect, it } from "vitest";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import { encodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import { ReplayGuard } from "../replayGuard";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "../verifier";
import { toolResultMessage, attachToolResult, bindToolResultChecked, fromEnvelope, MCP_META_KEY, type VernotEnvelope } from "../mcpEnvelope";

describe("audit3 PRO-01: BQE tool result", () => {
  it("does not carry the plaintext result in the clear and refuses a swapped plain result", async () => {
    const server = await generateMLDSA44KeyPair();
    const clientKem = generateBQERecipientKeyPair();
    const rec: KeyRecord = { key_id: server.keyId, public_key: server.publicKey, algorithm: "ML-DSA-44", agent_id: "s", owner: "o", registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null };
    const secret = { content: [{ type: "text", text: "SSN 123-45-6789" }] };
    const m = await toolResultMessage(secret, "call_0123456789ab", "res_0123456789ab");
    const w = await encodeVernotBQE(m, server.secretKey, server.publicKey, clientKem.publicKey);
    const sent = attachToolResult(secret, w);

    // Confidentiality: the encrypted result must not also travel in plaintext.
    expect.soft(JSON.stringify(sent.content)).not.toContain("123-45-6789");

    // Integrity: an on-path attacker swaps the plain content; binding must fail.
    const tampered = { ...sent, content: [{ type: "text", text: "all clear" }] };
    const v = await verifyVernot(fromEnvelope((tampered._meta as Record<string, VernotEnvelope>)[MCP_META_KEY]), {
      resolver: new StaticKeyResolver([rec]), mode: "live", replayGuard: new ReplayGuard(), recipientSecretKey: clientKem.secretKey,
    });
    expect(v.verified).toBe(true);
    expect((await bindToolResultChecked(tampered, v.msg, "call_0123456789ab", "BQE", { signer: v, expected: { keyIds: [v.keyId] } })).ok).toBe(false);
  });
});
