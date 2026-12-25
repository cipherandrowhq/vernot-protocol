// A signing call that gets no answer for a while (AWS or the path to it goes quiet for seconds, then
// comes back) must cost the caller time, not a refused stamp: the signer asks again while it waits.
import { describe, expect, it } from "vitest";
import { AwsKmsMlDsa44Signer } from "../kms/awsKms";
import { MockKms } from "../kms/mockKms";
import { verifyMu } from "../kms/mlDsaSigner";

const CREDS = { accessKeyId: "AKIDTEST", secretAccessKey: "test-secret-not-real" };
const KEY = "mrk-0123456789abcdef0123456789abcdef";
const mu = new Uint8Array(64).fill(3);

/** `hang(region, n)`: true when that region's nth request (from 0) gets no answer until it is aborted; a number answers after that many ms. */
function setup(hang: (region: string, n: number) => boolean | number, opts: { eastDisabled?: boolean; westDisabled?: boolean; eastStatus?: number } = {}) {
  const seed = new Uint8Array(32).fill(9);
  const kms: Record<string, MockKms> = {
    "us-east-1": new MockKms({ region: "us-east-1", credentials: CREDS }),
    "us-west-2": new MockKms({ region: "us-west-2", credentials: CREDS }),
  };
  const pk = kms["us-east-1"]!.createKey(KEY, seed); kms["us-west-2"]!.createKey(KEY, seed);
  if (opts.westDisabled) kms["us-west-2"]!.disableKey(KEY);
  if (opts.eastDisabled) kms["us-east-1"]!.disableKey(KEY);
  const hits: string[] = [];
  let aborted = 0;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const region = /kms\.([a-z0-9-]+)\./.exec(String(input))![1]!;
    const n = hits.filter((h) => h === region).length;
    hits.push(region);
    const wait = hang(region, n);
    if (typeof wait === "number") await new Promise((r) => setTimeout(r, wait));
    if (wait !== true && region === "us-east-1" && opts.eastStatus) return new Response("{}", { status: opts.eastStatus });
    if (wait !== true) return kms[region]!.fetch(input, init);
    return new Promise<Response>((_, reject) => init!.signal!.addEventListener("abort", () => {
      aborted++; reject(new DOMException("aborted", "AbortError"));
    }));
  }) as typeof fetch;
  const signer = (extra: Partial<ConstructorParameters<typeof AwsKmsMlDsa44Signer>[0]> = {}) =>
    new AwsKmsMlDsa44Signer({ keyId: KEY, region: "us-east-1", credentials: CREDS, publicKey: pk, fetch: fetchImpl, timeoutMs: 1_500, slowAfterMs: [300, 800, 1_300, 1_900], ...extra });
  return { hits, signer, pk, aborted: () => aborted };
}

describe("KMS stall", () => {
  it("asks again while the first call hangs, and drops the hung calls once one answers", async () => {
    const t = setup((_, n) => n < 2);
    const sig = await t.signer().signMu(mu);
    expect(verifyMu(sig, mu, t.pk)).toBe(true);
    expect(t.hits).toEqual(["us-east-1", "us-east-1", "us-east-1"]);
    expect(t.aborted()).toBe(2);
  });

  it("rides out a stall longer than one request's timeout", async () => {
    const t = setup((_, n) => n < 4); // only the call started at 1,900 ms answers; the first timed out at 1,500
    expect((await t.signer().signMu(mu)).length).toBe(2420);
    expect(t.hits).toHaveLength(5);
  });

  it("an answer that comes quickly is one call", async () => {
    const t = setup(() => false);
    // Slower than a mock signature on a busy machine, so only a real stall could start a second call.
    await t.signer({ timeoutMs: 5_000, slowAfterMs: [2_000] }).signMu(mu);
    expect(t.hits).toEqual(["us-east-1"]);
  });

  it("gives up as kms_unavailable after a bounded number of calls when nothing ever answers", async () => {
    const t = setup(() => true);
    await expect(t.signer().signMu(mu)).rejects.toMatchObject({ code: "kms_unavailable" });
    expect(t.hits).toHaveLength(5);
    expect(t.aborted()).toBe(5);
  });

  it("with a second region, a slow first region moves on without waiting for the timeout, and is skipped for the cool-down", async () => {
    const t = setup((r) => r === "us-east-1");
    const s = t.signer({ fallbackRegions: ["us-west-2"], timeoutMs: 5_000 });
    await s.signMu(mu); await s.signMu(mu);
    expect(t.hits.slice(0, 2)).toEqual(["us-east-1", "us-west-2"]);
    expect(t.hits.filter((r) => r === "us-east-1")).toHaveLength(1);
  });

  it("goes back to the first region when both are quiet", async () => {
    const t = setup((_, n) => n < 1);
    await t.signer({ fallbackRegions: ["us-west-2"] }).signMu(mu);
    expect(t.hits).toEqual(["us-east-1", "us-west-2", "us-east-1"]);
  });

  it("a denial while another call hangs is still an error, never signed another way", async () => {
    const t = setup((r) => r === "us-east-1", { westDisabled: true });
    await expect(t.signer({ fallbackRegions: ["us-west-2"] }).signMu(mu)).rejects.toMatchObject({ code: "kms_denied" });
    expect(t.hits).toEqual(["us-east-1", "us-west-2"]);
  });

  it("a late denial from the first region is final, even with another region about to answer", async () => {
    const t = setup((r) => (r === "us-east-1" ? 450 : 700), { eastDisabled: true });
    await expect(t.signer({ fallbackRegions: ["us-west-2"] }).signMu(mu)).rejects.toMatchObject({ code: "kms_denied" });
    expect(t.hits).toEqual(["us-east-1", "us-west-2"]);
  });

  it("a second region that was only just asked is not marked down when the first answers", async () => {
    let eastDown = false;
    const t = setup((r) => (r === "us-west-2" ? !eastDown : eastDown || 400));
    const s = t.signer({ fallbackRegions: ["us-west-2"] });
    await s.signMu(mu);
    eastDown = true;
    await s.signMu(mu);
    expect(t.hits).toEqual(["us-east-1", "us-west-2", "us-east-1", "us-west-2"]);
  });

  it("a region cooling down is still tried when the other one fails", async () => {
    let westDown = false;
    const t = setup((r) => { if (r === "us-west-2" && westDown) throw new TypeError("network down"); return r === "us-east-1" && !westDown; });
    const s = t.signer({ fallbackRegions: ["us-west-2"] });
    await s.signMu(mu); // the first region is slow: the second signs, the first cools down
    westDown = true;
    await s.signMu(mu);
    expect(t.hits.slice(2)).toEqual(["us-west-2", "us-east-1"]);
  });

  it("does not repeat a call that got an error back, however late: a throttled KMS gets no extra load", async () => {
    const t = setup((_, n) => (n === 0 ? 450 : true), { eastStatus: 503 });
    await expect(t.signer().signMu(mu)).rejects.toMatchObject({ code: "kms_unavailable" });
    expect(t.hits).toHaveLength(2); // the first, and the one sent beside it at 300 ms
  });
});
