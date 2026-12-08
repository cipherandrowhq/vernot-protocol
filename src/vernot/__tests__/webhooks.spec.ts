import { describe, it, expect } from "vitest";
import {
  generateSigningKey, publicEntry, trustKeySet, signWebhook, verifyWebhook, verifyHmacV1,
  signHttpMessage, verifyHttpMessage, signHttpResponse, verifyHttpResponse, signatureBase, WebhookStreamSigner, WebhookStreamVerifier, encodeMark, parseMark, streamBindingForWebhook, streamBindingForRequest, webhookReceiptWire, receiptWireMatches, b64,
  type SigningKey, type TrustedKey, type WebhookFacts,
} from "../webhooks";
import { ReplayGuard } from "../replayGuard";
import { StaticKeyResolver, type KeyRecord } from "../verifier";
import { LocalAttester } from "../receipts/attester";
import { inspectWire } from "../receipts/attestation";

const seed = (n: number, len = 32) => new Uint8Array(len).fill(n);
const pq = generateSigningKey("ml-dsa-44", seed(1));
const pq2 = generateSigningKey("ml-dsa-44", seed(2));
const ed = generateSigningKey("ed25519", seed(3));
const trust = (...ks: SigningKey[]): TrustedKey[] => trustKeySet({ keys: ks.map((k) => publicEntry(k)) });

const NOW = 1_764_800_000_000;
const now = () => NOW;
const facts: WebhookFacts = { endpointId: "ep_123", msgId: "msg_2Ab9", timestamp: NOW / 1000, body: '{"type":"invoice.paid","amount":4200}' };
const recv = (headers: Record<string, string>, over: Partial<{ endpointId: string; body: string }> = {}) =>
  ({ endpointId: over.endpointId ?? facts.endpointId, headers, body: over.body ?? (facts.body as string) });

