// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { createIdentity } from "@vernotprotocol/sdk";
import { createHash, generateKeyPairSync, sign, randomBytes, type KeyObject } from "node:crypto";
import {
  VernotLine, OneTimeCode, PasskeyProof, MemoryPasskeyStore, twilioSms, spokenDigits, passkeyChallenge, verifyPasskeyEvidence,
  passkeyEvidenceSha256, type RelaySetup, type PasskeyEvidence,
} from "../src";

const setup: RelaySetup = { type: "setup", callSid: "CA9", direction: "inbound", from: "+14155550123", to: "+14155550000" };
const RP = "voice.example.com", ORIGIN = "https://voice.example.com";
const b64u = (b: Buffer) => b.toString("base64url");

async function mk(proof: any) { return new VernotLine({ agent: await createIdentity(), approver: await createIdentity(), proof }); }

describe("shared vectors", () => {
  // The same two constants are asserted in kit/vernot-py/tests/test_twilio_proof.py.
  it("challenge and evidence hash match Python", () => {
    expect(passkeyChallenge("a".repeat(64), "b".repeat(32)).toString("hex")).toBe("9b4eceb2467d2fadbe0de3d507bd76b078551467241d9b9f34ae165b68e6727a");
    const e = { wire: "a".repeat(64), nonce: "b".repeat(32), credential: { id: "cid" }, authenticatorData: "ad", clientDataJSON: "cd", signature: "sg" } as any;
    expect(passkeyEvidenceSha256(e)).toBe("ef4047d665f55e7f52575e413a553006e6c418605509f3bd1fdbbd0674e10d69");
  });
});

describe("OneTimeCode", () => {
  it("spoken digits", () => {
    expect(spokenDigits("one two 3, four-five six")).toBe("123456");
    expect(spokenDigits("oh seven")).toBe("07");
  });

  it("holds the call, runs it only after the right code, and records method one_time_code", async () => {
    let sent = ""; const proof = new OneTimeCode({ deliver: (c) => { sent = c; } });
    const l = await mk(proof); const call = l.call(setup); let ran = 0;
    const pay = call.tool("transfer_funds", () => { ran++; return "ok"; }, { approval: true });
    const held = await pay({ amount: 5 });
    expect(held.status).toBe("needs_confirmation");
    expect(sent).toMatch(/^\d{6}$/);
    const wrong = sent === "999999" ? "000000" : "999999";
    expect((await call.confirm(wrong)).status).toBe("refused");
    expect(ran).toBe(0);
    expect((await call.confirm(sent.split("").join(" "))).status).toBe("done");
    expect(ran).toBe(1);
    const { report, shareable } = await call.close();
    expect(report.ok).toBe(true);
    expect(report.approvals[0]).toMatchObject({ decision: "approved", verified: true });
    expect(JSON.stringify(shareable)).not.toContain(sent);
    expect(call.trail.records.find((r) => r.kind === "approval_granted")!.approval).toMatchObject({ method: "one_time_code" });
  });

  it("three wrong codes deny the call: recorded as declined, the tool never runs, the record still verifies", async () => {
    const proof = new OneTimeCode({ deliver: () => {} });
    const l = await mk(proof); const call = l.call(setup); let ran = 0;
    await call.tool("transfer_funds", () => { ran++; }, { approval: true })({});
    expect((await call.confirm("000001")).status).toBe("refused");
    expect((await call.confirm("000002")).status).toBe("refused");
    expect(await call.confirm("000003")).toMatchObject({ status: "denied", reason: "too_many_tries" });
    expect(await call.confirm("000004")).toEqual({ status: "error", error: "nothing_pending" });
    expect(ran).toBe(0);
    const { report } = await call.close();
    expect(report.ok).toBe(true);
    expect(call.trail.records.map((r) => r.kind)).toContain("approval_denied");
  });

  it("an expired code is denied", async () => {
    let t = 1_000_000; let code = "";
    const proof = new OneTimeCode({ deliver: (c) => { code = c; }, now: () => t, ttlMs: 1000 });
    const l = await mk(proof); const call = l.call(setup);
    await call.tool("x", () => 1, { approval: true })({});
    t += 5000;
    expect(await call.confirm(code)).toMatchObject({ status: "denied", reason: "expired" });
  });

  it("a failed delivery records an error result and nothing runs", async () => {
    const proof = new OneTimeCode({ deliver: () => { throw new Error("sms down"); } });
    const l = await mk(proof); const call = l.call(setup); let ran = 0;
    const out = await call.tool("x", () => { ran++; }, { approval: true })({});
    expect(out.status).toBe("error"); expect(ran).toBe(0);
    expect((await call.close()).report.ok).toBe(true);
  });

  it("twilioSms posts to the Messages endpoint with basic auth", async () => {
    let seen: any;
    const send = twilioSms({ accountSid: "ACx", authToken: "tok", from: "+1800" }, (async (u: any, init: any) => { seen = { u, init }; return { ok: true, status: 201 }; }) as any);
    await send("+1415", "code 123");
    expect(seen.u).toBe("https://api.twilio.com/2010-04-01/Accounts/ACx/Messages.json");
    expect(seen.init.body).toContain("To=%2B1415");
    expect(seen.init.headers.authorization).toBe("Basic " + Buffer.from("ACx:tok").toString("base64"));
  });
});

