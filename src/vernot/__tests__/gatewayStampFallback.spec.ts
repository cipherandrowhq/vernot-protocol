// Gateway stamper with a fallback address: a stamp that cannot reach the first address goes to the second; refusals do not.
import { describe, expect, it } from "vitest";
import { GatewayStamper } from "../gateway/stamp";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { b64url } from "../mcpEnvelope";

async function wireB64() {
  const [s, r] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
  const w = await encodeVernotNQ2({ id: "req_" + crypto.randomUUID().replace(/-/g, ""), type: "agent_message", content: "hi", confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" }, s.secretKey, s.publicKey, r.keyId);
  return { wire: b64url(w), pk: s.publicKey };
}

function rig(handlers: Record<string, () => Response>, extra: Record<string, unknown> = {}) {
  const calls: string[] = [];
  let t = 1_000_000;
  const f = (async (url: string) => { const host = new URL(url).host; calls.push(host); const h = handlers[host]; if (!h) throw new TypeError("fetch failed"); return h(); }) as unknown as typeof fetch;
  return { calls, tick: (ms: number) => { t += ms; }, make: (pk: Uint8Array) => new GatewayStamper({ url: "https://a.example/v1/stamp", fallbackUrl: "https://b.example/v1/stamp", apiKey: "k", mode: "best_effort", attempts: 1, retryBaseMs: 10, blind: false, ...extra } as never, f, () => new Date(t).toISOString(), pk) };
}
const st = (n: number) => () => Response.json({ error: "x" }, { status: n });

describe("gateway stamper fallback", () => {
  it("503 or unreachable on the first address reaches the second; 422 and 402 do not", async () => {
    const { wire, pk } = await wireB64();
    for (const first of [st(503), undefined]) {
      const r = rig({ ...(first ? { "a.example": first } : {}), "b.example": st(422) });
      await r.make(pk).stamp(wire);
      expect(r.calls).toEqual(["a.example", "b.example"]);
    }
    for (const code of [422, 402, 401, 429]) {
      const r = rig({ "a.example": st(code), "b.example": st(422) });
      await r.make(pk).stamp(wire);
      expect(r.calls).toEqual(["a.example"]);
    }
  });
  it("both unreachable: queued for retry, not lost", async () => {
    const { wire, pk } = await wireB64();
    const r = rig({});
    const rec = await r.make(pk).stamp(wire);
    expect(rec.status).toBe("queued");
    expect(r.calls).toEqual(["a.example", "b.example"]);
  });
  it("a fallback address must be https", () => {
    expect(() => new GatewayStamper({ url: "https://a.example/v1/stamp", fallbackUrl: "http://b.example/v1/stamp", apiKey: "k" } as never, fetch, () => "", new Uint8Array(1))).toThrow(/https/);
  });
});