describe("signed webhooks (Standard Webhooks layout, vn1 token)", () => {
  it("verifies a quantum-safe delivery", async () => {
    const h = signWebhook(facts, [pq]);
    expect(h["webhook-signature"]).toMatch(/^vn1,/);
    const v = await verifyWebhook(recv(h), { keys: trust(pq), now });
    expect(v).toMatchObject({ ok: true, msgId: "msg_2Ab9", pqKeyIds: [pq.keyId] });
  });

  it("refuses a changed body, another endpoint, or an untrusted key", async () => {
    const h = signWebhook(facts, [pq]);
    expect(await verifyWebhook(recv(h, { body: '{"type":"invoice.paid","amount":9999}' }), { keys: trust(pq), now })).toEqual({ ok: false, reason: "no_valid_signature" });
    expect(await verifyWebhook(recv(h, { endpointId: "ep_other" }), { keys: trust(pq), now })).toEqual({ ok: false, reason: "no_valid_signature" });
    expect(await verifyWebhook(recv(h), { keys: trust(pq2), now })).toEqual({ ok: false, reason: "no_valid_signature" });
  });

  it("refuses stale and future timestamps and a changed timestamp", async () => {
    const h = signWebhook(facts, [pq]);
    expect(await verifyWebhook(recv(h), { keys: trust(pq), now: () => NOW + 301_000 })).toEqual({ ok: false, reason: "stale" });
    expect(await verifyWebhook(recv(h), { keys: trust(pq), now: () => NOW - 301_000 })).toEqual({ ok: false, reason: "future" });
    const moved = { ...h, "webhook-timestamp": String(facts.timestamp + 1) };
    expect(await verifyWebhook(recv(moved), { keys: trust(pq), now })).toEqual({ ok: false, reason: "no_valid_signature" });
  });

  it("does not accept an Ed25519 or HMAC signature alone", async () => {
    const h = signWebhook(facts, [pq, ed], { hmacSecret: "whsec_" + b64(seed(9)) });
    const classicalOnly = { ...h, "webhook-signature": h["webhook-signature"].split(" ").filter((t) => !t.startsWith("vn1,")).join(" ") };
    expect(await verifyWebhook(recv(classicalOnly), { keys: trust(pq, ed), now })).toEqual({ ok: false, reason: "no_valid_signature" });
  });

  it("hybrid policy needs both vn1 and v2a", async () => {
    const both = signWebhook(facts, [pq, ed]);
    expect(await verifyWebhook(recv(both), { keys: trust(pq, ed), policy: "hybrid", now })).toMatchObject({ ok: true, classicalKeyIds: [ed.keyId] });
    const pqOnly = signWebhook(facts, [pq]);
    expect(await verifyWebhook(recv(pqOnly), { keys: trust(pq, ed), policy: "hybrid", now })).toEqual({ ok: false, reason: "hybrid_required" });
  });

  it("keeps Standard Webhooks v1 receivers working", () => {
    const secret = "whsec_" + b64(seed(9));
    const h = signWebhook(facts, [pq], { hmacSecret: secret });
    expect(verifyHmacV1(facts, h["webhook-signature"], secret)).toBe(true);
    expect(verifyHmacV1({ ...facts, body: "x" }, h["webhook-signature"], secret)).toBe(false);
  });

  it("rotates keys: both sign during overlap, a revoked key is dropped", async () => {
    const h = signWebhook(facts, [pq, pq2]);
    const set = { keys: [publicEntry(pq, { status: "revoked" }), publicEntry(pq2)] };
    expect(await verifyWebhook(recv(h), { keys: trustKeySet(set), now })).toMatchObject({ ok: true, pqKeyIds: [pq2.keyId] });
    const oldOnly = signWebhook(facts, [pq]);
    expect(await verifyWebhook(recv(oldOnly), { keys: trustKeySet(set), now })).toEqual({ ok: false, reason: "no_valid_signature" });
    const expired = { keys: [publicEntry(pq, { not_after: new Date(NOW - 1000).toISOString() })] };
    expect(await verifyWebhook(recv(oldOnly), { keys: trustKeySet(expired), now })).toEqual({ ok: false, reason: "no_valid_signature" });
  });

  it("refuses a key set whose kid does not match its key", () => {
    const bad = { ...publicEntry(pq), kid: pq2.keyId };
    expect(() => trustKeySet({ keys: [bad] })).toThrow(/kid/);
  });

  it("refuses a replay of the same delivery", async () => {
    const guard = new ReplayGuard({ now });
    const h = signWebhook(facts, [pq]);
    expect(await verifyWebhook(recv(h), { keys: trust(pq), replayGuard: guard, now })).toMatchObject({ ok: true, replay: "checked" });
    expect(await verifyWebhook(recv(h), { keys: trust(pq), replayGuard: guard, now })).toEqual({ ok: false, reason: "replay" });
  });

  it("refuses ids that would make the signed content ambiguous", () => {
    expect(() => signWebhook({ ...facts, endpointId: "ep.1" }, [pq])).toThrow(/endpoint_id/);
    expect(() => signWebhook({ ...facts, msgId: "a.b" }, [pq])).toThrow(/msg_id/);
  });

  it("needs an ml-dsa-44 key to sign", () => {
    expect(() => signWebhook(facts, [ed])).toThrow(/ml-dsa-44/);
  });
});

