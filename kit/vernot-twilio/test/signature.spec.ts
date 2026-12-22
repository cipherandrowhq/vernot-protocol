// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { createHmac } from "node:crypto";
import { createIdentity, blindStampRequest, type Stamper } from "@vernotprotocol/sdk";
import { VernotLine, recordingCallback, stampRecording, twilioSignature, verifyTwilioSignature, TwilioSignatureError } from "../src";

// Twilio's documented example (twilio.com/docs/usage/security#validating-requests).
const DOC = {
  token: "12345",
  url: "https://mycompany.com/myapp.php?foo=1&bar=2",
  params: { CallSid: "CA1234567890ABCDE", Caller: "+14158675310", Digits: "1234", From: "+14158675310", To: "+18005551212" },
  sig: "GvWf1cFY/Q7PnoempGyD5oXAezc=",
};

describe("Twilio signature", () => {
  it("matches Twilio's documented test vector", () => {
    expect(twilioSignature(DOC.token, DOC.url, DOC.params)).toBe(DOC.sig);
    expect(verifyTwilioSignature({ authToken: DOC.token, url: DOC.url, params: DOC.params, signature: DOC.sig })).toBe(true);
  });
  it("matches an independent computation (sorted name+value, HMAC-SHA1)", () => {
    const params = { b: "2", a: "1", Z: "z", RecordingSid: "RE" + "0".repeat(32) };
    const url = "https://x.example/cb";
    const sorted = Object.keys(params).sort().map((k) => k + (params as any)[k]).join("");
    expect(twilioSignature("tok", url, params)).toBe(createHmac("sha1", "tok").update(url + sorted).digest("base64"));
  });
  it("rejects wrong, missing, empty, truncated and tampered input", () => {
    const ok = { authToken: DOC.token, url: DOC.url, params: DOC.params, signature: DOC.sig };
    expect(verifyTwilioSignature({ ...ok, signature: undefined })).toBe(false);
    expect(verifyTwilioSignature({ ...ok, signature: "" })).toBe(false);
    expect(verifyTwilioSignature({ ...ok, signature: DOC.sig.slice(0, -1) })).toBe(false);
    expect(verifyTwilioSignature({ ...ok, signature: "A" + DOC.sig.slice(1) })).toBe(false);
    expect(verifyTwilioSignature({ ...ok, authToken: "other" })).toBe(false);
    expect(verifyTwilioSignature({ ...ok, authToken: "" })).toBe(false);
    expect(verifyTwilioSignature({ ...ok, url: DOC.url + "&x=1" })).toBe(false);
    expect(verifyTwilioSignature({ ...ok, params: { ...DOC.params, Digits: "9999" } })).toBe(false);
    expect(verifyTwilioSignature({ ...ok, params: { ...DOC.params, Extra: "1" } })).toBe(false);
  });
  it("accepts the default port written either way", () => {
    const url = "https://hooks.example/twilio/rec", p = { A: "1" };
    const signed = twilioSignature("tok", "https://hooks.example:443/twilio/rec", p);
    expect(verifyTwilioSignature({ authToken: "tok", url, params: p, signature: signed })).toBe(true);
    expect(verifyTwilioSignature({ authToken: "tok", url: "https://hooks.example:8443/twilio/rec", params: p, signature: signed })).toBe(false);
  });
});

const RE = "RE0123456789abcdef0123456789abcdef";
const URL_ = "https://hooks.example/twilio/recording";
const body = { CallSid: "CA0123456789abcdef0123456789abcdef", RecordingSid: RE, RecordingUrl: `https://api.twilio.com/2010-04-01/Accounts/AC1/Recordings/${RE}`, RecordingStatus: "completed", RecordingDuration: "3" };

