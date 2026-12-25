/**
 * ML-DSA-44 keys held in AWS KMS (key spec ML_DSA_44, FIPS 140-3 Level 3 HSMs).
 *
 * Signs with MessageType EXTERNAL_MU and SigningAlgorithm ML_DSA_SHAKE_256: we compute mu
 * (with the VERNOT context string) and KMS signs it, so the result matches a local signature.
 * Talks to the KMS JSON API over fetch with SigV4, no AWS SDK, so it runs in a Worker too.
 * Every signature is checked against the pinned public key before it is returned.
 */
import { signRequestV4, type AwsCredentials } from "./sigv4";
import { KeySignerError, MU_BYTES, verifyMu, type MlDsa44KeySigner } from "./mlDsaSigner";

export type { AwsCredentials };

export interface AwsKmsSignerOptions {
  /** Key id, key ARN, alias name ("alias/vernot-attester") or alias ARN. */
  keyId: string;
  region: string;
  /**
   * Regions to try, in order, when `region` is unreachable (kms_unavailable only: never after a
   * denial or a bad signature). Needs a multi-Region key; a key ARN has its region swapped.
   */
  fallbackRegions?: string[];
  /** After a region fails, skip it for this long (ms). Default 30,000, so an outage costs one timeout, not one per call. */
  regionCooldownMs?: number;
  credentials: AwsCredentials | (() => Promise<AwsCredentials>);
  /**
   * The key's 1,312-byte public key, pinned from config. Strongly recommended in production:
   * then a swapped key or alias can never sign as us. Without it, GetPublicKey is called once.
   */
  publicKey?: Uint8Array;
  /** Override for tests and VPC endpoints. Default https://kms.<region>.amazonaws.com/ */
  endpoint?: string;
  fetch?: typeof fetch;
  /** Per request. Default 5,000 ms. */
  timeoutMs?: number;
  /**
   * When a request is still unanswered this long after the first one started (ms), send another beside it:
   * to the next region, or to the same one when there is no other. The first good answer wins.
   */
  slowAfterMs?: number[];
  now?: () => Date;
}

/** DER prefix of an ML-DSA-44 SubjectPublicKeyInfo (OID 2.16.840.1.101.3.4.3.17, RFC 9881). */
const SPKI_PREFIX = Uint8Array.from([
  0x30, 0x82, 0x05, 0x32, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x11,
  0x03, 0x82, 0x05, 0x21, 0x00,
]);

/** The raw 1,312-byte key from an ML-DSA-44 SPKI, or an error for anything else. */
export function mlDsa44FromSpki(der: Uint8Array): Uint8Array {
  if (der.length !== SPKI_PREFIX.length + 1312 || !SPKI_PREFIX.every((b, i) => der[i] === b)) {
    throw new KeySignerError("kms_misconfigured", "public key is not an ML-DSA-44 SubjectPublicKeyInfo");
  }
  return der.slice(SPKI_PREFIX.length);
}

export function mlDsa44ToSpki(pk: Uint8Array): Uint8Array {
  const out = new Uint8Array(SPKI_PREFIX.length + pk.length);
  out.set(SPKI_PREFIX);
  out.set(pk, SPKI_PREFIX.length);
  return out;
}

/** Rides out a stall of a few seconds: the last request starts at 7.5 s, inside the SDKs' 10 s timeout. */
const SLOW_AFTER_MS = [1_000, 2_500, 4_500, 6_000, 7_500];
/** No request outlives this, counted from the first (ms). */
const TOTAL_MS = 9_000;

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

const DENIED = new Set([
  "AccessDeniedException", "DisabledException", "KMSInvalidStateException", "NotFoundException",
  "InvalidKeyUsageException", "IncorrectKeyException", "UnrecognizedClientException", "InvalidSignatureException",
]);

/** The request got no reply at all (timeout or network error), as opposed to an error from KMS. */
class NoAnswer extends KeySignerError {}

export class AwsKmsClient {
  private readonly endpoint: URL;
  constructor(private o: AwsKmsSignerOptions) {
    this.endpoint = new URL(o.endpoint ?? `https://kms.${o.region}.amazonaws.com/`);
  }

