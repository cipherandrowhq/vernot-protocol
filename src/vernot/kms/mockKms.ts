/**
 * A local stand-in for the AWS KMS JSON API, for tests and offline development. It holds
 * ML-DSA-44 keys in memory and answers GetPublicKey and Sign (RAW and EXTERNAL_MU) the way
 * the KMS docs describe. It checks the SigV4 signature on every request. Not an HSM: never
 * use it for real keys.
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { signRequestV4, type AwsCredentials } from "./sigv4";
import { mlDsa44ToSpki } from "./awsKms";

export interface MockKmsOptions {
  region: string;
  credentials: AwsCredentials;
}

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const err = (status: number, type: string, message = type) =>
  new Response(JSON.stringify({ __type: type, message }), { status, headers: { "content-type": "application/x-amz-json-1.1" } });
const ok = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/x-amz-json-1.1" } });

export class MockKms {
  private keys = new Map<string, { publicKey: Uint8Array; secretKey: Uint8Array; spec: string; enabled: boolean }>();
  /** Every action served, in order, for assertions. */
  readonly calls: { action: string; keyId?: string; messageType?: string }[] = [];

  constructor(private o: MockKmsOptions) {}

  /** Creates an ML_DSA_44 key under `id` (and returns its public key). */
  createKey(id: string, seed?: Uint8Array, spec = "ML_DSA_44"): Uint8Array {
    const k = ml_dsa44.keygen(seed);
    this.keys.set(id, { ...k, spec, enabled: true });
    return k.publicKey;
  }

  disableKey(id: string) { const k = this.keys.get(id); if (k) k.enabled = false; }

  /** A fetch function that serves this mock. */
  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input, init);
    const body = new TextDecoder().decode(await req.arrayBuffer());
    const target = req.headers.get("x-amz-target") ?? "";
    const auth = req.headers.get("authorization") ?? "";
    // Re-sign the same request and compare (SigV4 check).
    const signedNames = /SignedHeaders=([^,]+)/.exec(auth)?.[1]?.split(";") ?? [];
    const date = req.headers.get("x-amz-date") ?? "";
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(date);
    if (!m || !auth.includes(`Credential=${this.o.credentials.accessKeyId}/`)) return err(400, "UnrecognizedClientException");
    const headers: Record<string, string> = {};
    for (const n of signedNames) if (n !== "host" && n !== "x-amz-date" && n !== "x-amz-security-token") headers[n] = req.headers.get(n) ?? "";
    const expect = await signRequestV4({
      method: req.method, url: new URL(req.url), headers, body, region: this.o.region, service: "kms",
      credentials: this.o.credentials, now: new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`),
    });
    if (expect.authorization !== auth) return err(400, "InvalidSignatureException");

    let p: Record<string, string>;
    try { p = JSON.parse(body); } catch { return err(400, "SerializationException"); }
    const action = target.replace(/^TrentService\./, "");
    this.calls.push({ action, keyId: p.KeyId, messageType: p.MessageType });
    const key = this.keys.get(p.KeyId);
    if (!key) return err(400, "NotFoundException");
    if (!key.enabled) return err(400, "DisabledException");
    if (action === "GetPublicKey") {
      return ok({ KeyId: p.KeyId, KeySpec: key.spec, KeyUsage: "SIGN_VERIFY", SigningAlgorithms: ["ML_DSA_SHAKE_256"], PublicKey: b64(mlDsa44ToSpki(key.publicKey)) });
    }
    if (action === "Sign") {
      if (p.SigningAlgorithm !== "ML_DSA_SHAKE_256") return err(400, "InvalidKeyUsageException");
      const msg = unb64(p.Message ?? "");
      let sig: Uint8Array;
      if (p.MessageType === "EXTERNAL_MU") {
        if (msg.length !== 64) return err(400, "ValidationException");
        sig = ml_dsa44.internal.sign(msg, key.secretKey, { externalMu: true });
      } else if (p.MessageType === "RAW" || p.MessageType === undefined) {
        if (msg.length > 4096) return err(400, "ValidationException");
        sig = ml_dsa44.sign(msg, key.secretKey);
      } else return err(400, "ValidationException");
      return ok({ KeyId: p.KeyId, Signature: b64(sig), SigningAlgorithm: "ML_DSA_SHAKE_256" });
    }
    return err(400, "UnknownOperationException");
  };
}