// A phone, in software: an ES256 passkey that signs like an authenticator.
function phone(o: { origin?: string; rpId?: string; flags?: number; count?: number } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const id = b64u(randomBytes(16));
  let n = o.count ?? 1;
  return {
    id, alg: -7, publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    assert(challenge: string, over: { origin?: string; flags?: number; key?: KeyObject } = {}) {
      const rpHash = createHash("sha256").update(o.rpId ?? RP).digest();
      const cnt = Buffer.alloc(4); cnt.writeUInt32BE(n++);
      const authData = Buffer.concat([rpHash, Buffer.from([over.flags ?? o.flags ?? 0x05]), cnt]);
      const cdj = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin: over.origin ?? o.origin ?? ORIGIN }));
      const sig = sign("sha256", Buffer.concat([authData, createHash("sha256").update(cdj).digest()]), { key: over.key ?? privateKey, dsaEncoding: "der" });
      return { id, authenticatorData: b64u(authData), clientDataJSON: b64u(cdj), signature: b64u(sig) };
    },
  };
}

async function held(phoneOpts = {}) {
  const store = new MemoryPasskeyStore(); const sent: string[] = [];
  const proof = new PasskeyProof({ rpId: RP, origin: ORIGIN, store, deliver: (u) => { sent.push(u); } });
  const l = await mk(proof); const call = l.call(setup);
  const ph = phone(phoneOpts);
  store.save(call.principal, { id: ph.id, publicKey: ph.publicKey, alg: ph.alg, signCount: 0 });
  let ran = 0;
  const pay = call.tool("transfer_funds", () => { ran++; return "ok"; }, { approval: true });
  const out = await pay({ amount: 900 });
  const id = (out as any).challenge.id as string;
  const challenge = () => b64u(passkeyChallenge(call.trail.records[0].wire_sha256, (proof as any).open.get(id).nonce));
  return { l, call, proof, ph, out, id, sent, ran: () => ran, challenge };
}

