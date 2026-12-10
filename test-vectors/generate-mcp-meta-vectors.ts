/**
 * Vectors for signed `vernot.*` `_meta` members on an MCP tools/call (spec 6.4, "Signed _meta").
 * Keys come from fixed seeds; signatures are hedged, so a rerun gives new signature bytes
 * that verify the same way.
 *
 *   npx tsx test-vectors/generate-mcp-meta-vectors.ts > test-vectors/vernot-mcp-meta.json
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { encodeVernotNQ2 } from "../src/vernot/encoderNQ";
import { encodeVernotBQE } from "../src/vernot/encoderBQE";
import { attachToolCall, jcs, toolCallMessage } from "../src/vernot/mcpEnvelope";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const sha = async (b: Uint8Array) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
const seed = (n: number) => Uint8Array.from({ length: 32 }, (_, i) => (n * 31 + i) & 0xff);

const NOW = "2026-12-10T06:00:00.000Z";
const ARGS = { amount: 100, to: "acct_7" };
const cap = (session: string) => ({ vernot: 1, format: "NQ2", key_id: "f".repeat(64), wire: `example-capability-for-${session}` });

async function main() {
  const client = ml_dsa44.keygen(seed(11));
  const clientId = await sha(client.publicKey);
  const server = await sha(ml_dsa44.keygen(seed(12)).publicKey);

  const sign = async (id: string, meta?: Record<string, unknown>) => {
    const wire = await encodeVernotNQ2(await toolCallMessage("pay", ARGS, id, NOW, meta), client.secretKey, client.publicKey, server);
    return attachToolCall({ name: "pay", arguments: ARGS, ...(meta ? { _meta: meta } : {}) }, wire);
  };
  const s1 = await sign("call_a1b2c3d4e5f6", { "vernot.cap": cap("s1"), "vernot.session": "s1", progressToken: 7 });
  const s2 = await sign("call_b1b2c3d4e5f6", { "vernot.cap": cap("s2"), "vernot.session": "s2" });
  const plain = await sign("call_c1b2c3d4e5f6", { progressToken: 3 });
  const bare = await sign("call_d1b2c3d4e5f6");
  const meta = (p: typeof s1, change: Record<string, unknown>, drop: string[] = []) => {
    const m: Record<string, unknown> = { ...p._meta, ...change };
    for (const k of drop) delete m[k];
    return { ...p, _meta: m };
  };

  // BQE (suite 0x03) to the server's X-Wing key: attachToolCall empties the plain arguments and vernot.* members.
  const xSeed = seed(13);
  const xPk = ml_kem768_x25519.keygen(xSeed).publicKey;
  const bqeMeta = { "vernot.cap": cap("s1"), "vernot.session": "s1" };
  const bqeWire = await encodeVernotBQE(await toolCallMessage("pay", ARGS, "call_e1b2c3d4e5f6", NOW, bqeMeta), client.secretKey, client.publicKey, xPk, { nowMs: Date.parse(NOW) });
  const b1 = attachToolCall({ name: "pay", arguments: ARGS, _meta: { ...bqeMeta, progressToken: 7 } }, bqeWire);
  if (b1._meta!["vernot.cap"] !== undefined || Object.keys(b1.arguments!).length) throw new Error("generator: BQE left plain members");

  const body = (m?: Record<string, unknown>) => jcs(m ? { name: "pay", arguments: ARGS, _meta: m } : { name: "pay", arguments: ARGS });
  const out = {
    description: "Signed vernot.* _meta members on an MCP tools/call (spec 6.4). Each `calls` vector is a full plain params object: verify params._meta[\"vernot/envelope\"] (spec 13), then bind (spec 6.4) and compare with `expect`. `bqe_calls` are the same for BQE: open and verify with recipient_xwing as the receiver's own X-Wing key, then bind as BQE; the plain params carry no arguments and no vernot.* member, and an ok binding returns expect_arguments and expect_meta. `bindings` test the binding step alone: `signed_content` is the verified message's content.",
    verifier: {
      now: NOW, window_ms: 300000, skew_ms: 30000, recipient_key_ids: [server], accept_broadcast: false,
      note: "Each call vector is checked with a fresh seen-set. The signer key is trusted as listed under keys.",
    },
    keys: [{ key_id: clientId, algorithm: "ML-DSA-44", public_key: hex(client.publicKey), seed: hex(seed(11)) }],
    recipient_xwing: { seed: hex(xSeed), public_key: hex(xPk) },
    calls: [
      { name: "vernot.cap and vernot.session signed with the call", params: s1, signed_content: body({ "vernot.cap": cap("s1"), "vernot.session": "s1" }), expect: "ok" },
      { name: "no vernot.* member: content is JCS({name, arguments}) as in 0.1", params: plain, signed_content: body(), expect: "ok" },
      { name: "no _meta besides the envelope", params: bare, signed_content: body(), expect: "ok" },
      { name: "an unsigned member (progressToken) changed", params: meta(s1, { progressToken: 8 }), expect: "ok" },
      { name: "vernot.cap changed", params: meta(s1, { "vernot.cap": cap("s9") }), expect: "binding_mismatch" },
      { name: "vernot.cap lifted from another session's call", params: meta(s1, { "vernot.cap": s2._meta!["vernot.cap"] }), expect: "binding_mismatch" },
      { name: "vernot.session changed", params: meta(s1, { "vernot.session": "s2" }), expect: "binding_mismatch" },
      { name: "vernot.cap dropped", params: meta(s1, {}, ["vernot.cap"]), expect: "binding_mismatch" },
      { name: "vernot.cap added to a call signed without it", params: meta(plain, { "vernot.cap": cap("s1") }), expect: "binding_mismatch" },
    ],
    bqe_calls: [
      { name: "BQE: vernot.* members only inside the encrypted wire", params: b1, expect: "ok", expect_arguments: ARGS, expect_meta: bqeMeta },
      { name: "BQE: the same vernot.* members also sent in plain", params: meta(b1, bqeMeta), expect: "binding_mismatch" },
      { name: "BQE: a vernot.* member added in plain", params: meta(b1, { "vernot.session": "s2" }), expect: "binding_mismatch" },
      { name: "BQE: plain arguments not emptied", params: { ...b1, arguments: ARGS }, expect: "binding_mismatch" },
    ],
    bindings: [
      { name: "signed _meta matches", params: { name: "pay", arguments: ARGS, _meta: { "vernot.session": "s1", x: 1 } }, signed_content: body({ "vernot.session": "s1" }), expect: "ok" },
      { name: "signed _meta is empty", params: { name: "pay", arguments: ARGS }, signed_content: jcs({ name: "pay", arguments: ARGS, _meta: {} }), expect: "invalid_message" },
      { name: "signed _meta holds a member outside vernot.*", params: { name: "pay", arguments: ARGS, _meta: { x: 1 } }, signed_content: jcs({ name: "pay", arguments: ARGS, _meta: { x: 1 } }), expect: "invalid_message" },
      { name: "signed _meta is not an object", params: { name: "pay", arguments: ARGS }, signed_content: jcs({ name: "pay", arguments: ARGS, _meta: "s1" }), expect: "invalid_message" },
      { name: "a member besides name, arguments and _meta", params: { name: "pay", arguments: ARGS }, signed_content: jcs({ name: "pay", arguments: ARGS, extra: 1 }), expect: "invalid_message" },
      { name: "signed without _meta, plain has a vernot.* member", params: { name: "pay", arguments: ARGS, _meta: { "vernot.session": "s1" } }, signed_content: body(), expect: "binding_mismatch" },
      { name: "signed with _meta, plain has none", params: { name: "pay", arguments: ARGS }, signed_content: body({ "vernot.session": "s1" }), expect: "binding_mismatch" },
      { name: "the envelope name is not a signed member", params: { name: "pay", arguments: ARGS, _meta: { "vernot/envelope": { vernot: 1 } } }, signed_content: body(), expect: "ok" },
    ],
  };
  process.stdout.write(JSON.stringify(out, null, 2) + "\n");
}

main().catch((e) => { console.error(e); process.exit(1); });