describe("signed API calls (RFC 9421, alg ml-dsa-44)", () => {
  const req = { method: "POST", url: "https://api.example.com/v1/payments?x=1", headers: { "content-type": "application/json" }, body: '{"amount":4200}' };
  const signed = (keys: SigningKey[], extra = {}) => {
    const add = signHttpMessage(req, keys, { created: NOW / 1000, nonce: "n-1", ...extra });
    return { ...req, headers: { ...req.headers, ...add } as Record<string, string> };
  };

  it("signs and verifies", async () => {
    const m = signed([pq]);
    expect(m.headers["signature-input"]).toContain('alg="ml-dsa-44"');
    expect(m.headers["signature-input"]).toContain('("@method" "@target-uri" "content-digest")');
    expect(await verifyHttpMessage(m, { keys: trust(pq), now })).toMatchObject({ ok: true, keyId: pq.keyId });
  });

  it("refuses a changed body, method or URL", async () => {
    const m = signed([pq]);
    expect(await verifyHttpMessage({ ...m, body: '{"amount":1}' }, { keys: trust(pq), now })).toEqual({ ok: false, reason: "digest_mismatch" });
    expect(await verifyHttpMessage({ ...m, method: "PUT" }, { keys: trust(pq), now })).toEqual({ ok: false, reason: "bad_signature" });
    expect(await verifyHttpMessage({ ...m, url: "https://api.example.com/v1/refunds?x=1" }, { keys: trust(pq), now })).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("checks age, expiry, tag and key", async () => {
    const m = signed([pq]);
    expect(await verifyHttpMessage(m, { keys: trust(pq), now: () => NOW + 301_000 })).toMatchObject({ ok: false });
    expect(await verifyHttpMessage(m, { keys: trust(pq), tag: "other", now })).toEqual({ ok: false, reason: "wrong_tag" });
    expect(await verifyHttpMessage(m, { keys: trust(pq2), now })).toEqual({ ok: false, reason: "unknown_key" });
    expect(await verifyHttpMessage(m, { keys: trust(pq), requireHeaders: ["content-type"], now })).toEqual({ ok: false, reason: "missing_component" });
  });

  it("hybrid: two labels over the same components", async () => {
    const m = signed([pq, ed]);
    expect(await verifyHttpMessage(m, { keys: trust(pq, ed), policy: "hybrid", now })).toMatchObject({ ok: true, classicalKeyId: ed.keyId });
    expect(await verifyHttpMessage(signed([pq]), { keys: trust(pq, ed), policy: "hybrid", now })).toEqual({ ok: false, reason: "hybrid_required" });
  });

  it("refuses a reused nonce", async () => {
    const guard = new ReplayGuard({ now });
    const m = signed([pq]);
    expect(await verifyHttpMessage(m, { keys: trust(pq), replayGuard: guard, now })).toMatchObject({ ok: true, replay: "checked" });
    expect(await verifyHttpMessage(m, { keys: trust(pq), replayGuard: guard, now })).toEqual({ ok: false, reason: "replay" });
  });

  it("refuses malformed signature fields", async () => {
    const m = signed([pq]);
    for (const bad of ['vn=("@method";created=1', "vn=(\"@method\");created=1;created=2", "vn=x"]) {
      expect(await verifyHttpMessage({ ...m, headers: { ...m.headers, "signature-input": bad } }, { keys: trust(pq), now })).toEqual({ ok: false, reason: "invalid_message" });
    }
  });
});

describe("signed API responses (RFC 9421 section 2.4)", () => {
  const server = generateSigningKey("ml-dsa-44", seed(7));
  const req0 = { method: "POST", url: "https://api.example.com/v1/payments", headers: { "content-type": "application/json" } as Record<string, string>, body: '{"amount":4200}' };
  const signedReq = (nonce = "r-1", body = req0.body) => {
    const add = signHttpMessage({ ...req0, body }, [pq], { created: NOW / 1000, nonce });
    return { ...req0, body, headers: { ...req0.headers, ...add } };
  };
  const res0 = { status: 201, headers: { "content-type": "application/json" } as Record<string, string>, body: '{"id":"pay_1","status":"ok"}' };
  const signRes = (req: ReturnType<typeof signedReq>, keys: SigningKey[] = [server], extra = {}) => {
    const add = signHttpResponse(res0, req, keys, { created: NOW / 1000, nonce: "s-1", ...extra });
    return { ...res0, headers: { ...res0.headers, ...add } };
  };

  it("signs a response bound to the request and its signature", async () => {
    const req = signedReq();
    const res = signRes(req);
    expect(res.headers["signature-input"]).toContain('("@status" "content-digest" "@method";req "@target-uri";req "signature";req;key="vn")');
    expect(res.headers["signature-input"]).toContain('tag="vernot-api-response"');
    expect(await verifyHttpResponse(res, req, { keys: trust(server), now })).toMatchObject({ ok: true, keyId: server.keyId });
  });

  it("puts the request signature member in the signature base", () => {
    const req = signedReq();
    const res = signRes(req);
    const inp = res.headers["signature-input"].slice(3);
    const base = signatureBase(res, ["@status", "content-digest", "@method;req", "@target-uri;req", 'signature;req;key="vn"'], inp, req)!;
    const vn = /vn=(:[^:]+:)/.exec(req.headers.signature)![1];
    expect(base.split("\n")).toEqual([
      '"@status": 201',
      `"content-digest": ${res.headers["content-digest"]}`,
      '"@method";req: POST',
      '"@target-uri";req: https://api.example.com/v1/payments',
      `"signature";req;key="vn": ${vn}`,
      `"@signature-params": ${inp}`,
    ]);
  });

  it("refuses a changed status or body", async () => {
    const req = signedReq();
    const res = signRes(req);
    expect(await verifyHttpResponse({ ...res, status: 200 }, req, { keys: trust(server), now })).toEqual({ ok: false, reason: "bad_signature" });
    expect(await verifyHttpResponse({ ...res, body: '{"id":"pay_1","status":"failed"}' }, req, { keys: trust(server), now })).toEqual({ ok: false, reason: "digest_mismatch" });
  });

  it("refuses a response moved to another request", async () => {
    const res = signRes(signedReq("r-1"));
    // Same method and URL, new signature (new nonce): the response does not answer it.
    expect(await verifyHttpResponse(res, signedReq("r-2"), { keys: trust(server), now })).toEqual({ ok: false, reason: "bad_signature" });
    // Another URL.
    const other = { ...signedReq("r-1"), url: "https://api.example.com/v1/refunds" };
    expect(await verifyHttpResponse(res, other, { keys: trust(server), now })).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("requires the request binding when the request was signed", async () => {
    const req = signedReq();
    const loose = signRes(req, [server], { bindRequestSignature: false });
    expect(loose.headers["signature-input"]).not.toContain('"signature";req');
    expect(await verifyHttpResponse(loose, req, { keys: trust(server), now })).toEqual({ ok: false, reason: "missing_component" });
    expect(await verifyHttpResponse(loose, req, { keys: trust(server), requireRequestBinding: false, now })).toMatchObject({ ok: true });
  });

  it("signs a response to an unsigned request without the signature binding", async () => {
    const req = { ...req0 };
    const add = signHttpResponse(res0, req, [server], { created: NOW / 1000 });
    const res = { ...res0, headers: { ...res0.headers, ...add } };
    expect(add["signature-input"]).toContain('("@status" "content-digest" "@method";req "@target-uri";req)');
    expect(await verifyHttpResponse(res, req, { keys: trust(server), now })).toMatchObject({ ok: true });
    expect(() => signHttpResponse(res0, req, [server], { bindRequestSignature: true })).toThrow(/no vn signature/);
    expect(await verifyHttpResponse(res, req, { keys: trust(server), requireRequestBinding: true, now })).toEqual({ ok: false, reason: "missing_component" });
  });

  it("hybrid responses and the response tag", async () => {
    const serverEd = generateSigningKey("ed25519", seed(8));
    const req = signedReq();
    const res = signRes(req, [server, serverEd]);
    expect(await verifyHttpResponse(res, req, { keys: trust(server, serverEd), policy: "hybrid", now })).toMatchObject({ ok: true, classicalKeyId: serverEd.keyId });
    // A request signature cannot be presented as a response signature, or the other way round.
    expect(await verifyHttpResponse(res, req, { keys: trust(server), tag: "vernot-api", now })).toEqual({ ok: false, reason: "wrong_tag" });
    expect(await verifyHttpMessage({ ...req, headers: { ...req.headers, "signature-input": res.headers["signature-input"], signature: res.headers.signature, "content-digest": res.headers["content-digest"] }, body: res0.body }, { keys: trust(server), now })).toEqual({ ok: false, reason: "wrong_tag" });
  });

  it("refuses a reused response nonce, separately from request nonces", async () => {
    const guard = new ReplayGuard({ now });
    const req = signedReq();
    expect(await verifyHttpMessage(req, { keys: trust(pq), replayGuard: guard, now })).toMatchObject({ ok: true, replay: "checked" });
    const res = signRes(req, [server], { nonce: "r-1" });
    expect(await verifyHttpResponse(res, req, { keys: trust(server), replayGuard: guard, now })).toMatchObject({ ok: true, replay: "checked" });
    expect(await verifyHttpResponse(res, req, { keys: trust(server), replayGuard: guard, now })).toEqual({ ok: false, reason: "replay" });
  });

  it("refuses malformed component parameters", async () => {
    const req = signedReq();
    const res = signRes(req);
    const inp = res.headers["signature-input"];
    for (const bad of [inp.replace('"@method";req', '"@method";bs'), inp.replace(';key="vn"', ';key="VN"'), inp.replace('"@status"', '"a;req"')]) {
      expect(await verifyHttpResponse({ ...res, headers: { ...res.headers, "signature-input": bad } }, req, { keys: trust(server), now })).toEqual({ ok: false, reason: "invalid_message" });
    }
    expect(() => signHttpResponse(res0, req, [server], { extraHeaders: ["@status"] })).toThrow(/component/);
  });
});

describe("signed streams", () => {
  const binding = streamBindingForWebhook("ep_123", "msg_stream1", NOW / 1000);
  const parts = ["alpha ", "beta ", "gamma ", "delta ", "epsilon"];
  type Ev = { chunk?: { seq: number; data: Uint8Array }; mark?: { seq: number; final: boolean; signature: string } };
  const produce = (keys: SigningKey[] = [pq], every = 2) => {
    const s = new WebhookStreamSigner(keys, { binding, checkpointEvery: every, sid: "stream_0123456789abcdef" });
    const evs: Ev[] = [];
    for (const p of parts) { const r = s.push(p); evs.push({ chunk: r.chunk }); if (r.mark) evs.push({ mark: r.mark }); }
    evs.push({ mark: s.finish() });
    return { sid: s.sid, evs };
  };
  const consume = (evs: Ev[], o: Partial<{ keys: TrustedKey[]; binding: Uint8Array; sid: string; policy: "pq" | "hybrid" }> = {}) => {
    const v = new WebhookStreamVerifier({ keys: o.keys ?? trust(pq), binding: o.binding ?? binding, sid: o.sid ?? "stream_0123456789abcdef", policy: o.policy, now });
    for (const e of evs) if (e.chunk) v.chunk(e.chunk); else if (e.mark) v.mark(e.mark);
    return v.end();
  };

  it("verifies a complete stream with checkpoints", () => {
    const { evs } = produce();
    expect(evs.filter((e) => e.mark).map((e) => [e.mark!.seq, e.mark!.final])).toEqual([[2, false], [4, false], [5, true]]);
    expect(consume(evs)).toEqual({ ok: true, verifiedThrough: 5, received: 5, complete: true });
  });

  it("releases only the verified prefix", () => {
    const { evs } = produce();
    const v = new WebhookStreamVerifier({ keys: trust(pq), binding, sid: "stream_0123456789abcdef", now });
    v.chunk(evs[0].chunk!); v.chunk(evs[1].chunk!);
    expect(v.state).toMatchObject({ ok: true, verifiedThrough: 0, received: 2 });
    v.mark(evs[2].mark!);
    expect(v.state).toMatchObject({ ok: true, verifiedThrough: 2, complete: false });
  });

  it("refuses a changed, dropped, reordered or spliced chunk", () => {
    const { evs } = produce();
    const changed = evs.map((e) => (e.chunk?.seq === 3 ? { chunk: { seq: 3, data: utf8b("GAMMA ") } } : e));
    expect(consume(changed)).toEqual({ ok: false, reason: "bad_signature", verifiedThrough: 2 });
    const dropped = evs.filter((e) => e.chunk?.seq !== 3);
    expect(consume(dropped)).toMatchObject({ ok: false, reason: "out_of_order" });
    const swapped = evs.map((e) => (e.chunk?.seq === 3 ? { chunk: { seq: 3, data: evs[4].chunk!.data } } : e.chunk?.seq === 4 ? { chunk: { seq: 4, data: evs[3].chunk!.data } } : e));
    expect(consume(swapped)).toMatchObject({ ok: false, reason: "bad_signature" });
    // A chunk and mark from another stream with the same sid but another binding.
    const other = new WebhookStreamSigner([pq], { binding: streamBindingForWebhook("ep_123", "msg_other", NOW / 1000), checkpointEvery: 2, sid: "stream_0123456789abcdef" });
    const o1 = other.push("alpha "); const o2 = other.push("beta ");
    expect(consume([{ chunk: o1.chunk }, { chunk: o2.chunk }, { mark: o2.mark }])).toMatchObject({ ok: false, reason: "bad_signature" });
  });

  it("detects a cut-off stream, even at a checkpoint", () => {
    const { evs } = produce();
    const cut = evs.slice(0, evs.findIndex((e) => e.mark?.seq === 4) + 1);
    expect(consume(cut)).toEqual({ ok: false, reason: "truncated", verifiedThrough: 4 });
    // A checkpoint cannot be passed off as the final mark.
    const fake = [...cut.slice(0, -1), { mark: { ...cut[cut.length - 1].mark!, final: true } }];
    expect(consume(fake)).toMatchObject({ ok: false, reason: "bad_signature" });
  });

  it("binds to the stream id, the binding and the keys", () => {
    const { evs } = produce();
    expect(consume(evs, { sid: "stream_fedcba9876543210" })).toMatchObject({ ok: false, reason: "bad_signature" });
    expect(consume(evs, { binding: streamBindingForWebhook("ep_456", "msg_stream1", NOW / 1000) })).toMatchObject({ ok: false, reason: "bad_signature" });
    expect(consume(evs, { keys: trust(pq2) })).toMatchObject({ ok: false, reason: "bad_signature" });
  });

  it("refuses anything after the final mark", () => {
    const { evs } = produce();
    expect(consume([...evs, { chunk: { seq: 6, data: utf8b("more") } }])).toMatchObject({ ok: false, reason: "after_final" });
  });

  it("hybrid needs both signatures on every mark", () => {
    expect(consume(produce([pq, ed]).evs, { keys: trust(pq, ed), policy: "hybrid" })).toMatchObject({ ok: true, complete: true });
    expect(consume(produce([pq]).evs, { keys: trust(pq, ed), policy: "hybrid" })).toMatchObject({ ok: false, reason: "hybrid_required" });
  });

  it("empty stream, text marks and a response binding", () => {
    const req = { method: "GET", url: "https://api.example.com/v1/events", headers: {} as Record<string, string> };
    const signedReq = { ...req, headers: signHttpMessage(req, [pq], { created: NOW / 1000, nonce: "s-1" }) };
    const b = streamBindingForRequest(signedReq);
    expect(new TextDecoder().decode(b.slice(0, 18))).toBe("request-signature ");
    const s = new WebhookStreamSigner([pq], { binding: b });
    const fin = parseMark(encodeMark(s.finish()))!;
    expect(fin).toMatchObject({ seq: 0, final: true });
    const v = new WebhookStreamVerifier({ keys: trust(pq), binding: b, sid: s.sid, now });
    expect(v.mark(fin)).toMatchObject({ ok: true, complete: true, verifiedThrough: 0 });
    const v2 = new WebhookStreamVerifier({ keys: trust(pq), binding: streamBindingForRequest(req), sid: s.sid, now });
    expect(v2.mark(fin)).toMatchObject({ ok: false, reason: "bad_signature" });
    expect(parseMark("1 maybe vn1,AAAA")).toBeNull();
  });

  it("limits how far ahead of the last mark a stream may run", () => {
    const s = new WebhookStreamSigner([pq], { binding, sid: "stream_0123456789abcdef" });
    const v = new WebhookStreamVerifier({ keys: trust(pq), binding, sid: "stream_0123456789abcdef", maxUnverifiedChunks: 3, now });
    for (let i = 0; i < 3; i++) v.chunk(s.push("x").chunk);
    expect(v.chunk(s.push("x").chunk)).toMatchObject({ ok: false, reason: "too_far_ahead" });
  });
});

const utf8b = (s: string) => new TextEncoder().encode(s);

describe("webhook receipts", () => {
  it("builds an NQ2 wire the attester accepts and that binds the delivery", async () => {
    const wire = await webhookReceiptWire(facts, pq);
    expect(await receiptWireMatches(wire, facts, pq.publicKey)).toBe(true);
    expect(await receiptWireMatches(wire, { ...facts, body: "other" }, pq.publicKey)).toBe(false);
    expect(inspectWire(wire)).toMatchObject({ format: "NQ2", signerKeyId: pq.keyId });

    const rec: KeyRecord = {
      key_id: pq.keyId, public_key: pq.publicKey, algorithm: "ML-DSA-44", agent_id: "webhooks", owner: "acme.example",
      registered_at: new Date(NOW - 86_400_000).toISOString(), expires_at: null, revoked_at: null, formats: ["NQ2"],
    };
    const attesterKey = generateSigningKey("ml-dsa-44", seed(7));
    const attester = new LocalAttester({ keyPair: attesterKey, resolver: new StaticKeyResolver([rec]), now });
    const signedAtt = await attester.attest(wire, { logId: "0".repeat(64), logIndex: 0, notBefore: null });
    expect(signedAtt.attestation.signer_key_id).toBe(pq.keyId);
    expect(Object.values(signedAtt.attestation.results).every((r) => r === "pass")).toBe(true);
  });
});
