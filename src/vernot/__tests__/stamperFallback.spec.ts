// Stamper with a fallback address: when it is tried, when it is not, and how long it stays first.
import { describe, expect, it } from "vitest";
import { Stamper } from "../stampQueue";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";

const WIRE = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
const ok = () => new Response(JSON.stringify({ stamped: true, receipt: { r: 1 }, stamps_this_month: 1 }), { status: 200, headers: { "content-type": "application/json" } });
const status = (n: number, body: unknown = { error: "x" }) => new Response(JSON.stringify(body), { status: n, headers: { "content-type": "application/json" } });

function rig(handlers: Record<string, () => Response | Promise<Response>>, extra: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const clock = { t: 1_000_000 };
  const fetchImpl = (async (url: string) => {
    const host = new URL(url).host; calls.push(host);
    const h = handlers[host]; if (!h) throw new TypeError("fetch failed");
    return h();
  }) as unknown as typeof fetch;
  const s = new Stamper({ apiUrl: "https://a.example", fallbackUrl: "https://b.example", apiKey: "vn_test", blind: false, fetch: fetchImpl, now: () => clock.t, baseDelayMs: 1, ...extra });
  return { s, calls, clock };
}

describe("Stamper fallback address", () => {
  it("uses the primary when it answers and never touches the fallback", async () => {
    const r = rig({ "a.example": ok, "b.example": ok });
    expect((await r.s.stamp(WIRE)).status).toBe("stamped");
    expect(r.calls).toEqual(["a.example"]);
  });

  it("tries the fallback when the primary is unreachable, and keeps it first for a minute", async () => {
    const r = rig({ "b.example": ok });
    expect((await r.s.stamp(WIRE)).status).toBe("stamped");
    expect(r.calls).toEqual(["a.example", "b.example"]);
    r.calls.length = 0;
    expect((await r.s.stamp(new Uint8Array([9, 9, 9]))).status).toBe("stamped");
    expect(r.calls).toEqual(["b.example"]);
    r.clock.t += 61_000;
    r.calls.length = 0;
    await r.s.stamp(new Uint8Array([8, 8, 8]));
    expect(r.calls[0]).toBe("a.example");
  });

  it("503 from the primary (fenced out or down) moves to the fallback; 429, 402 and 4xx do not", async () => {
    const down = rig({ "a.example": () => status(503), "b.example": ok });
    expect((await down.s.stamp(WIRE)).status).toBe("stamped");
    expect(down.calls).toEqual(["a.example", "b.example"]);
    for (const code of [429, 402, 401, 422]) {
      const r = rig({ "a.example": () => status(code), "b.example": ok });
      await r.s.stamp(WIRE);
      expect(r.calls).toEqual(["a.example"]);
    }
  });

  it("both down: the message is queued, not lost, and the answer is the primary's", async () => {
    const r = rig({ "a.example": () => status(503), "b.example": () => status(503) });
    const out = await r.s.stamp(WIRE);
    expect(out.status).toBe("pending");
    expect(await r.s.pending()).toHaveLength(1);
  });

  it("sends the same Idempotency-Key to both addresses", async () => {
    const [sender, recipient] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
    const wire = await encodeVernotNQ2({ id: "req_" + crypto.randomUUID().replace(/-/g, ""), type: "agent_message", content: "x", confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" }, sender.secretKey, sender.publicKey, recipient.keyId);
    const keys: Array<string | undefined> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      keys.push((init.headers as Record<string, string>)["Idempotency-Key"]);
      return new URL(url).host === "a.example" ? status(503) : ok();
    }) as unknown as typeof fetch;
    const s = new Stamper({ apiUrl: "https://a.example", fallbackUrl: "https://b.example", apiKey: "vn_test", fetch: fetchImpl, signerPublicKey: sender.publicKey });
    await s.stamp(wire);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[0-9a-f]{64,}$/);
    expect(keys[1]).toBe(keys[0]);
  });

  it("without a fallback it behaves as before", async () => {
    const calls: string[] = [];
    const s = new Stamper({ apiUrl: "https://a.example", apiKey: "k", blind: false, baseDelayMs: 1, fetch: (async (u: string) => { calls.push(new URL(u).host); return status(503); }) as unknown as typeof fetch });
    expect((await s.stamp(WIRE)).status).toBe("pending");
    expect(calls).toEqual(["a.example"]);
  });
});
