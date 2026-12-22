// SPDX-License-Identifier: Apache-2.0
// Slack signing, retries and Teams Bot Framework tokens against the kit's webhook checks.
import { describe, it, expect } from "vitest";
import { createIdentity } from "@vernotprotocol/sdk";
import { verifySlackSignature, ReplayGuard, slackEventKey, activityKey, verifyBotToken } from "../src/webhook";
import { slackRequest, slackSign, slackEvent, slackApprove, FakeBotIssuer } from "./sim/chat";
import { EmailTrail, chatDraft } from "../src";

const secret = "test-signing-secret-not-real";
const now = 1_800_000_000_000;
const v = (r: ReturnType<typeof slackRequest>, o: object = {}) => verifySlackSignature({ secret, timestamp: r.timestamp, signature: r.signature, body: r.body, now, ...o });

describe("Slack v0 signature", () => {
  const body = slackEvent("Ev1", "hello");
  it("S1 a good request passes", () => expect(v(slackRequest(secret, body, { ts: now / 1000 })).ok).toBe(true));
  it("S2 missing signature or timestamp is refused", () => {
    expect(verifySlackSignature({ secret, timestamp: undefined, signature: "v0=00", body, now }).ok).toBe(false);
    expect(verifySlackSignature({ secret, timestamp: "1", signature: undefined, body, now }).ok).toBe(false);
  });
  it("S3 forged signature, wrong secret and altered body are refused", () => {
    const r = slackRequest(secret, body, { ts: now / 1000 });
    expect(v({ ...r, signature: "v0=" + "0".repeat(64) }).ok).toBe(false);
    expect(v(slackRequest("other-secret", body, { ts: now / 1000 })).ok).toBe(false);
    expect(v({ ...r, body: body.replace("hello", "bye") }).ok).toBe(false);
  });
  it("S4 a timestamp older or newer than 5 minutes is refused, even if correctly signed", () => {
    expect(v(slackRequest(secret, body, { ts: now / 1000 - 301 })).ok).toBe(false);
    expect(v(slackRequest(secret, body, { ts: now / 1000 + 301 })).ok).toBe(false);
    expect(v(slackRequest(secret, body, { ts: now / 1000 - 299 })).ok).toBe(true);
  });
  it("S5 malformed timestamp and signature shapes are refused without throwing", () => {
    for (const ts of ["abc", "-5", "1e9", " 1", "", "99999999999999999999"]) expect(v({ ...slackRequest(secret, body), timestamp: ts, signature: slackSign(secret, ts, body) }).ok, ts).toBe(false);
    for (const sig of ["v0=zz", "v1=" + "0".repeat(64), "v0=" + "0".repeat(63), "", "v0=" + "A".repeat(64)]) expect(() => v({ ...slackRequest(secret, body, { ts: now / 1000 }), signature: sig })).not.toThrow();
  });
  it("S6 an empty secret never verifies anything", () => {
    const r = slackRequest("", body, { ts: now / 1000 });
    expect(verifySlackSignature({ secret: "", timestamp: r.timestamp, signature: r.signature, body, now }).ok).toBe(false);
  });
  it("S7 the comparison is constant-time (uses crypto.timingSafeEqual)", async () => {
    const src = (await import("node:fs")).readFileSync(new URL("../src/webhook.ts", import.meta.url), "utf8");
    expect(src).toMatch(/timingSafeEqual/);
    expect(src).not.toMatch(/signature\s*===|===\s*signature/);
  });
});