  /** One KMS JSON API call. Errors never include credentials or the request body. */
  async call<T>(action: string, payload: Record<string, unknown>, stop?: AbortSignal): Promise<T> {
    const creds = typeof this.o.credentials === "function" ? await this.o.credentials() : this.o.credentials;
    const body = JSON.stringify(payload);
    const headers = await signRequestV4({
      method: "POST", url: this.endpoint, body, region: this.o.region, service: "kms", credentials: creds,
      headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": `TrentService.${action}` },
      now: (this.o.now ?? (() => new Date()))(),
    });
    delete headers["host"]; // fetch sets it
    const ctl = new AbortController();
    const abort = () => ctl.abort();
    if (stop?.aborted) abort();
    stop?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, this.o.timeoutMs ?? 5_000);
    let res: Response, raw: ArrayBuffer;
    try {
      res = await (this.o.fetch ?? fetch)(this.endpoint.toString(), { method: "POST", headers, body, signal: ctl.signal });
      raw = await res.arrayBuffer();
    } catch (e) {
      throw new NoAnswer("kms_unavailable", `${action}: ${(e as Error).name === "AbortError" ? "timeout" : "network error"}`);
    } finally { clearTimeout(timer); stop?.removeEventListener("abort", abort); }
    const text = new TextDecoder().decode(raw);
    let json: Record<string, unknown> = {};
    try { json = text ? JSON.parse(text) : {}; } catch { /* handled below */ }
    if (!res.ok) {
      const type = String(json.__type ?? "").split("#").pop() || `HTTP ${res.status}`;
      throw new KeySignerError(DENIED.has(type) ? "kms_denied" : "kms_unavailable", `${action}: ${type}`);
    }
    return json as T;
  }
}

/** The key id for another region: a key ARN has its region swapped, an id or alias is the same. */
const keyIdIn = (keyId: string, region: string) => keyId.replace(/^(arn:aws[a-z-]*:kms:)[a-z0-9-]+:/, `$1${region}:`);

type Target = { region: string; keyId: string; client: AwsKmsClient; downUntil: number };

/** An ML-DSA-44 signer backed by one AWS KMS key. Call `init` before use (fetches or checks the public key). */
export class AwsKmsMlDsa44Signer implements MlDsa44KeySigner {
  readonly label: string;
  private targets: Target[];
  private pk: Uint8Array | null;

  constructor(private o: AwsKmsSignerOptions) {
    this.label = `aws-kms:${o.keyId}`;
    const regions = [o.region, ...(o.fallbackRegions ?? []).filter((r) => r !== o.region)];
    this.targets = regions.map((region) => ({
      region, keyId: keyIdIn(o.keyId, region), downUntil: 0,
      client: new AwsKmsClient({ ...o, region, endpoint: region === o.region ? o.endpoint : undefined }),
    }));
    this.pk = o.publicKey ?? null;
  }

  get publicKey(): Uint8Array {
    if (!this.pk) throw new KeySignerError("kms_misconfigured", `${this.label}: call init() first`);
    return this.pk;
  }

