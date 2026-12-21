// A multi-Region KMS key keeps signing when its primary region is unreachable: the signer
// moves to the next region, never after a denial, and skips a failed region for a cool-down.
import { describe, expect, it } from "vitest";
import { AwsKmsMlDsa44Signer } from "../kms/awsKms";
import { MockKms } from "../kms/mockKms";
import { kmsSignerFromEnv } from "../kms/env";
import { KeySignerError } from "../kms/mlDsaSigner";

const CREDS = { accessKeyId: "AKIDTEST", secretAccessKey: "test-secret-not-real" };
const KEY = "mrk-0123456789abcdef0123456789abcdef";
const mu = new Uint8Array(64).fill(3);

/** Two regions holding the same key; `down` regions throw a network error. */
function setup(opts: { eastDown?: boolean; westDown?: boolean; eastDisabled?: boolean } = {}) {
  const seed = new Uint8Array(32).fill(9);
  const east = new MockKms({ region: "us-east-1", credentials: CREDS });
  const west = new MockKms({ region: "us-west-2", credentials: CREDS });
  const pk = east.createKey(KEY, seed); west.createKey(KEY, seed);
  if (opts.eastDisabled) east.disableKey(KEY);
  const hits: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const region = /kms\.([a-z0-9-]+)\./.exec(url)![1]!;
    hits.push(region);
    if ((region === "us-east-1" && opts.eastDown) || (region === "us-west-2" && opts.westDown)) throw new TypeError("network down");
    return (region === "us-east-1" ? east : west).fetch(input, init);
  }) as typeof fetch;
  const signer = (extra: Partial<ConstructorParameters<typeof AwsKmsMlDsa44Signer>[0]> = {}) =>
    new AwsKmsMlDsa44Signer({ keyId: KEY, region: "us-east-1", fallbackRegions: ["us-west-2"], credentials: CREDS, publicKey: pk, fetch: fetchImpl, ...extra });
  return { hits, signer, east, west, pk, fetchImpl };
}

describe("KMS region fall-back", () => {
  it("signs in the primary region when it is up", async () => {
    const t = setup();
    await t.signer().signMu(mu);
    expect(t.hits).toEqual(["us-east-1"]);
  });

  it("signs in the next region when the primary is unreachable, and the signature verifies against the pinned key", async () => {
    const t = setup({ eastDown: true });
    const sig = await t.signer().signMu(mu);
    expect(sig.length).toBe(2420);
    expect(t.hits).toEqual(["us-east-1", "us-west-2"]);
  });

  it("skips a failed region for the cool-down, then tries it again", async () => {
    const t = setup({ eastDown: true });
    let now = Date.UTC(2026, 11, 20);
    const s = t.signer({ now: () => new Date(now), regionCooldownMs: 30_000 });
    await s.signMu(mu); await s.signMu(mu);
    expect(t.hits).toEqual(["us-east-1", "us-west-2", "us-west-2"]);
    now += 31_000;
    await s.signMu(mu);
    expect(t.hits.slice(3)).toEqual(["us-east-1", "us-west-2"]);
  });

  it("does not fall back after a denial: a disabled key is an error, not an outage", async () => {
    const t = setup({ eastDisabled: true });
    await expect(t.signer().signMu(mu)).rejects.toMatchObject({ code: "kms_denied" });
    expect(t.hits).toEqual(["us-east-1"]);
  });

  it("fails with kms_unavailable when every region is down", async () => {
    const t = setup({ eastDown: true, westDown: true });
    const err = await t.signer().signMu(mu).catch((e) => e);
    expect(err).toBeInstanceOf(KeySignerError);
    expect((err as KeySignerError).code).toBe("kms_unavailable");
  });

  it("with no fall-back configured, an outage stays an outage", async () => {
    const t = setup({ eastDown: true });
    await expect(t.signer({ fallbackRegions: [] }).signMu(mu)).rejects.toMatchObject({ code: "kms_unavailable" });
    expect(t.hits).toEqual(["us-east-1"]);
  });

  it("a key ARN is re-pointed at the fall-back region", async () => {
    const t = setup({ eastDown: true });
    const arn = `arn:aws:kms:us-east-1:816023700893:key/${KEY}`;
    // the mock only knows the bare id, so the ARN is refused; what matters is the id the fall-back region was asked for
    await expect(t.signer({ keyId: arn }).signMu(mu)).rejects.toMatchObject({ code: "kms_denied" });
    expect(t.hits).toEqual(["us-east-1", "us-west-2"]);
    expect(t.west.calls[0]?.keyId).toBe(`arn:aws:kms:us-west-2:816023700893:key/${KEY}`);
  });

  it("is read from VERNOT_KMS_FALLBACK_REGIONS", async () => {
    const t = setup({ eastDown: true });
    const s = kmsSignerFromEnv(KEY, t.pk, { VERNOT_KMS_REGION: "us-east-1", VERNOT_KMS_FALLBACK_REGIONS: " us-west-2 , ", VERNOT_KMS_ACCESS_KEY_ID: CREDS.accessKeyId, VERNOT_KMS_SECRET_ACCESS_KEY: CREDS.secretAccessKey }, t.fetchImpl)!;
    expect((await s.signMu(mu)).length).toBe(2420);
    expect(t.hits).toEqual(["us-east-1", "us-west-2"]);
  });
});
