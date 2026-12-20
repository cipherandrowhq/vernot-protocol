// KMS/HSM-held ML-DSA-44 keys: external-mu signing gives the same signatures as local keys,
// the AWS KMS client signs its requests and checks every answer, and the SDK and the
// receipt log can sign through it. AWS is replaced by MockKms; no account is used.
import { describe, expect, it } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { hashMlDsa44Sha256 } from "../hashMlDsa";
import {
  externalMu, localKeySigner, signWith, signPrehashWith, KeySignerError,
} from "../kms/mlDsaSigner";
import { signRequestV4 } from "../kms/sigv4";
import { awsKmsSigner, AwsKmsMlDsa44Signer, mlDsa44FromSpki, mlDsa44ToSpki } from "../kms/awsKms";
import { MockKms } from "../kms/mockKms";
import { kmsSignerFromEnv } from "../kms/env";
import {
  encodeVernotNQ2With, encodeVernotNQ3With, decodeVernotNQ2, decodeVernotNQ3, generateMLDSA44KeyPair, computeKeyId,
} from "../encoderNQ";
import { createIdentity, kmsIdentity, publicRecord, vernot } from "../sdk";
import type { VernotJ } from "../core";
import { b64url } from "../mcpEnvelope";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../receipts/log";
import { verifyReceipt } from "../receipts/attestation";
import { handleAttestRequest, type AttesterWorkerEnv } from "../receipts/attesterService";
import { signRecord } from "../registryAuthority";
import type { KeyRecord } from "../verifier";

const REGION = "us-east-1";
const CREDS = { accessKeyId: "AKIDTEST", secretAccessKey: "test-secret-not-real" };
const te = new TextEncoder();