  /**
   * Runs `fn` on the first region that answers. An unreachable region moves on to the next at once; one that
   * is slow to answer gets company (slowAfterMs). Any other error, a denial above all, ends the call there.
   */
  private inRegions<T>(fn: (t: Target, stop: AbortSignal) => Promise<T>): Promise<T> {
    const now = (this.o.now ?? (() => new Date()))().getTime();
    const coolUntil = now + (this.o.regionCooldownMs ?? 30_000);
    const isDown = (t: Target) => t.downUntil > now;
    const order = [...this.targets.filter((t) => !isDown(t)), ...this.targets.filter(isDown)]; // cooling down: last, not never
    const stop = new AbortController();
    return new Promise<T>((resolve, reject) => {
      const waiting = new Map<number, Target>(); // by order of start
      const timers: ReturnType<typeof setTimeout>[] = [];
      let started = 0, slowLeft = 0, slow = false, erred = false, done = false;
      let last: unknown = new KeySignerError("kms_unavailable", `${this.label}: timeout`);
      const finish = (settle: () => void) => {
        if (done) return;
        done = true;
        timers.forEach(clearTimeout);
        settle();
        stop.abort(); // the requests nobody needs any more
      };
      const start = () => {
        const n = started++;
        const t = order[n % order.length]!; // each region once, then round again
        waiting.set(n, t);
        fn(t, stop.signal).then((v) => {
          if (done) return;
          for (const [m, w] of waiting) if (m < n && w !== t) w.downUntil = coolUntil; // asked earlier, still silent
          t.downUntil = 0;
          finish(() => resolve(v));
        }, (e) => {
          if (done) return;
          waiting.delete(n);
          if (!(e instanceof KeySignerError) || e.code !== "kms_unavailable") return finish(() => reject(e));
          t.downUntil = coolUntil;
          last = e;
          if (!(e instanceof NoAnswer)) erred = true;
          if (started < order.length) return start();
          if (!waiting.size && (erred || !slow || !slowLeft)) finish(() => reject(last));
        });
      };
      const slowAfter = this.o.slowAfterMs ?? SLOW_AFTER_MS;
      slowLeft = slowAfter.length;
      // KMS that answers with errors (throttling, 5xx) is up and struggling: it gets no extra requests.
      for (const ms of slowAfter) timers.push(setTimeout(() => { slowLeft--; slow = true; if (!erred) start(); }, ms));
      timers.push(setTimeout(() => finish(() => reject(last)), TOTAL_MS));
      start();
    });
  }

  /** Reads the key from KMS and checks its spec, use and (if pinned) public key. */
  async init(): Promise<this> {
    const r = await this.inRegions((t, stop) => t.client.call<{ PublicKey?: string; KeySpec?: string; KeyUsage?: string; SigningAlgorithms?: string[] }>(
      "GetPublicKey", { KeyId: t.keyId }, stop));
    if (r.KeySpec !== "ML_DSA_44" || r.KeyUsage !== "SIGN_VERIFY" || typeof r.PublicKey !== "string") {
      throw new KeySignerError("kms_misconfigured", `${this.label}: key must be ML_DSA_44 with usage SIGN_VERIFY`);
    }
    if (r.SigningAlgorithms && !r.SigningAlgorithms.includes("ML_DSA_SHAKE_256")) {
      throw new KeySignerError("kms_misconfigured", `${this.label}: key does not offer ML_DSA_SHAKE_256`);
    }
    const pk = mlDsa44FromSpki(unb64(r.PublicKey));
    if (this.pk && !eq(this.pk, pk)) throw new KeySignerError("kms_misconfigured", `${this.label}: public key differs from the pinned one`);
    this.pk = pk;
    return this;
  }

  async signMu(m: Uint8Array): Promise<Uint8Array> {
    if (m.length !== MU_BYTES) throw new Error("ml-dsa: mu must be 64 bytes");
    const pk = this.publicKey;
    const r = await this.inRegions((t, stop) => t.client.call<{ Signature?: string; SigningAlgorithm?: string }>("Sign", {
      KeyId: t.keyId, Message: b64(m), MessageType: "EXTERNAL_MU", SigningAlgorithm: "ML_DSA_SHAKE_256",
    }, stop));
    if (typeof r.Signature !== "string") throw new KeySignerError("kms_bad_response", `${this.label}: no Signature`);
    let sig: Uint8Array;
    try { sig = unb64(r.Signature); } catch { throw new KeySignerError("kms_bad_response", `${this.label}: Signature is not base64`); }
    if (sig.length !== 2420 || !verifyMu(sig, m, pk)) throw new KeySignerError("kms_bad_signature", `${this.label}: signature does not verify`);
    return sig;
  }
}

/** Builds and initialises an AWS KMS signer. */
export async function awsKmsSigner(o: AwsKmsSignerOptions): Promise<AwsKmsMlDsa44Signer> {
  return new AwsKmsMlDsa44Signer(o).init();
}
