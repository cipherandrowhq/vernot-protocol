// Customer stamp rules: parsing per plan, and the refusal each rule gives on real wires.
import { describe, expect, it } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { blindStampRequest } from "../receipts/blind";
import { parseStampRules, ruleEntries, rulesTier, stampRuleRefusal, StampRulesError, RULE_ENTRY_LIMIT } from "../receipts/stampRules";
import type { VernotJ } from "../core";

const msg = (): VernotJ => ({ id: "req_rules0001", type: "agent_message", content: "hello", confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" });
const hex = (c: string) => c.repeat(64);
const NOON = Date.parse("2026-12-08T12:30:00Z");

async function wires() {
  const [a, b, other] = await Promise.all([1, 2, 3].map(() => generateMLDSA44KeyPair()));
  const full = await encodeVernotNQ2(msg(), a.secretKey, a.publicKey, b.keyId);
  return { a, b, other, full, blind: blindStampRequest(full, a.publicKey) };
}

describe("parseStampRules", () => {
  it("free and sandbox accounts get the signer allowlist only, up to 5 entries", () => {
    expect(parseStampRules({ signer_keys: [hex("a")] }, "basic")).toEqual({ signer_keys: [hex("a")] });
    expect(() => parseStampRules({ max_bytes: 100 }, "basic")).toThrow(/pay as you go/);
    expect(() => parseStampRules({ signer_keys: ["0", "1", "2", "3", "4", "5"].map(hex) }, "basic")).toThrow(/allows 5/);
  });
  it("pay as you go gets every type, counted per entry", () => {
    const r = parseStampRules({ signer_keys: [hex("A"), hex("a")], formats: ["NQ2"], max_bytes: 9000, hours_utc: { from: 22, to: 6 }, per_key_per_minute: 30 }, "payg")!;
    expect(r.signer_keys).toEqual([hex("a")]); // lower-cased and de-duplicated
    expect(ruleEntries(r)).toBe(5);
    expect(() => parseStampRules({ signer_keys: Array.from({ length: RULE_ENTRY_LIMIT.payg + 1 }, (_, i) => i.toString(16).padStart(64, "0")) }, "payg")).toThrow(/allows 50/);
  });
  it("refuses bad values and unknown rules; null or empty clears", () => {
    for (const bad of [{ signer_keys: ["xyz"] }, { formats: ["JSON"] }, { max_bytes: 0 }, { hours_utc: { from: 3, to: 3 } }, { per_key_per_minute: 1.5 }, { regex: ".*" }, []]) {
      expect(() => parseStampRules(bad, "enterprise")).toThrow(StampRulesError);
    }
    expect(parseStampRules(null, "basic")).toBeNull();
    expect(parseStampRules({ signer_keys: null }, "basic")).toBeNull();
  });
  it("tier comes from the plan and an active Enterprise order", () => {
    expect(rulesTier({ plan: "free" }, null)).toBe("basic");
    expect(rulesTier({ plan: "payg" }, { sandbox: { x: 1 } })).toBe("basic");
    expect(rulesTier({ plan: "payg" }, {})).toBe("payg");
    expect(rulesTier({ plan: "payg" }, { enterprise: { status: "active" } })).toBe("enterprise");
    expect(rulesTier({ plan: "payg" }, { enterprise: { status: "pending_review" } })).toBe("payg");
  });
});

describe("stampRuleRefusal", () => {
  it("signer allowlist: listed key passes, other keys are refused, full and blind alike", async () => {
    const w = await wires();
    expect(stampRuleRefusal({ signer_keys: [w.a.keyId] }, w.full, NOON).refusal).toBeNull();
    expect(stampRuleRefusal({ signer_keys: [w.a.keyId] }, w.blind, NOON).refusal).toBeNull();
    expect(stampRuleRefusal({ signer_keys: [w.other.keyId] }, w.full, NOON).refusal?.rule).toBe("signer_keys");
    expect(stampRuleRefusal({ signer_keys: [w.other.keyId] }, w.blind, NOON).refusal?.rule).toBe("signer_keys");
  });
  it("recipient allowlist refuses other recipients and requests with none (blind)", async () => {
    const w = await wires();
    expect(stampRuleRefusal({ recipient_keys: [w.b.keyId] }, w.full, NOON).refusal).toBeNull();
    expect(stampRuleRefusal({ recipient_keys: [w.other.keyId] }, w.full, NOON).refusal?.rule).toBe("recipient_keys");
    expect(stampRuleRefusal({ recipient_keys: [w.b.keyId] }, w.blind, NOON).refusal?.rule).toBe("recipient_keys");
  });
  it("formats, size and UTC hours (including a window that wraps past midnight)", async () => {
    const w = await wires();
    expect(stampRuleRefusal({ formats: ["NQ2"] }, w.full, NOON).refusal).toBeNull();
    expect(stampRuleRefusal({ formats: ["NQ3"] }, w.full, NOON).refusal?.rule).toBe("formats");
    expect(stampRuleRefusal({ max_bytes: w.full.length }, w.full, NOON).refusal).toBeNull();
    expect(stampRuleRefusal({ max_bytes: w.full.length - 1 }, w.full, NOON).refusal?.rule).toBe("max_bytes");
    expect(stampRuleRefusal({ hours_utc: { from: 9, to: 17 } }, w.full, NOON).refusal).toBeNull();
    expect(stampRuleRefusal({ hours_utc: { from: 22, to: 6 } }, w.full, NOON).refusal?.rule).toBe("hours_utc");
    expect(stampRuleRefusal({ hours_utc: { from: 22, to: 6 } }, w.full, Date.parse("2026-12-08T03:00:00Z")).refusal).toBeNull();
  });
  it("an unreadable request is refused when rules are set, and facts give the signer for the rate rule", async () => {
    const w = await wires();
    expect(stampRuleRefusal({ max_bytes: 10 }, new Uint8Array([0x11, 1, 2]), NOON).refusal?.rule).toBe("invalid_message");
    expect(stampRuleRefusal({ per_key_per_minute: 5 }, w.full, NOON).facts?.signerKeyId).toBe(w.a.keyId);
  });
});