const msg = (content = "Ship lane CHI-DAL at $2.10"): VernotJ => ({
  id: `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, type: "agent_message", content,
  confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "",
});

async function kms(keyId = "alias/vernot-test") {
  const mock = new MockKms({ region: REGION, credentials: CREDS });
  const pk = mock.createKey(keyId);
  const signer = await awsKmsSigner({ keyId, region: REGION, credentials: CREDS, endpoint: "https://kms.mock.test/", fetch: mock.fetch });
  return { mock, pk, signer, keyId };
}

describe("external mu", () => {
  it("a mu-signed message verifies as ordinary ML-DSA-44 with its context", async () => {
    const { publicKey, secretKey } = ml_dsa44.keygen();
    const s = localKeySigner(secretKey, publicKey);
    const m = te.encode("hello"), ctx = te.encode("vernot-nq-v2");
    expect(ml_dsa44.verify(await signWith(s, m, ctx), m, publicKey, { context: ctx })).toBe(true);
    expect(ml_dsa44.verify(await signWith(s, m, ctx), m, publicKey, { context: te.encode("other") })).toBe(false);
    expect(ml_dsa44.verify(await signWith(s, m), m, publicKey)).toBe(true);
  });

  it("a pre-hash mu verifies as HashML-DSA-44 / SHA-256 (NQ3)", async () => {
    const { publicKey, secretKey } = ml_dsa44.keygen();
    const s = localKeySigner(secretKey, publicKey);
    const m = te.encode("x".repeat(10_000)), ctx = te.encode("vernot-nq-v3");
    expect(hashMlDsa44Sha256.verify(await signPrehashWith(s, m, ctx), m, publicKey, { context: ctx })).toBe(true);
  });

  it("matches a local signature bit for bit with fixed randomness", () => {
    const { publicKey, secretKey } = ml_dsa44.keygen(new Uint8Array(32).fill(7));
    const m = te.encode("same"), ctx = te.encode("ctx"), rnd = new Uint8Array(32).fill(1);
    const direct = ml_dsa44.sign(m, secretKey, { context: ctx, extraEntropy: rnd });
    const viaMu = ml_dsa44.internal.sign(externalMu(publicKey, m, ctx), secretKey, { externalMu: true, extraEntropy: rnd });
    expect(b64url(viaMu)).toBe(b64url(direct));
  });

  it("refuses a context over 255 bytes", () => {
    const { publicKey } = ml_dsa44.keygen();
    expect(() => externalMu(publicKey, new Uint8Array(1), new Uint8Array(256))).toThrow(/context/);
  });
});

describe("SigV4", () => {
  it("matches the AWS SigV4 test suite (get-vanilla)", async () => {
    const h = await signRequestV4({
      method: "GET", url: new URL("https://example.amazonaws.com/"), headers: {}, body: "", region: "us-east-1", service: "service",
      credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" },
      now: new Date("2015-08-30T12:36:00Z"),
    });
    expect(h.authorization).toBe("AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31");
  });
});

describe("AWS KMS signer (against MockKms)", () => {
  it("reads the public key, signs with EXTERNAL_MU and ML_DSA_SHAKE_256", async () => {
    const { mock, pk, signer } = await kms();
    expect(b64url(signer.publicKey)).toBe(b64url(pk));
    const m = te.encode("receipt"), ctx = te.encode("vernot-attest-v1");
    expect(ml_dsa44.verify(await signWith(signer, m, ctx), m, pk, { context: ctx })).toBe(true);
    expect(mock.calls.map((c) => [c.action, c.messageType])).toEqual([["GetPublicKey", undefined], ["Sign", "EXTERNAL_MU"]]);
  });

  it("round-trips an ML-DSA-44 SPKI and refuses other keys", () => {
    const { publicKey } = ml_dsa44.keygen();
    expect(b64url(mlDsa44FromSpki(mlDsa44ToSpki(publicKey)))).toBe(b64url(publicKey));
    const bad = mlDsa44ToSpki(publicKey); bad[16] = 0x12; // ML-DSA-65 OID arc
    expect(() => mlDsa44FromSpki(bad)).toThrow(KeySignerError);
  });

  it("refuses a key whose public key differs from the pinned one", async () => {
    const { mock, keyId } = await kms();
    const other = ml_dsa44.keygen().publicKey;
    await expect(awsKmsSigner({ keyId, region: REGION, credentials: CREDS, publicKey: other, endpoint: "https://kms.mock.test/", fetch: mock.fetch }))
      .rejects.toThrow(/kms_misconfigured/);
  });

  it("refuses a key that is not ML_DSA_44", async () => {
    const mock = new MockKms({ region: REGION, credentials: CREDS });
    mock.createKey("k65", undefined, "ML_DSA_65");
    await expect(awsKmsSigner({ keyId: "k65", region: REGION, credentials: CREDS, endpoint: "https://kms.mock.test/", fetch: mock.fetch }))
      .rejects.toThrow(/kms_misconfigured/);
  });

  it("reports bad credentials and a disabled key as kms_denied", async () => {
    const { mock, keyId, pk } = await kms();
    const wrong = new AwsKmsMlDsa44Signer({ keyId, region: REGION, credentials: { ...CREDS, secretAccessKey: "wrong" }, publicKey: pk, endpoint: "https://kms.mock.test/", fetch: mock.fetch });
    await expect(signWith(wrong, te.encode("x"))).rejects.toThrow(/kms_denied: Sign: InvalidSignatureException/);
    mock.disableKey(keyId);
    const ok = new AwsKmsMlDsa44Signer({ keyId, region: REGION, credentials: CREDS, publicKey: pk, endpoint: "https://kms.mock.test/", fetch: mock.fetch });
    await expect(signWith(ok, te.encode("x"))).rejects.toThrow(/kms_denied: Sign: DisabledException/);
  });

  it("refuses a signature that does not verify, and never leaks the secret in errors", async () => {
    const { pk } = await kms();
    const liar: typeof fetch = async () => new Response(JSON.stringify({ Signature: b64url(new Uint8Array(2420)).replace(/-/g, "+").replace(/_/g, "/") + "=" }));
    const s = new AwsKmsMlDsa44Signer({ keyId: "k", region: REGION, credentials: CREDS, publicKey: pk, endpoint: "https://kms.mock.test/", fetch: liar });
    const e = await signWith(s, te.encode("x")).catch((x) => x as Error);
    expect(String(e)).toMatch(/kms_bad_(signature|response)/);
    expect(String(e)).not.toContain(CREDS.secretAccessKey);
  });

  it("reports a network failure as kms_unavailable", async () => {
    const { pk } = await kms();
    const down: typeof fetch = async () => { throw new TypeError("fetch failed"); };
    const s = new AwsKmsMlDsa44Signer({ keyId: "k", region: REGION, credentials: CREDS, publicKey: pk, endpoint: "https://kms.mock.test/", fetch: down });
    await expect(signWith(s, te.encode("x"))).rejects.toThrow(/kms_unavailable/);
  });

  it("kmsSignerFromEnv fails closed when half configured", () => {
    const pk = ml_dsa44.keygen().publicKey;
    expect(kmsSignerFromEnv(undefined, pk, {})).toBeNull();
    expect(() => kmsSignerFromEnv("alias/x", pk, { VERNOT_KMS_REGION: REGION })).toThrow(/missing/);
  });
});

describe("Vernot messages signed through KMS", () => {
  it("NQ2 and NQ3 from a KMS key decode with the ordinary decoders", async () => {
    const { signer } = await kms();
    const to = (await generateMLDSA44KeyPair()).keyId;
    const nq2 = await encodeVernotNQ2With(msg(), signer, to);
    expect((await decodeVernotNQ2(nq2, signer.publicKey, { recipientKeyIds: [to] })).verified).toBe(true);
    const nq3 = await encodeVernotNQ3With(msg("y".repeat(5000)), signer, to);
    expect((await decodeVernotNQ3(nq3, signer.publicKey, { recipientKeyIds: [to] })).verified).toBe(true);
  });

  it("a kmsIdentity talks to a normal identity in binary and JSON", async () => {
    const { signer } = await kms();
    const a = await kmsIdentity(signer);
    expect(a.keyId).toBe(await computeKeyId(signer.publicKey));
    const b = await createIdentity();
    for (const format of ["binary", "json"] as const) {
      const sender = vernot({ identity: a, peers: [publicRecord(b)], format });
      const receiver = vernot({ identity: b, peers: [publicRecord(a)] });
      const r = await receiver.verify(await sender.sign(msg(), b.keyId), { anySender: true });
      expect(r.verified).toBe(true);
      expect(r.keyId).toBe(a.keyId);
    }
  });

  it("refuses BQE, batch and stream for a KMS identity instead of signing with an empty key", async () => {
    const { signer } = await kms();
    const v = vernot({ identity: await kmsIdentity(signer), peers: [] });
    await expect(v.encrypt(msg(), new Uint8Array(1216))).rejects.toThrow(/KMS\/HSM identity/);
    await expect(v.signBatch([{ msg: msg(), to: "0".repeat(64) }])).rejects.toThrow(/KMS\/HSM identity/);
    expect(() => v.openStream("0".repeat(64))).toThrow(/KMS\/HSM identity/);
  });
});

describe("Receipts signed through KMS", () => {
  const ORIGIN = "receipts.test/vernot/v1";
  const rec = (keyId: string, publicKey: Uint8Array): KeyRecord => ({
    key_id: keyId, public_key: publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
    registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null,
  });

  it("attester and log keys in KMS give receipts that verify like local ones", async () => {
    const mock = new MockKms({ region: REGION, credentials: CREDS });
    mock.createKey("alias/attester"); mock.createKey("alias/log");
    const opts = { region: REGION, credentials: CREDS, endpoint: "https://kms.mock.test/", fetch: mock.fetch };
    const att = await awsKmsSigner({ keyId: "alias/attester", ...opts });
    const logS = await awsKmsSigner({ keyId: "alias/log", ...opts });
    const sender = await generateMLDSA44KeyPair(), recipient = await generateMLDSA44KeyPair();
    const signers = { resolve: (id: string) => (id === sender.keyId ? rec(sender.keyId, sender.publicKey) : null) };
    const log = new ReceiptLog({
      store: new MemoryLogStore(), origin: ORIGIN, signerResolver: signers,
      attester: new LocalAttester({ keyPair: { publicKey: att.publicKey, signer: att }, resolver: signers }),
      logKey: { publicKey: logS.publicKey, signer: logS },
    });
    const { encodeVernotNQ2 } = await import("../encoderNQ");
    const wire = await encodeVernotNQ2(msg(), sender.secretKey, sender.publicKey, recipient.keyId);
    const receipt = await log.attest(wire);
    const attKeyId = await computeKeyId(att.publicKey);
    const v = await verifyReceipt(receipt, wire, {
      resolver: { resolve: (id: string) => (id === attKeyId ? rec(attKeyId, att.publicKey) : null) },
      logs: [{ publicKey: logS.publicKey, origin: ORIGIN }], signerResolver: signers,
    });
    expect(v).toMatchObject({ ok: true });
    // One attestation and one checkpoint: two KMS signatures per stamp in today's design.
    expect(mock.calls.filter((c) => c.action === "Sign").length).toBe(2);
  });

  it("the attester worker signs through KMS when VERNOT_ATTESTER_KMS_KEY_ID is set, and never reads an SK", async () => {
    const mock = new MockKms({ region: REGION, credentials: CREDS });
    const attPk = mock.createKey("alias/attester");
    const sender = await generateMLDSA44KeyPair(), recipient = await generateMLDSA44KeyPair(), registry = await generateMLDSA44KeyPair();
    const NOW = Date.parse("2026-12-04T12:00:00.000Z");
    const env: AttesterWorkerEnv = {
      VERNOT_ATTESTER_PK: b64url(attPk), VERNOT_REGISTRY_PK: b64url(registry.publicKey),
      VERNOT_ATTESTER_KMS_KEY_ID: "alias/attester", VERNOT_KMS_REGION: REGION,
      VERNOT_KMS_ACCESS_KEY_ID: CREDS.accessKeyId, VERNOT_KMS_SECRET_ACCESS_KEY: CREDS.secretAccessKey, VERNOT_KMS_ENDPOINT: "https://kms.mock.test/",
    };
    const stored = {
      key_id: sender.keyId, public_key_b64: btoa(String.fromCharCode(...sender.publicKey)), algorithm: "ML-DSA-44" as const, agent_id: "a", owner: "o",
      registered_at: "2026-12-01T00:00:00.000Z", expires_at: "2027-05-01T00:00:00.000Z", revoked_at: null,
    };
    const { encodeVernotNQ2 } = await import("../encoderNQ");
    const wire = await encodeVernotNQ2(msg(), sender.secretKey, sender.publicKey, recipient.keyId);
    const req = { wire, log_id: "ab".repeat(32), log_index: 0, not_before: null, signer_record: signRecord(stored, registry.secretKey, NOW) };
    const res = await handleAttestRequest(req, env, NOW, mock.fetch);
    expect(res.ok).toBe(true);
    expect(mock.calls.map((c) => c.action)).toEqual(["Sign"]); // pinned PK: no GetPublicKey call
    // KMS down: the stamp is refused as unavailable, never signed some other way.
    const down = await handleAttestRequest(req, env, NOW, async () => { throw new TypeError("down"); });
    expect(down).toEqual({ ok: false, code: "attester_unavailable" });
    // KMS id set but credentials missing: not configured.
    expect(await handleAttestRequest(req, { ...env, VERNOT_KMS_SECRET_ACCESS_KEY: undefined }, NOW, mock.fetch))
      .toEqual({ ok: false, code: "attester_not_configured" });
  });
});