function rig() {
  const sent: Uint8Array[] = [];
  const stamper = { stamp: async (w: Uint8Array, o: { signerPublicKey?: Uint8Array } = {}) => { sent.push(blindStampRequest(w, o.signerPublicKey!)); return { status: "stamped" as const, receipt: { n: sent.length } }; } } as unknown as Stamper;
  const fetched: string[] = [];
  const f = (async (u: string) => { fetched.push(u); return new Response(new Blob([new Uint8Array(100)]).stream(), { status: 200 }); }) as unknown as typeof fetch;
  return { sent, stamper, fetched, f };
}
async function line(stamper: Stamper) {
  return new VernotLine({ agent: await createIdentity(), approver: await createIdentity(), stamper, stamp: { scope: "everything" } });
}

describe("recording status callback requires a Twilio signature", () => {
  it("construction without url or opt-out throws", async () => {
    const r = rig(); const l = await line(r.stamper);
    expect(() => recordingCallback(l, { accountSid: "AC1", authToken: "tok" })).toThrow(/url is required/);
    expect(() => recordingCallback(l, { accountSid: "AC1", authToken: "tok", unsafeSkipVerify: false })).toThrow(/unsafeSkipVerify/);
  });
  it("missing, wrong and forged signatures get 401 and nothing is downloaded or stamped", async () => {
    const r = rig(); const l = await line(r.stamper);
    const h = recordingCallback(l, { accountSid: "AC1", authToken: "tok", url: URL_, fetch: r.f });
    expect((await h(body)).status).toBe(401);
    expect((await h(body, "")).status).toBe(401);
    expect((await h(body, "AAAA")).status).toBe(401);
    expect((await h(body, twilioSignature("wrong-token", URL_, body))).status).toBe(401);
    expect((await h(body, twilioSignature("tok", "https://evil.example/x", body))).status).toBe(401);
    const forged = { ...body, RecordingUrl: `https://api.twilio.com/2010-04-01/Accounts/AC1/Recordings/${RE}?x=1` };
    expect((await h(forged, twilioSignature("tok", URL_, body))).status).toBe(401); // signed body differs
    expect(r.fetched).toEqual([]);
    expect(r.sent).toHaveLength(0);
  });
  it("a valid signature is accepted and stamped once, even when Twilio retries", async () => {
    const r = rig(); const l = await line(r.stamper);
    const h = recordingCallback(l, { accountSid: "AC1", authToken: "tok", url: URL_, fetch: r.f });
    const sig = twilioSignature("tok", URL_, body);
    expect(await h(body, sig)).toEqual({ status: 200, body: { stamped: true } });
    expect((await h(body, sig)).status).toBe(200);
    expect(r.sent).toHaveLength(1);
  });
  it("the opt-out accepts an unsigned callback", async () => {
    const r = rig(); const l = await line(r.stamper);
    const h = recordingCallback(l, { accountSid: "AC1", authToken: "tok", unsafeSkipVerify: true, fetch: r.f });
    expect((await h(body)).status).toBe(200);
    expect(r.sent).toHaveLength(1);
  });
});

describe("line.recording and stampRecording fail closed", () => {
  it("without a signature or the opt-out they throw and stamp nothing", async () => {
    const r = rig(); const l = await line(r.stamper);
    await expect(l.recording(body, { accountSid: "AC1", authToken: "tok", fetch: r.f })).rejects.toThrow(/twilioSignature/);
    await expect(stampRecording(body, { agent: await createIdentity(), scope: "everything", accountSid: "AC1", authToken: "tok", fetch: r.f })).rejects.toThrow(/unsafeSkipVerify/);
    expect(r.fetched).toEqual([]); expect(r.sent).toHaveLength(0);
  });
  it("a wrong signature throws TwilioSignatureError, a right one stamps", async () => {
    const r = rig(); const l = await line(r.stamper);
    await expect(l.recording(body, { accountSid: "AC1", authToken: "tok", fetch: r.f, twilioSignature: { url: URL_, signature: "nope" } })).rejects.toBeInstanceOf(TwilioSignatureError);
    expect(r.sent).toHaveLength(0);
    const out = await l.recording(body, { accountSid: "AC1", authToken: "tok", fetch: r.f, twilioSignature: { url: URL_, signature: twilioSignature("tok", URL_, body) } });
    expect(out?.bundle).toBeTruthy();
    expect(r.sent).toHaveLength(1);
  });
});
