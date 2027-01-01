/**
 * Cases harness/fuzz/node-python.fuzz.ts found Node and Python deciding differently, pinned on the Node side.
 * kit/vernot-py/tests/test_node_python_edges.py holds the same cases: change both together.
 * Every object here is signed by a trusted key, so the check under test is the one that answers.
 */
import { describe, expect, it } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { createIdentity, publicRecord } from "../sdk";
import { StaticKeyResolver, verifyVernot } from "../verifier";
import { jcs } from "../jcs";
import { parseIJson } from "../ijson";
import { b64url } from "../mcpEnvelope";
import { DELEGATION_META_KEY, GRANT_CONTEXT, checkMessageDelegation, issueGrant, parseChain, signWithContext } from "../delegation";
import { APPROVAL_CONTEXT, signApproval, verifyApproval } from "../approval";
import { GRANT_REVOCATION_CONTEXT, GRANT_STATUS_CONTEXT, readGrantStatus, revokeGrant, verifyGrantRevocation } from "../grantRevocation";
import { parseAcceptance } from "../acceptance";
import { REGISTRY_SIG_CONTEXT, RevocationFeedClient, buildFeed, verifySignedRecord } from "../registryAuthority";
import { MemoryLogStore, TransparencyLog } from "../transparencyLog";
import { encodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import type { VernotJ } from "../core";

const T0 = Date.parse("2026-12-06T10:00:00.000Z"), now = () => T0, T = "2026-12-06T10:00:00.000Z";
const te = new TextEncoder();
const EMOJI = "\u{1f600}";
const nest = (n: number) => `${'{"a":'.repeat(n)}1${"}".repeat(n)}`;

const jane = await createIdentity(), bot = await createIdentity();
const resolver = new StaticKeyResolver([publicRecord(jane, "jane", "acme"), publicRecord(bot, "bot", "acme")]);
const registry = ml_dsa44.keygen(new Uint8Array(32).fill(9));

/** Puts `change` into a signed object and signs it again, as its own signer could. */
async function resign(o: object, change: object, context: Uint8Array): Promise<any> {
  const { sig: _, ...body } = { ...o, ...change } as Record<string, unknown>;
  let bytes: Uint8Array;
  try { bytes = te.encode(jcs(body)); } catch { bytes = te.encode(JSON.stringify(body)); }
  return { ...body, sig: b64url(await signWithContext(jane, bytes, context)) };
}
const byRegistry = (body: object, context: Uint8Array): any => ({ ...body, signature: b64url(ml_dsa44.sign(te.encode(jcs(body)), registry.secretKey, { context })) });

const grant = await issueGrant(jane, { subject: bot.keyId, scope: ["mcp:tool:*"], now });
const use = async (chainText: string, action: any = { action: "mcp:tool:pay", args: { amount: 5 } }) => {
  const r = await checkMessageDelegation({ metadata: { [DELEGATION_META_KEY]: chainText } } as unknown as VernotJ, bot.keyId, action, { resolver, trustedRoots: [jane.keyId], at: T0, required: true });
  return r.ok ? "ok" : r.reason;
};
const useGrant = async (change: object, action?: any) => use(JSON.stringify([await resign(grant, change, GRANT_CONTEXT)]), action);

describe("delegation grants", () => {
  it("counts lengths in UTF-16 code units", async () => {
    expect(await useGrant({ id: EMOJI.repeat(64) })).toBe("ok");
    expect(await useGrant({ id: EMOJI.repeat(65) })).toBe("delegation_invalid");
    expect(await useGrant({ principal: EMOJI.repeat(257) })).toBe("delegation_invalid");
    expect(await useGrant({ scope: ["mcp:tool:*", `mcp:${EMOJI.repeat(127)}`] })).toBe("delegation_invalid");
  });
  it.each(["\u001c", "\u0085", "\u00a0", "\ufeff"])("refuses white space %j in a scope or an action", async (c) => {
    expect(await useGrant({ scope: [`mcp:tool:a${c}`, "*"] })).toBe("delegation_invalid");
    expect(await useGrant({}, { action: `mcp:tool:a${c}` })).not.toBe("ok");
  });
  it.each([["2026-02-30T00:00:00.000Z", "2026-03-04T00:00:00.000Z"], ["1969-12-31T23:59:59.999Z", "1970-01-02T00:00:00.000Z"]])("refuses the time %s", async (not_before, expires_at) => {
    expect(await useGrant({ not_before, expires_at })).toBe("delegation_invalid");
  });
  it("refuses what is not I-JSON, without throwing", async () => {
    expect(await useGrant({ id: "\ud800" })).toBe("delegation_invalid");
    expect(await useGrant({ caveats: [{ type: "max", field: "/amount", value: 2 ** 60 }] })).toBe("delegation_invalid");
    expect(await useGrant({ caveats: [{ type: "new_rule", v: JSON.parse(nest(400)) }] })).toBe("delegation_invalid");
  });
  it("refuses very deep text, without throwing", () => {
    for (const t of ["[".repeat(30_000), `${"[".repeat(30_000)}${"]".repeat(30_000)}`, `[${nest(9000)}]`]) expect(parseChain(t)).toBeNull();
  });
  it("fails a limit on a list place thousands of digits long", async () => {
    expect(await useGrant({ caveats: [{ type: "max", field: `/l/${"9".repeat(5000)}`, value: 5 }] }, { action: "mcp:tool:pay", args: { l: [1] } })).toBe("delegation_caveat");
  });
  it("fails a limit on a number too large for a double", async () => {
    expect(await useGrant({ caveats: [{ type: "max", field: "/amount", value: 100 }] }, { action: "mcp:tool:pay", args: JSON.parse(`{"amount":${"1".repeat(400)}}`) })).toBe("delegation_caveat");
    expect(await useGrant({ caveats: [{ type: "in", field: "/amount", values: [5] }] }, { action: "mcp:tool:pay", args: JSON.parse(`{"amount":${"1".repeat(400)}}`) })).toBe("delegation_caveat");
  });
});

describe("approvals", () => {
  it("follows the same rules", async () => {
    const a = await signApproval(jane, { agent: bot.keyId, action: "mcp:tool:pay", target: "0".repeat(64), now });
    const check = async (change: object) => { const r = await verifyApproval(await resign(a, change, APPROVAL_CONTEXT), { resolver, approvers: [jane.keyId], at: T0 }); return r.ok ? "ok" : r.reason; };
    expect(await check({ id: EMOJI.repeat(64) })).toBe("ok");
    for (const bad of [{ id: EMOJI.repeat(65) }, { id: "\ud800" }, { action: "mcp:tool:a\u0085" }, { action: "mcp:tool:a\ufeff" }, { signed_at: "2026-02-30T00:00:00.000Z" }, { principal: EMOJI.repeat(257) }]) {
      expect(await check(bad), JSON.stringify(bad)).toBe("approval_invalid");
    }
  });
});

describe("grant revocations and status answers", () => {
  it("refuses an impossible date, a long id and a lone surrogate in a revocation", async () => {
    const r = await revokeGrant(jane, grant, { now });
    const check = async (change: object) => (await verifyGrantRevocation(await resign(r, change, GRANT_REVOCATION_CONTEXT), resolver)).ok;
    expect(await check({})).toBe(true);
    expect(await check({ grant_id: EMOJI.repeat(64) })).toBe(true);
    for (const bad of [{ signed_at: "2026-02-30T00:00:00.000Z" }, { grant_id: EMOJI.repeat(65) }, { grant_id: "\ud800" }]) expect(await check(bad), JSON.stringify(bad)).toBe(false);
  });
  it("treats a status answer with an impossible date as no answer", () => {
    const read = (s: object, issued_at = T) => readGrantStatus(byRegistry({ status: { issuer: jane.keyId, grant_id: grant.id, revoked: false, ...s }, issued_at }, GRANT_STATUS_CONTEXT), registry.publicKey, jane.keyId, grant.id, T0);
    expect(read({})).toBe("active");
    expect(read({ revoked: true, revoked_at: "2026-02-30T00:00:00.000Z" })).toBe("unavailable");
    expect(read({}, "2026-11-31T10:00:00.000Z")).toBe("unavailable");
  });
});

describe("signed acceptance", () => {
  const text = (o: object) => jcs({ v: 1, wire_sha256: "0".repeat(64), signer: "1".repeat(64), message_id: "m", decision: "accepted", ...o });
  it("counts in UTF-16 code units and refuses what is not I-JSON, without throwing", () => {
    expect(parseAcceptance(text({ message_id: EMOJI.repeat(64) }))).not.toBeNull();
    expect(parseAcceptance(text({ message_id: EMOJI.repeat(65) }))).toBeNull();
    expect(parseAcceptance(text({}).replace('"m"', '"\\ud800"'))).toBeNull();
    expect(parseAcceptance(nest(30_000))).toBeNull();
  });
});

describe("signed key records and the revocation feed", () => {
  it("refuses a malformed record without throwing", async () => {
    const record = { key_id: jane.keyId, public_key: b64url(jane.publicKey), algorithm: "ML-DSA-44", agent_id: "jane", owner: "acme", registered_at: T, expires_at: null, revoked_at: null };
    const check = (change: object, issued_at = T) => verifySignedRecord(byRegistry({ record: { ...record, ...change }, issued_at }, REGISTRY_SIG_CONTEXT), registry.publicKey, jane.keyId, T0);
    expect((await check({}))?.key_id).toBe(jane.keyId);
    for (const public_key of [5, null, "", "not base64url!"]) expect(await check({ public_key })).toBeNull();
    expect(await check({}, "2026-12-06T10:00:00Z")).toBeNull();
  });
  it("refuses a malformed feed page without throwing", async () => {
    const log = new TransparencyLog(new MemoryLogStore(), registry.secretKey, registry.publicKey, "vernot.dev/revocations", now);
    await log.append({ v: 1, type: "revocation", key_id: jane.keyId, revoked_at: T, logged_at: T });
    const first = await buildFeed(log, 0);
    await log.append({ v: 1, type: "revocation", key_id: bot.keyId, revoked_at: T, logged_at: T });
    const second = await buildFeed(log, 1);
    const apply = async (page: unknown) => {
      const c = new RevocationFeedClient(registry.publicKey, "vernot.dev/revocations", { now });
      expect((await c.apply(first)).ok).toBe(true);
      const r = await c.apply(page as typeof second);
      return r.ok ? "ok" : r.reason;
    };
    expect(await apply(second)).toBe("ok");
    expect(await apply({ ...second, entries: null })).toBe("missing_entries");
    expect(await apply({ ...second, entries: [null] })).toBe("out_of_order");
    expect(await apply({ ...second, consistency: undefined })).toBe("inconsistent");
    expect(await apply({ ...second, entries: [{ ...second.entries[0], proof: ["zz"] }] })).toBe("not_included");
  });
});

describe("messages", () => {
  it("reads a very long number in linear time", () => {
    const t = performance.now();
    expect(() => parseIJson(`1.${"0".repeat(1_000_000)}1`)).toThrow(/not exactly representable/);
    expect(parseIJson(`1.${"0".repeat(1_000_000)}`)).toBe(1);
    expect(performance.now() - t).toBeLessThan(2000);
  });
  it("names an NQ wire too short for its recipient field truncated", async () => {
    const wire = new Uint8Array(4 + 32 + 2420); wire[0] = 0x11;
    expect(await verifyVernot(wire, { resolver, mode: "archive" })).toMatchObject({ verified: false, rejectReason: "truncated" });
  });
  it("does not encrypt an integer the receiver could not read exactly (spec 9.2)", async () => {
    const msg: VernotJ = { id: "req_0123456789ab", type: "agent_message", content: "hi", confidence: null, metadata: { n: 2 ** 60 }, timestamp: T, signature: "" };
    await expect(encodeVernotBQE(msg, jane.secretKey, jane.publicKey, generateBQERecipientKeyPair().publicKey, { suite: 0x02 })).rejects.toThrow(/send it as a string/);
  });
});
