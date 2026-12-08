/**
 * Checks the reference verifier against test-vectors/vernot-negative.json
 * (docs/spec/VERNOT-SPEC.md, Section 19): every MUST-reject rule, its
 * boundaries, and the freshness and replay windows.
 */
import { describe, expect, it } from "vitest";
import fixtureJson from "../../../test-vectors/vernot-negative.json";
import { decodeVernotN } from "../encoderN";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "../verifier";
import { ReplayGuard } from "../replayGuard";

type Verifier = { signer_status?: string; own_key_ids?: string[]; accept_broadcast?: boolean; allow_legacy_nq?: boolean; allow_bqe_suite2?: boolean };
const fx = fixtureJson as unknown as {
  keys: Record<string, string>;
  verifier_defaults: { window_ms: number; skew_ms: number; own_key_ids: string[] };
  n_decode_reject: Array<{ section: string; description: string; wire_hex: string; expect: string }>;
  n_decode_accept: Array<{ section: string; description: string; wire_hex: string; confidence?: number | null }>;
  confidence_encoding: Array<{ confidence: number; uint16: number }>;
  verify: Array<{ section: string; description: string; wire_b64: string; verifier: Verifier; deliveries: Array<{ clock: string; expect: string }>; shares_state_with_previous?: boolean }>;
};

const fromHex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const codeOf = (e: unknown) => /^(\w+):/.exec((e as Error).message)?.[1] ?? (e as Error).message;

describe("VERNOT-N decode: must reject", () => {
  for (const v of fx.n_decode_reject) {
    it(`§${v.section} ${v.description} → ${v.expect}`, () => {
      let got = "accepted";
      try { decodeVernotN(fromHex(v.wire_hex)); } catch (e) { got = codeOf(e); }
      expect(got).toBe(v.expect);
    });
  }
});

describe("VERNOT-N decode: boundaries that must pass", () => {
  for (const v of fx.n_decode_accept) {
    it(`§${v.section} ${v.description}`, () => {
      const m = decodeVernotN(fromHex(v.wire_hex));
      if (v.confidence !== undefined) expect(m.confidence).toBe(v.confidence);
    });
  }
});

describe("confidence encoding (§7.1)", () => {
  for (const c of fx.confidence_encoding) {
    it(`${c.confidence} → ${c.uint16}`, () => {
      expect(Math.round(c.confidence * 10000)).toBe(c.uint16);
    });
  }
});

describe("conforming verifier: must reject, windows, replay", () => {
  const pk = fromB64(fx.keys.signer_public_key_b64);
  const rsk = fromB64(fx.keys.recipient_secret_key_b64);
  let guard: ReplayGuard | undefined;
  let clock = 0;

  for (const v of fx.verify) {
    it(`§${v.section} ${v.description} → ${v.deliveries.map((d) => d.expect).join(", ")}`, async () => {
      if (!v.shares_state_with_previous || !guard) {
        guard = new ReplayGuard({ windowMs: fx.verifier_defaults.window_ms, maxSkewMs: fx.verifier_defaults.skew_ms, now: () => clock });
      }
      for (const d of v.deliveries) {
        clock = Date.parse(d.clock);
        const status = v.verifier.signer_status ?? "active";
        const rec: KeyRecord = {
          key_id: fx.keys.signer_key_id_hex, public_key: pk, algorithm: "ML-DSA-44", agent_id: "test", owner: "test",
          registered_at: "2026-01-01T00:00:00.000Z",
          expires_at: status === "expired" ? new Date(clock - 1).toISOString() : null,
          revoked_at: status === "revoked" ? new Date(clock - 1).toISOString() : null,
        };
        const r = await verifyVernot(fromB64(v.wire_b64), {
          mode: "live", replayGuard: guard!, now: () => clock,
          resolver: new StaticKeyResolver(status === "unknown" ? [] : [rec]),
          recipientKeyIds: v.verifier.own_key_ids ?? fx.verifier_defaults.own_key_ids,
          acceptBroadcast: v.verifier.accept_broadcast, allowLegacyNQ: v.verifier.allow_legacy_nq,
          allowBQESuite2: v.verifier.allow_bqe_suite2, recipientSecretKey: rsk,
        });
        expect(r.verified ? "verified" : r.rejectReason).toBe(d.expect);
        if (!r.verified) expect(r.msg.content).toBe("");
      }
    });
  }
});

describe("decoded output of signed encodings (§4)", () => {
  it("NQ v2 returns an empty signature field, as BQE does", async () => {
    const v = fx.verify.find((x) => x.description === "exactly W old: accepted")!;
    const r = await verifyVernot(fromB64(v.wire_b64), {
      mode: "archive", recipientKeyIds: fx.verifier_defaults.own_key_ids,
      resolver: new StaticKeyResolver([{ key_id: fx.keys.signer_key_id_hex, public_key: fromB64(fx.keys.signer_public_key_b64), algorithm: "ML-DSA-44", agent_id: "t", owner: "t", registered_at: "2026-01-01T00:00:00.000Z", expires_at: null, revoked_at: null }]),
    });
    expect(r.verified).toBe(true);
    expect(r.msg.signature).toBe("");
  });
});