describe("replays and retries do not double-stamp", () => {
  it("S8 a Slack retry (same body, X-Slack-Retry-Num: 1) is the same event", () => {
    const g = new ReplayGuard();
    const a = slackRequest(secret, slackApprove("T1", "U1", "approve"), { ts: now / 1000 });
    const b = { ...slackRequest(secret, a.body, { ts: now / 1000 + 3 }), retryNum: 1 };
    expect(g.firstSeen(slackEventKey(a.body), now)).toBe(true);
    expect(g.firstSeen(slackEventKey(b.body), now + 3000)).toBe(false);
  });
  it("S9 Events API retries share event_id", () => {
    expect(slackEventKey(slackEvent("Ev9", "x"))).toBe(slackEventKey(slackEvent("Ev9", "x")));
    expect(slackEventKey(slackEvent("Ev9", "x"))).not.toBe(slackEventKey(slackEvent("Ev10", "x")));
  });
  it("S10 Teams redelivery of the same activity id is the same key", () => {
    const a = { id: "act1", channelId: "msteams", conversation: { id: "c1" } };
    expect(activityKey(a)).toBe(activityKey({ ...a }));
    expect(activityKey(a)).not.toBe(activityKey({ ...a, id: "act2" }));
    expect(activityKey(a)).not.toBe(activityKey({ ...a, conversation: { id: "c2" } }));
  });
  it("S11 the guard is bounded and expires keys", () => {
    const g = new ReplayGuard({ max: 100, ttlMs: 1000 });
    for (let i = 0; i < 10_000; i++) g.firstSeen("k" + i, now);
    expect(g.size).toBeLessThanOrEqual(100);
    expect(g.firstSeen("x", now)).toBe(true);
    expect(g.firstSeen("x", now + 5000)).toBe(true);
  });
  it("S12 a replayed approve webhook cannot stamp a second approval on the same trail", async () => {
    const agent = await createIdentity(), jane = await createIdentity();
    const t = EmailTrail.start({ agent });
    const d = chatDraft("hi");
    await t.drafted(d);
    let stamps = 0;
    const approve = () => t.reviewed({ approver: jane, decision: "approved", draft: d, final: d, sign: undefined }).then(() => { stamps++; });
    await approve();
    await expect(approve()).rejects.toThrow();
    expect(stamps).toBe(1);
    expect(t.trail.records.filter((r) => r.approval).length).toBe(1);
  });
});

describe("Teams / Bot Framework JWT", () => {
  const iss = new FakeBotIssuer();
  const claims = (o: object = {}) => ({ iss: "https://api.botframework.com", aud: "app-id-1", exp: now / 1000 + 600, nbf: now / 1000 - 60, ...o });
  const chk = (token: string, o: object = {}) => verifyBotToken(token, { keys: iss.jwks as any, audience: "app-id-1", issuer: "https://api.botframework.com", now, ...o });
  it("T1 a good token passes", async () => expect((await chk(iss.token(claims()))).ok).toBe(true));
  it("T2 alg none is refused", async () => expect((await chk(iss.token(claims(), { alg: "none" }))).ok).toBe(false));
  it("T3 alg HS256 (key confusion) is refused", async () => expect((await chk(iss.token(claims(), { alg: "HS256" }))).ok).toBe(false));
  it("T4 wrong audience, wrong issuer refused", async () => {
    expect((await chk(iss.token(claims({ aud: "someone-else" })))).ok).toBe(false);
    expect((await chk(iss.token(claims({ iss: "https://evil.example.com" })))).ok).toBe(false);
  });
  it("T5 expired, not yet valid, and no exp are refused", async () => {
    expect((await chk(iss.token(claims({ exp: now / 1000 - 1000 })))).ok).toBe(false);
    expect((await chk(iss.token(claims({ nbf: now / 1000 + 1000 })))).ok).toBe(false);
    const { exp: _e, ...noexp } = claims() as any;
    expect((await chk(iss.token(noexp))).ok).toBe(false);
  });
  it("T6 signed by another key, or unknown kid, refused", async () => {
    expect((await chk(iss.token(claims(), { key: iss.other() }))).ok).toBe(false);
    expect((await chk(iss.token(claims(), { kid: "nope" }))).ok).toBe(false);
  });
  it("T7 garbage and oversized tokens are refused without throwing", async () => {
    for (const t of ["", "a.b", "a.b.c.d", "....", "x".repeat(100_000), "e30.e30.e30", iss.token(claims()).slice(0, -5)]) expect((await chk(t)).ok, t.slice(0, 20)).toBe(false);
  });
  it("T8 an array aud containing ours passes; an empty one does not", async () => {
    expect((await chk(iss.token(claims({ aud: ["x", "app-id-1"] })))).ok).toBe(true);
    expect((await chk(iss.token(claims({ aud: [] })))).ok).toBe(false);
  });
});