describe("PasskeyProof", () => {
  it("full flow through the routes: link sent, page served, phone taps, call runs, evidence verifies offline", async () => {
    const h = await held();
    expect(h.out).toMatchObject({ status: "needs_confirmation", challenge: { kind: "passkey" } });
    expect(h.sent[0]).toBe(`${ORIGIN}/approve/${h.id}`);
    expect((await h.call.confirm()).status).toBe("waiting");
    const pg = await h.proof.route({ method: "GET", path: `/approve/${h.id}` });
    expect(pg?.status).toBe(200); expect(pg!.body).toContain("transfer_funds"); expect(pg!.body).toContain("navigator.credentials.get");
    const post = await h.proof.route({ method: "POST", path: `/approve/${h.id}`, body: h.ph.assert(h.challenge()) });
    expect(post).toMatchObject({ status: 200 });
    expect(h.ran()).toBe(0);
    expect((await h.call.confirm()).status).toBe("done");
    expect(h.ran()).toBe(1);
    const closed = await h.call.close();
    expect(closed.report.ok).toBe(true);
    const apv = h.call.trail.records.find((r) => r.kind === "approval_granted")!.approval as any;
    expect(apv.method).toBe("passkey");
    const ev = closed.evidence[0].evidence as PasskeyEvidence;
    expect(apv.reason_sha256).toBe(passkeyEvidenceSha256(ev));
    expect(verifyPasskeyEvidence(ev, { wire: h.call.trail.records[0].wire_sha256, reasonSha256: apv.reason_sha256 })).toEqual({ ok: true });
    expect(JSON.stringify(closed.shareable)).not.toContain(ph_id(h));
    // tampered evidence fails
    expect(verifyPasskeyEvidence({ ...ev, signature: ev.signature.slice(0, -4) + "AAAA" }, { wire: ev.wire, reasonSha256: apv.reason_sha256 }).ok).toBe(false);
    expect(verifyPasskeyEvidence(ev, { wire: "0".repeat(64), reasonSha256: apv.reason_sha256 }).ok).toBe(false);
  });

  it("refuses an assertion made for a different challenge, origin, key, or without user verification", async () => {
    const h = await held();
    const bad = async (a: any) => (await h.proof.route({ method: "POST", path: `/approve/${h.id}`, body: a }))!;
    expect((await bad(h.ph.assert(b64u(randomBytes(32))))).body).toContain("wrong_challenge");
    expect((await bad(h.ph.assert(h.challenge(), { origin: "https://evil.example" }))).body).toContain("wrong_origin");
    expect((await bad(h.ph.assert(h.challenge(), { flags: 0x01 }))).body).toContain("user_not_verified");
    expect((await bad(h.ph.assert(h.challenge(), { key: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey }))).body).toContain("bad_signature");
    expect((await bad({ ...h.ph.assert(h.challenge()), id: "other" })).body).toContain("unknown_credential");
    expect((await h.call.confirm()).status).toBe("waiting");
    expect(h.ran()).toBe(0);
  });

  it("an assertion for one held call cannot approve another", async () => {
    const h = await held();
    const first = h.ph.assert(h.challenge());
    const pay2 = h.call.tool("transfer_funds", () => "ok2", { approval: true });
    // a second hold replaces the first pending call; the old assertion no longer fits the new challenge
    const out2 = await pay2({ amount: 1 });
    const r = await h.proof.route({ method: "POST", path: `/approve/${(out2 as any).challenge.id}`, body: first });
    expect(r!.status).toBe(403);
  });

  it("is single use, and a replayed assertion (same signCount) is refused on the next call", async () => {
    const h = await held();
    const a = h.ph.assert(h.challenge());
    expect((await h.proof.route({ method: "POST", path: `/approve/${h.id}`, body: a }))!.status).toBe(200);
    expect((await h.proof.route({ method: "POST", path: `/approve/${h.id}`, body: a }))!.body).toContain("already_used");
    await h.call.confirm();
    // new held call, replay the old authenticator data count
    const pay = h.call.tool("transfer_funds", () => "ok", { approval: true });
    const out = await pay({}); const id2 = (out as any).challenge.id;
    const ch2 = b64u(passkeyChallenge(h.call.trail.records.filter((r) => r.kind === "tool_call")[1].wire_sha256, (h.proof as any).open.get(id2).nonce));
    const stale = h.ph.assert(ch2); // phone counter now 2
    const store = (h.proof as any).o.store as MemoryPasskeyStore;
    store.setSignCount(h.call.principal, h.ph.id, 5); // server saw a higher counter: clone detection
    expect((await h.proof.route({ method: "POST", path: `/approve/${id2}`, body: stale }))!.body).toContain("sign_count_not_increasing");
  });

  it("no passkey enrolled: the call is recorded as an error and nothing runs", async () => {
    const proof = new PasskeyProof({ rpId: RP, origin: ORIGIN, store: new MemoryPasskeyStore() });
    const l = await mk(proof); const call = l.call(setup); let ran = 0;
    expect(await call.tool("x", () => { ran++; }, { approval: true })({})).toEqual({ status: "error", error: "no_passkey_enrolled" });
    expect(ran).toBe(0);
    expect((await call.close()).report.ok).toBe(true);
  });

  it("an expired link is denied", async () => {
    let t = 1_000; const store = new MemoryPasskeyStore();
    const proof = new PasskeyProof({ rpId: RP, origin: ORIGIN, store, now: () => t, ttlMs: 100 });
    const l = await mk(proof); const call = l.call(setup);
    store.save(call.principal, { ...phone(), signCount: 0 } as any);
    await call.tool("x", () => 1, { approval: true })({});
    t += 1000;
    expect(await call.confirm()).toMatchObject({ status: "denied", reason: "expired" });
  });

  it("enrolls a passkey through the enroll link", async () => {
    const store = new MemoryPasskeyStore();
    const proof = new PasskeyProof({ rpId: RP, origin: ORIGIN, store });
    const link = proof.enrollLink("caller:abc");
    const path = new URL(link).pathname;
    expect((await proof.route({ method: "GET", path }))!.body).toContain("credentials.create");
    const ph = phone();
    expect((await proof.route({ method: "POST", path, body: { id: ph.id, publicKey: ph.publicKey, alg: -7 } }))!.status).toBe(200);
    expect(store.list("caller:abc")).toHaveLength(1);
    expect((await proof.route({ method: "POST", path, body: { id: ph.id, publicKey: ph.publicKey, alg: -7 } }))!.status).toBe(404); // link is single use
    expect(await proof.route({ method: "GET", path: "/other" })).toBeNull();
  });
});

function ph_id(h: { ph: { id: string } }) { return h.ph.id; }
