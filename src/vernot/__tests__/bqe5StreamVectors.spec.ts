import { describe, it, expect } from "vitest";
import vectors from "../../../test-vectors/vernot-bqe5-stream.json";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "../verifier";
import { verifyBQEDisclosure } from "../encoderBQE";
import { ReplayGuard } from "../replayGuard";
import { createIdentity, publicRecord } from "../sdk";
import { vernotFetch } from "../wrap/a2a";

// Published vectors (test-vectors/vernot-bqe5-stream.json): BQE suite 0x05 and signed A2A streaming.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const doc = vectors as any;
const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const unhex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));
const TS = Date.parse(doc.clock);
const now = () => TS;

describe("published vectors: BQE suite 0x05 (spec 9.8)", () => {
  const { keys, cases } = doc.bqe5;
  const senderPk = b64(keys.sender.public_key_b64);
  const record = (r: { algorithm: string; formats?: string[] }): KeyRecord => ({
    key_id: keys.sender.key_id, public_key: senderPk, algorithm: r.algorithm as KeyRecord["algorithm"], agent_id: "vector-sender",
    owner: "test", registered_at: "2026-01-01T00:00:00Z", expires_at: null, revoked_at: null, ...(r.formats ? { formats: r.formats } : {}),
  });

  it("has the expected cases", () => expect(cases.length).toBe(10));

  for (const c of cases) {
    it(`${c.description} -> ${c.expect}`, async () => {
      const v = await verifyVernot(b64(c.wire_b64), {
        resolver: new StaticKeyResolver([record(c.record)]), mode: "live", now,
        replayGuard: new ReplayGuard({ now }), recipientSecretKey: unhex(keys.recipient_xwing.seed_hex),
      });
      if (c.expect === "verified") {
        expect(v.rejectReason).toBeUndefined();
        expect(v.verified).toBe(true);
        expect({ ...v.msg, signature: "" }).toEqual(doc.bqe5.message);
      } else {
        expect(v.verified).toBe(false);
        expect(v.rejectReason).toBe(c.expect);
      }
    });
  }

  it("the disclosure key opens the first case for a third party (spec 9.6)", async () => {
    const d = await verifyBQEDisclosure(b64(cases[0].wire_b64), senderPk, b64(doc.bqe5.disclosure_key_b64));
    expect(d.verified).toBe(true);
    expect(d.msg.content).toBe(doc.bqe5.message.content);
  });
});

describe("published vectors: signed A2A streaming (spec 6.5)", () => {
  const { keys, request, streams } = doc.streaming;
  for (const s of streams) {
    for (const c of s.cases) {
      it(`${s.agent}: ${c.description}`, async () => {
        const client = await createIdentity({ seed: unhex(keys.client.seed_hex) });
        const agent = await createIdentity({ hybrid: keys[s.agent].algorithm === "MLDSA44-Ed25519", seed: unhex(keys[s.agent].seed_hex) });
        expect(agent.keyId).toBe(keys[s.agent].key_id);
        const peers = [publicRecord(client), publicRecord(agent)];
        const f = vernotFetch({ identity: client, peers, to: agent.keyId, format: s.format, now },
          async () => new Response(c.sse, { headers: { "content-type": "text/event-stream" } }));
        const res = await f("https://agent.example/a2a", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) });
        const got = (await res.text()).split(/\r?\n\r?\n/).filter((b) => b.trim()).map((b) => {
          const j = JSON.parse(b.split("\n").find((l) => l.startsWith("data:"))!.slice(5));
          return j.error ? `error:${j.error.data?.vernot}` : "ok";
        });
        expect(got).toEqual(c.expect);
      });
    }
  }
});
