// Generators for harness/fuzz/node-python.fuzz.ts. Most cases are broken first and signed afterwards, with the
// fuzzer's own keys: a bad signature would stop both verifiers before they reach the code worth comparing.
import fc from "fast-check";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { hkdfSync, createCipheriv, createHash } from "node:crypto";
import type { VernotJ } from "../../../src/vernot/core";
import { TYPE_MAP, KEY_CODEBOOK, VALUE_CODEBOOK } from "../../../src/vernot/codebook";
import { encodeVernotNQ2, NQ2_SIG_CONTEXT } from "../../../src/vernot/encoderNQ";
import { jcs } from "../../../src/vernot/jcs";
import { SJ_CONTEXT } from "../../../src/vernot/signedJ";
import { GRANT_CONTEXT } from "../../../src/vernot/delegation";
import { APPROVAL_CONTEXT } from "../../../src/vernot/approval";
import { GRANT_REVOCATION_CONTEXT, signGrantStatus, GRANT_STATUS_CONTEXT } from "../../../src/vernot/grantRevocation";
import { REGISTRY_SIG_CONTEXT, buildFeed } from "../../../src/vernot/registryAuthority";
import { TransparencyLog, MemoryLogStore } from "../../../src/vernot/transparencyLog";
import type { Request } from "./peer";

const te = new TextEncoder();
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const cat = (...p: Uint8Array[]) => new Uint8Array(Buffer.concat(p));

/** A whole second: the verifiers' clock. Everything else is an offset from it. */
export const NOW = Date.UTC(2027, 0, 1, 12, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();

interface Id { sk: Uint8Array; pk: Uint8Array; kid: string }
const id = (n: number): Id => {
  const k = ml_dsa44.keygen(new Uint8Array(32).fill(n));
  return { sk: k.secretKey, pk: k.publicKey, kid: hex(sha256(k.publicKey)) };
};
const ME = id(1), ROOT = id(2), SUBS = Array.from({ length: 9 }, (_, i) => id(10 + i)), REGISTRY = id(40);
const XW_SEED = new Uint8Array(32).fill(7);
const XW = ml_kem768_x25519.keygen(XW_SEED);
/** No randomness in the signature, so a seed gives the same run again. */
const sign = (who: Id, bytes: Uint8Array, context: Uint8Array) => ml_dsa44.sign(bytes, who.sk, { context, extraEntropy: false });
const keyOf = (k: Id, extra: object = {}) => ({ key_id: k.kid, public_key_b64: b64(k.pk), algorithm: "ML-DSA-44", ...extra });

// ─── Awkward values ─────────────────────────────────────────────────────────

/** `raw("1.0")` renders as the JSON literal 1.0, which a plain JSON.stringify could not write. */
const raw = (lit: string) => `@raw:${lit}`;
const render = (v: unknown): string => JSON.stringify(v).replace(/"@raw:([^"]*)"/g, "$1").replace(/"@nest:(\d+)"/g, (_, n: string) => nest(Number(n)));

const NUMBERS = ["0", "-0", "-0.0", "0e99999", "1", "1.0", "1e0", "0.1", "1e-7", "0.000001", "1.5e300", "5e-324", "1e400", "-1e400", "1e21", "9007199254740991", "9007199254740992",
  "9007199254740993", "-9007199254740993", "9007199254740991.5", "9.007199254740993e15", "0.10000000000000000001", "100.4999999999999999999", "123456789012345680000", "1E5", "1".repeat(400), "-1", "2.50", "4.35"];
const STRINGS = ["", " ", "a", "é", "e\u0301", "\u0000", "\u001c", "\u0085", "\u00a0", "\ufeff", "\u200b", "\u2028", "\ud83d\ude00", "\ud800", "\udc00x", "\uffff", "__proto__", "constructor", "0", "10", "\"", "\\", "/", "~", "<&>", "\u007f",
  "\ud83d\ude00".repeat(65), "x".repeat(128), "x".repeat(129)];
const num = fc.constantFrom(...NUMBERS).map(raw);
const str = fc.oneof({ weight: 3, arbitrary: fc.constantFrom(...STRINGS) }, { weight: 1, arbitrary: fc.string({ unit: "binary", maxLength: 12 }) });
const scalar = fc.oneof(num, str, fc.constantFrom<unknown>(null, true, false), fc.integer({ min: -5, max: 500 }));
const anyJson: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
  v: fc.oneof({ depthSize: "small" }, scalar, fc.array(tie("v"), { maxLength: 3 }), fc.dictionary(str, tie("v"), { maxLength: 3 })),
})).v;
const nest = (n: number, leaf = "1") => `${'{"a":'.repeat(n)}${leaf}${"}".repeat(n)}`;
/** `rawNest(300)` renders as 300 objects, one inside the other, without building them here. */
const rawNest = (n: number) => `@nest:${n}`;
const deep = fc.constantFrom(62, 63, 64, 65, 66, 200, 255, 256, 257, 400).map(rawNest);

const timesNear = (edges: number[]) => fc.tuple(fc.constantFrom(...edges), fc.constantFrom(-1000, -1, 0, 1, 1000)).map(([e, d]) => NOW + e + d);
const ODD_TIMES = ["2026-02-30T00:00:00.000Z", "2027-02-29T00:00:00.000Z", "2026-12-31T24:00:00.000Z", "2026-12-31T23:59:60.000Z", "2027-01-01T12:00:00Z", "2027-01-01T12:00:00.000+00:00",
  "2027-01-01T12:00:00.0000Z", "2027-01-01 12:00:00.000Z", "0000-01-01T00:00:00.000Z", "1969-12-31T23:59:59.999Z", "9999-12-31T23:59:59.999Z", "2027-13-01T00:00:00.000Z", "2027-01-01T12:00:00.000Z\n", "", "2027-01-01t12:00:00.000z",
  "\u0662027-01-01T12:00:00.000Z"];
const DAY = 86_400_000;

/** A change to one place of a JSON text. */
const textEdit = (t: string): fc.Arbitrary<string> => fc.oneof(
  { weight: 4, arbitrary: fc.constant(t) },
  { weight: 1, arbitrary: fc.nat(Math.max(0, t.length - 1)).map((i) => t.slice(0, i) + t.slice(i + 1)) },
  { weight: 1, arbitrary: fc.tuple(fc.nat(t.length), fc.constantFrom(" ", "\n", "\u00a0", "\ufeff", ",", "0", "-", "\\", "\u0001", "}", "NaN", "/**/")).map(([i, s]) => t.slice(0, i) + s + t.slice(i)) },
  { weight: 1, arbitrary: fc.constantFrom(...["id", "content", "to", "scope", "alg", "a"]).map((k) => t.replace("{", `{"${k}":"first",`)) },
  { weight: 1, arbitrary: fc.constantFrom(`\ufeff${t}`, `${t} `, `${t}{}`, `[${t}]`, "") },
);

// ─── JSON and JCS ───────────────────────────────────────────────────────────

const canonical: fc.Arbitrary<Request> = fc.oneof(anyJson, deep).map(render).chain(textEdit).map((text) => ({ op: "json.canonical", input: { text } }));

// ─── Messages ───────────────────────────────────────────────────────────────

const verifier = { now: iso(NOW).replace(".000Z", "Z"), window_ms: 300_000, skew_ms: 30_000, recipient_key_ids: [ME.kid], xwing_secret_key_b64: b64(XW_SEED), deliveries: 2 };
const KEY_TIMES = [iso(NOW - 1), iso(NOW), iso(NOW + 1), "2027-01-01T13:00:00+01:00", "2027-01-01T13:00:01+01:00", "2027-01-01T12:00:00Z", "2027-01-01T12:00:01Z", "2027-01-01T12:00:00.001+00:00", "2027-01-01T12:00:00.123456Z"];
const signerKey = fc.oneof(
  { weight: 8, arbitrary: fc.constant({}) },
  { weight: 2, arbitrary: fc.constantFrom(...KEY_TIMES).map((expires_at) => ({ expires_at })) },
  { weight: 1, arbitrary: fc.constantFrom(...KEY_TIMES).map((revoked_at) => ({ revoked_at })) },
  { weight: 1, arbitrary: fc.constantFrom([], ["SJ1"], ["NQ2"], ["NQ3"]).map((formats) => ({ formats })) },
).map((extra) => [keyOf(ROOT, extra)]);

const TYPES = Object.keys(TYPE_MAP);
const time = fc.oneof({ weight: 12, arbitrary: fc.constant(iso(NOW - 5000)) }, { weight: 3, arbitrary: timesNear([-300_000, 30_000, 0]).map(iso) }, { weight: 1, arbitrary: fc.constantFrom(...ODD_TIMES) });
const often = <T>(good: T, bad: fc.Arbitrary<unknown>) => fc.oneof({ weight: 14, arbitrary: fc.constant<unknown>(good) }, { weight: 1, arbitrary: bad });
const metadata = fc.oneof({ weight: 4, arbitrary: fc.constant({}) }, { weight: 3, arbitrary: fc.dictionary(fc.oneof(str, fc.constantFrom(...Object.keys(KEY_CODEBOOK))), fc.oneof(scalar, fc.constantFrom(...Object.keys(VALUE_CODEBOOK))), { maxLength: 4 }) },
  { weight: 1, arbitrary: deep }, { weight: 1, arbitrary: anyJson });
const message = fc.record({
  id: often("req_0123456789ab", str), type: often("tool_call", fc.oneof(fc.constantFrom(...TYPES), str)), content: often("pay 5", str),
  confidence: often(null, fc.oneof(num, fc.constantFrom(raw("0.12345"), raw("0.00005"), true, "1"))), metadata, timestamp: time,
});

const signedJ: fc.Arbitrary<Request> = fc.tuple(message, signerKey, fc.constantFrom(ME.kid, ME.kid, ME.kid, ME.kid, "0".repeat(64), ROOT.kid),
  often("good", fc.constantFrom("extra", "missing", "flip", "vernot1.0", "true", "pad", "bits")), fc.boolean()).chain(([m, keys, to, how, edit]) => {
  const body = (how === "missing" ? render({ ...m, content: undefined }) : how === "extra" ? render({ ...m, note: 1 }) : render(m));
  const head = `"vernot":1,"format":"SJ1","alg":"ML-DSA-44","key_id":"${ROOT.kid}","to":"${to}","message":${body}`;
  let bytes: Uint8Array;
  try { bytes = te.encode(jcs(JSON.parse(`{${head}}`))); } catch { bytes = te.encode(head); }
  let sig = b64url(sign(ROOT, bytes, SJ_CONTEXT));
  if (how === "flip") sig = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
  if (how === "pad") sig += "=";
  if (how === "bits") sig = sig.slice(0, -1) + String.fromCharCode(sig.charCodeAt(sig.length - 1) + 1);
  const text = `{${how === "vernot1.0" ? head.replace(":1,", ":1.0,") : how === "true" ? head.replace(":1,", ":true,") : head},"sig":"${sig}"}`;
  return (edit ? textEdit(text) : fc.constant(text)).map((t) => ({ op: "sj.text", input: { text: t, keys, verifier } }));
});

const edit = (len: number) => fc.oneof(
  fc.record({ k: fc.constant("set"), i: fc.nat(len - 1), v: fc.oneof(fc.nat(255), fc.constantFrom(0, 0x80, 0xff, 2, 3, 5, 6)) }),
  fc.record({ k: fc.constant("cut"), i: fc.nat(len - 1), v: fc.integer({ min: 1, max: 8 }) }),
  fc.record({ k: fc.constant("insert"), i: fc.nat(len), v: fc.nat(255) }),
);
const applyEdits = (b: Uint8Array, es: { k: string; i: number; v: number }[]) => es.reduce((w, e) => {
  const i = Math.min(e.i, w.length - 1);
  if (e.k === "set") { const o = w.slice(); o[i] = e.v; return o; }
  return e.k === "cut" ? cat(w.subarray(0, i), w.subarray(i + e.v)) : cat(w.subarray(0, i), Uint8Array.of(e.v), w.subarray(i));
}, b);

/** A hand-written N metadata block, so reserved tags, codes and odd floats come up often. */
const metaBytes: fc.Arbitrary<Uint8Array> = fc.letrec<{ meta: Uint8Array; val: Uint8Array }>((tie) => {
  const lit = (s: string) => { const b = te.encode(s); return cat(Uint8Array.of(b.length >> 8, b.length & 255), b); };
  return {
    val: fc.oneof({ depthSize: "small" },
      fc.constantFrom(Uint8Array.of(0), Uint8Array.of(6, 1), Uint8Array.of(6, 0), Uint8Array.of(6, 2), Uint8Array.of(4), Uint8Array.of(7)),
      fc.oneof(fc.double(), fc.constantFrom(NaN, Infinity, -0, 1e21, 2 ** 53, 5e-324)).map((d) => { const b = new Uint8Array(9); b[0] = 1; new DataView(b.buffer).setFloat64(1, d); return b; }),
      fc.nat(255).map((c) => Uint8Array.of(2, c)),
      fc.oneof(str, fc.constantFrom(...Object.keys(VALUE_CODEBOOK))).map((s) => cat(Uint8Array.of(3), lit(s))),
      fc.uint8Array({ maxLength: 4 }).map((b) => cat(Uint8Array.of(3, 0, b.length), b)),
      tie("meta").map((m) => cat(Uint8Array.of(5), m))),
    meta: fc.array(fc.tuple(fc.oneof(fc.nat(127).map((c) => Uint8Array.of(0x80 | c)), fc.oneof(str, fc.constantFrom(...Object.keys(KEY_CODEBOOK))).map((s) => cat(Uint8Array.of(0), lit(s)))), tie("val")), { maxLength: 4 })
      .map((es) => cat(Uint8Array.of(0, es.length), ...es.flat())),
  };
}).meta;

const TS8 = (ms: number) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(ms)); return b; };
const nq2: fc.Arbitrary<Request> = fc.tuple(
  fc.record({ type: often(TYPE_MAP.tool_call, fc.nat(255)), conf: often(0xffff, fc.nat(0xffff)), id: often(cat(Uint8Array.of(0, 0, 2), te.encode("m1")), fc.oneof(str.map((s) => { const b = te.encode(s); return cat(Uint8Array.of(0, 0, b.length), b.subarray(0, 255)); }), fc.uint8Array({ minLength: 7, maxLength: 7 }))),
    ts: fc.oneof({ weight: 4, arbitrary: fc.constant(NOW - 5000) }, { weight: 2, arbitrary: timesNear([-300_000, 30_000]) }, { weight: 1, arbitrary: fc.constantFrom(0, 253402300799999, 253402300800000, 2 ** 53) }),
    content: often("hi", str), meta: metaBytes }),
  fc.array(edit(60), { maxLength: 2 }), fc.boolean(), signerKey, fc.boolean(),
).map(([p, es, doEdit, keys, flipAfter]) => {
  const c = te.encode(p.content as string);
  let body = cat(Uint8Array.of(0x11, p.type as number, (p.conf as number) >> 8, (p.conf as number) & 255), p.id as Uint8Array, TS8(p.ts), Uint8Array.of(c.length >> 8, c.length & 255), c, p.meta);
  if (doEdit) { body = applyEdits(body, es); body[0] = 0x11; }
  const signed = cat(body, Buffer.from(ME.kid, "hex"), Buffer.from(ROOT.kid, "hex"));
  const wire = cat(signed, sign(ROOT, signed, NQ2_SIG_CONTEXT));
  if (doEdit && flipAfter && es[0]) wire[(es[0].i * 41) % wire.length] ^= 1;
  return { op: "verify", input: { wire_b64: b64(wire), keys, verifier } };
});

/** Any bytes at all, and short cuts of a good wire, before a signature could matter. */
let goodNq: Uint8Array;
const framing: fc.Arbitrary<Request> = fc.tuple(
  fc.oneof(fc.uint8Array({ maxLength: 200 }), fc.tuple(fc.constantFrom(0x08, 0x0f, 0x11, 0x12, 0x13, 0x16, 0x17, 0x18), fc.uint8Array({ maxLength: 3000, size: "max" })).map(([v, b]) => cat(Uint8Array.of(v), b)),
    fc.nat(2600).map((n) => goodNq.subarray(0, n)), fc.array(edit(2600), { minLength: 1, maxLength: 2 }).map((es) => applyEdits(goodNq, es))), signerKey, fc.boolean(),
  fc.constantFrom("NQ2", "BQE", "SJ1", "NQ", "nq2")).map(([w, keys, env, format]) => ({
  op: "verify", input: { ...(env ? { envelope: { vernot: 1, format, key_id: w.length > 2452 ? hex(w.slice(w.length - 2452, w.length - 2420)) : ROOT.kid, wire: b64url(w) } } : { wire_b64: b64(w) }), keys, verifier },
}));

/** BQE suite 0x03 (spec 9.5) around any plaintext and header, signed and encrypted for real. */
function sealBqe(t: Uint8Array, p: { type: number; conf: number; sentAt: number; padByte: number; len: number; flags: number }): Uint8Array {
  const ctx = te.encode("vernot-bqe-v3"), sk = Buffer.from(ROOT.kid, "hex"), rk = sha256(XW.publicKey);
  const nonce = createHash("sha256").update(t).update(String(p.sentAt)).digest().subarray(0, 16);
  const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(XW.publicKey);
  const k = new Uint8Array(hkdfSync("sha256", sharedSecret, new Uint8Array(0), cat(ctx, Uint8Array.of(3), sk, rk, nonce), 32));
  const kc = sha256(cat(te.encode("vernot-bqe-v3-commit"), Uint8Array.of(0), k));
  const a = cat(Uint8Array.of(0x08, p.type, p.conf >> 8, p.conf & 255, 3, p.flags), sk, rk, nonce, TS8(p.sentAt), kc, cipherText);
  const P = new Uint8Array(Math.ceil((4 + t.length) / 256) * 256);
  new DataView(P.buffer).setUint32(0, t.length + p.len);
  P.set(t, 4);
  if (p.padByte) P[P.length - 1] = p.padByte;
  const iv = nonce.subarray(0, 12), c = createCipheriv("aes-256-gcm", k, iv); c.setAAD(a);
  const ct = cat(c.update(P), c.final(), c.getAuthTag());
  const e = new Uint8Array(4); new DataView(e.buffer).setUint32(0, P.length);
  const u = cat(a, iv, e, ct);
  return cat(u, Uint8Array.of(2420 >> 8, 2420 & 255), sign(ROOT, u, ctx), p.flags & 1 ? ROOT.pk : new Uint8Array(0));
}
const bqe: fc.Arbitrary<Request> = fc.tuple(
  message, fc.record({ type: often(TYPE_MAP.tool_call, fc.nat(255)), conf: often(0xffff, fc.nat(0xffff)), sentAt: fc.oneof({ weight: 5, arbitrary: fc.constant(NOW - 5000) }, { weight: 2, arbitrary: timesNear([-300_000, 30_000]) }),
    padByte: often(0, fc.nat(255)), len: often(0, fc.constantFrom(-1, 1, 2, 300)), flags: fc.constantFrom(0, 1, 1, 1, 2) }),
  fc.oneof({ weight: 5, arbitrary: fc.constant(null) }, { weight: 1, arbitrary: timesNear([-DAY - 5000, 25_000]).map(iso) }), signerKey, fc.boolean(), fc.boolean(),
).chain(([m, p, inner, keys, doEdit, badUtf8]) => {
  const t = render({ id: m.id, content: m.content, metadata: m.metadata, timestamp: inner ?? m.timestamp });
  return (doEdit ? textEdit(t) : fc.constant(t)).map((text) => {
    const bytes = te.encode(text);
    if (badUtf8 && doEdit && bytes.length > 12) bytes[10] = 0xff;
    return { op: "verify", input: { wire_b64: b64(sealBqe(bytes, p as never)), keys, verifier } };
  });
});

// ─── Delegation ─────────────────────────────────────────────────────────────

const action = fc.oneof({ weight: 6, arbitrary: fc.constant("mcp:tool:pay") }, { weight: 1, arbitrary: fc.constantFrom("mcp:tool:pay:x", "mcp:tool", "mcp:tool:*", "mcp:tool:\ufeff", "mcp:tool:\u001c", "mcp:tool:\u0085", "mcp:tool:\u00a0", "mcp:tool:pay\n", "MCP:x", "", "mcp::x") });
const scopeEntry = fc.oneof({ weight: 6, arbitrary: fc.constantFrom("mcp:tool:*", "*", "mcp:tool:pay", "mcp:*") },
  { weight: 1, arbitrary: fc.constantFrom("mcp:tool:\ufeff", "mcp:tool:\u001c", "mcp:tool:\u0085", "mcp:tool:pay\n", "mcp:tool*", "**", ":*", "mcp:" + "x".repeat(252), "mcp:" + "x".repeat(253), "mcp:" + "\ud83d\ude00".repeat(127), "mcp:\ud800") });
const field = fc.constantFrom("/amount", "/amount", "/amount", "", "/list/0", "/list/1", "/list/00", "/list/-", "/list/9", "/a~1b", "/m~0n", "/a~01b", "/__proto__", "/length", "/list/length", "amount", "/nested/x", "/list/\u0661", "/list/" + "9".repeat(5000));
const caveat: fc.Arbitrary<unknown> = fc.oneof(
  fc.record({ type: fc.constantFrom("max", "min", "budget"), field, value: fc.oneof(fc.constantFrom(5, 100, raw("5.0")), scalar) }),
  fc.record({ type: fc.constant("eq"), field, value: scalar }), fc.record({ type: fc.constant("in"), field, values: fc.array(scalar, { maxLength: 4 }) }),
  fc.record({ type: fc.constant("to"), key_ids: fc.constantFrom<unknown>([ME.kid], [], [ROOT.kid], ME.kid, [1]) }),
  fc.constantFrom<unknown>({ type: "once" }, { type: "once", x: 1 }, { type: "live_status" }, { type: "new_rule" }, { type: 1 }, null, { type: "max", field: "/amount" }, { type: "eq", field: "/missing", value: null }, { type: "eq", field: "/amount" }),
);
const args = fc.record({ amount: fc.oneof(fc.constantFrom(5, 99, 100), scalar), list: fc.array(scalar, { maxLength: 3 }), "a/b": scalar, "m~n": scalar, nested: fc.dictionary(fc.constant("x"), scalar) });
interface Link { scope: string[]; caveats: unknown[]; nb: number; ttl: number; id: unknown; principal?: unknown; odd: string; badTime: string; sig: string }
const link: fc.Arbitrary<Link> = fc.record({
  scope: fc.oneof({ weight: 9, arbitrary: fc.constant(["mcp:tool:*"]) }, { weight: 2, arbitrary: fc.array(scopeEntry, { minLength: 0, maxLength: 3 }) }),
  caveats: fc.oneof({ weight: 5, arbitrary: fc.constant([]) }, { weight: 4, arbitrary: fc.array(caveat, { maxLength: 3 }) }),
  nb: fc.oneof({ weight: 12, arbitrary: fc.constant(-60_000) }, { weight: 1, arbitrary: fc.constantFrom(29_999, 30_000, 30_001, -60_001, -59_999) }),
  ttl: fc.oneof({ weight: 12, arbitrary: fc.constant(3_600_000) }, { weight: 1, arbitrary: fc.constantFrom(59_999, 60_000, 60_001, 3_600_001, 0, -1, 7 * DAY, 7 * DAY + 1) }),
  id: fc.oneof({ weight: 12, arbitrary: fc.constant("grt_1") }, { weight: 1, arbitrary: str }),
  principal: fc.oneof({ weight: 12, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary: fc.oneof(str, fc.constantFrom("\ud83d\ude00".repeat(257), null)) }),
  odd: fc.oneof({ weight: 20, arbitrary: fc.constant("") }, { weight: 1, arbitrary: fc.constantFrom("parent", "issuer", "unknown", "nullparent", "version1.0", "versiontrue", "nb", "exp", "deep") }),
  badTime: fc.constantFrom(...ODD_TIMES),
  sig: fc.oneof({ weight: 20, arbitrary: fc.constant("") }, { weight: 1, arbitrary: fc.constantFrom("flip", "pad", "bits", "number") }),
});

const chain: fc.Arbitrary<Request> = fc.tuple(
  fc.oneof({ weight: 6, arbitrary: fc.integer({ min: 1, max: 4 }) }, { weight: 1, arbitrary: fc.constantFrom(0, 7, 8, 9) }), fc.array(link, { minLength: 9, maxLength: 9 }),
  fc.array(fc.record({ action, args: fc.oneof({ weight: 6, arbitrary: args }, { weight: 1, arbitrary: scalar }), recipient: fc.constantFrom(ME.kid, ME.kid, ROOT.kid) }), { minLength: 1, maxLength: 3 }),
  fc.record({ revoked: fc.constantFrom(null, [], [[ROOT.kid, "grt_1"]], [[ME.kid, "grt_1"]]), ledger: fc.boolean() }),
  fc.oneof({ weight: 8, arbitrary: fc.constant(-1) }, { weight: 2, arbitrary: fc.nat(3) }), fc.constantFrom(...KEY_TIMES), fc.constantFrom("expires_at", "revoked_at", "compromised_since"), fc.boolean(),
).chain(([n, links, actions, state, keyOdd, keyTime, keyField, doEdit]) => {
  const who = [ROOT, ...SUBS];
  const texts: string[] = [];
  for (let i = 0; i < n; i++) {
    const l = links[i];
    const g: Record<string, unknown> = {
      vernot_grant: l.odd === "version1.0" ? raw("1.0") : l.odd === "versiontrue" ? true : 1, id: l.id, issuer: l.odd === "issuer" ? ME.kid : who[i].kid, subject: who[i + 1].kid, ...(l.principal !== undefined ? { principal: l.principal } : {}),
      scope: l.scope, caveats: l.odd === "deep" ? [{ type: "new_rule", v: rawNest(400) }] : l.caveats, not_before: l.odd === "nb" ? l.badTime : iso(NOW + l.nb), expires_at: l.odd === "exp" ? l.badTime : iso(NOW + l.nb + l.ttl),
      ...(l.odd === "unknown" ? { extra: 1 } : {}),
    };
    if (i > 0) {
      let h: string;
      try { h = hex(sha256(te.encode(jcs(JSON.parse(texts[i - 1]))))); } catch { h = hex(sha256(te.encode(texts[i - 1]))); }
      g.parent = l.odd === "parent" ? "0".repeat(64) : h;
    } else if (l.odd === "nullparent") g.parent = null;
    const body = render(g);
    let bytes: Uint8Array;
    try { bytes = te.encode(jcs(JSON.parse(body))); } catch { bytes = te.encode(body); }
    let sig = b64url(sign(who[i], bytes, GRANT_CONTEXT));
    if (l.sig === "flip") sig = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    if (l.sig === "pad") sig += "=";
    if (l.sig === "bits") sig = sig.slice(0, -1) + String.fromCharCode(sig.charCodeAt(sig.length - 1) + 1);
    texts.push(`${body.slice(0, -1)},"sig":${l.sig === "number" ? 5 : JSON.stringify(sig)}}`);
  }
  const chain = `[${texts.join(",")}]`;
  const keys = who.slice(0, Math.max(1, n)).map((k, i) => keyOf(k, i === keyOdd && keyField !== "compromised_since" ? { [keyField]: keyTime } : {}));
  return (doEdit ? textEdit(chain) : fc.constant(chain)).map((chain_text) => ({
    op: "delegation.message", input: { chain_text, signer: who[n].kid, actions_text: render(actions), roots: [ROOT.kid], at_ms: NOW, keys, ...state },
  }));
});
/** Texts that are not chains, including ones nested deeper than a JSON reader likes. */
const notAChain: fc.Arbitrary<Request> = fc.oneof(
  anyJson.map(render), fc.constantFrom(100, 1000, 5000, 30_000).chain((n) => fc.constantFrom("[".repeat(n), "[".repeat(n) + "]".repeat(n), `[${nest(Math.min(n, 9000))}]`, "9".repeat(n), `[{"id":${"9".repeat(n)}}]`)),
).map((chain_text) => ({ op: "delegation.message", input: { chain_text, signer: ME.kid, actions_text: '[{"action":"mcp:tool:pay"}]', roots: [ROOT.kid], at_ms: NOW, keys: [keyOf(ROOT)], revoked: null, ledger: false } }));
const delegation = fc.oneof({ weight: 5, arbitrary: chain }, { weight: 1, arbitrary: notAChain });

/** What both JSON readers take: the two sides of these checks get an object, not text. */
const readable = (t: string) => { try { JSON.parse(t); return true; } catch { return false; } };
/** An edit that is still JSON, else the text as it was. Not a filter: that retries, and may never end. */
export const readableEdit = (text: string) => textEdit(text).map((t) => (readable(t) ? t : text));
/** An object signed by `who` as it is, its JSON text then changed or not. */
const signed = (who: Id, o: object, context: Uint8Array, doEdit: boolean): fc.Arbitrary<string> => {
  const body = render(o);
  let bytes: Uint8Array;
  try { bytes = te.encode(jcs(JSON.parse(body))); } catch { bytes = te.encode(body); }
  const text = `${body.slice(0, -1)},"sig":"${b64url(sign(who, bytes, context))}"}`;
  return doEdit ? readableEdit(text) : fc.constant(text);
};

/** A person's approval of one action (spec 12.10), signed by the approver's own key. */
const approval: fc.Arbitrary<Request> = fc.tuple(
  fc.record({
    vernot_approval: often(1, fc.constantFrom<unknown>(raw("1.0"), true, 2)), id: often("apr_1", str), approver: fc.constant(ROOT.kid), agent: often(ME.kid, str), target: fc.constant("0".repeat(64)),
    principal: fc.oneof({ weight: 8, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary: fc.oneof(str, fc.constant("\ud83d\ude00".repeat(257))) }), decision: often("approved", fc.constantFrom("denied", "maybe")),
    action, trail: fc.oneof({ weight: 8, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary: str }), method: fc.oneof({ weight: 8, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary: fc.constantFrom("passkey", "Passkey", "a\n") }),
    signed_at: fc.oneof({ weight: 8, arbitrary: fc.constant(iso(NOW - 1000)) }, { weight: 2, arbitrary: timesNear([30_000]).map(iso) }, { weight: 1, arbitrary: fc.constantFrom(...ODD_TIMES) }),
    expires_at: fc.oneof({ weight: 5, arbitrary: fc.constant(undefined) }, { weight: 3, arbitrary: timesNear([0, 7 * DAY - 1000]).map(iso) }, { weight: 1, arbitrary: fc.constantFrom(...ODD_TIMES) }), extra: often(undefined, scalar),
  }), signerKey, fc.boolean()).chain(([a, keys, doEdit]) => signed(ROOT, a, APPROVAL_CONTEXT, doEdit).map((text) => ({ op: "approval.verify", input: { text, keys, approvers: [ROOT.kid], at_ms: NOW } })));

// ─── Clocks and replay ──────────────────────────────────────────────────────

/** A clock that mostly moves on, and sometimes jumps or steps back (drift, NTP, a restored VM). */
const clock = fc.array(fc.constantFrom(0, 1, 1000, 29_999, 30_000, 30_001, 60_000, 299_999, 300_000, 300_001, 3_600_000, DAY, DAY + 60_001, -1, -1000, -29_999, -30_000, -30_001, -300_000, -DAY), { minLength: 1, maxLength: 12 })
  .map((d) => { let t = NOW; return d.map((x) => (t += x)); });
const replay: fc.Arbitrary<Request> = clock.chain((ts) => fc.tuple(
  fc.array(fc.tuple(fc.constantFrom("a", "b"), fc.constantFrom(-300_001, -300_000, -299_999, -1000, 0, 29_999, 30_000, 30_001, -60_001, -DAY), fc.boolean()), { minLength: ts.length, maxLength: ts.length }),
  fc.constantFrom([300_000, 30_000, DAY], [300_000, 30_000, 300_000], [60_000, 0, 60_000], [DAY, 30_000, DAY]))
  .map(([s, [w, k, mw]]) => ({ op: "replay.run", input: { window_ms: w, skew_ms: k, max_window_ms: mw, steps: ts.map((now, i) => ({ now, id: s[i][0], ts: s[i][2] ? NOW : now + s[i][1] })) } })));

// ─── Revocation ─────────────────────────────────────────────────────────────

const GID = "grt_1";
const rpk = b64(REGISTRY.pk);
const statusBody = fc.record({
  issuer: often(ROOT.kid, fc.constantFrom<unknown>(ME.kid, 1)), grant_id: often(GID, str), revoked: fc.oneof({ weight: 6, arbitrary: fc.boolean() }, { weight: 1, arbitrary: fc.constantFrom<unknown>(0, 1, null, "true") }),
  revoked_at: fc.oneof({ weight: 3, arbitrary: fc.constant(undefined) }, { weight: 2, arbitrary: fc.constantFrom<unknown>(iso(NOW - 1000), null, ...ODD_TIMES) }), extra: fc.oneof({ weight: 5, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary: anyJson }),
});
const statusRead: fc.Arbitrary<Request> = fc.tuple(statusBody, fc.oneof({ weight: 5, arbitrary: timesNear([-300_000, -5000, 30_000, 0]).map(iso) }, { weight: 1, arbitrary: fc.constantFrom(...ODD_TIMES) }), fc.constantFrom(300_000, 5000), fc.boolean())
  .chain(([s, issued_at, max_age_ms, doEdit]) => {
    const body = render({ status: s, issued_at });
    let bytes: Uint8Array;
    try { bytes = te.encode(jcs(JSON.parse(body))); } catch { bytes = te.encode(body); }
    const text = `${body.slice(0, -1)},"signature":"${b64url(sign(REGISTRY, bytes, GRANT_STATUS_CONTEXT))}"}`;
    return (doEdit ? readableEdit(text) : fc.constant(text)).map((answer_text) => ({ op: "grant_status.read", input: { answer_text, registry_pk_b64: rpk, issuer: ROOT.kid, grant_id: GID, now_ms: NOW, max_age_ms } }));
  });
/** A cached answer over a drifting clock, with outages and answers that are already old. */
const statusRun: fc.Arbitrary<Request> = clock.chain((ts) => fc.tuple(
  fc.array(fc.record({ kind: fc.constantFrom("active", "active", "active", "down", "revoked"), age: fc.constantFrom(0, 4999, 5000, 5001, 270_000, 299_999, 300_000, 300_001, -30_000, -30_001), fresh: fc.boolean() }), { minLength: ts.length, maxLength: ts.length }), fc.constantFrom(30_000, 0, 300_000, 900_000))
  .map(([s, cache_ms]) => ({
    op: "grant_status.run", input: { registry_pk_b64: rpk, issuer: ROOT.kid, grant_id: GID, cache_ms,
      steps: ts.map((now, i) => ({ now, fresh: s[i].fresh, answer: s[i].kind === "down" ? null : signGrantStatus({ issuer: ROOT.kid, grant_id: GID, revoked: s[i].kind === "revoked" }, REGISTRY.sk, now - s[i].age) })) },
  })));

const revocation: fc.Arbitrary<Request> = fc.tuple(
  fc.record({ grant_id: often(GID, str), signed_at: often(iso(NOW), fc.constantFrom(...ODD_TIMES)), by: fc.constantFrom("", "", "same", "other", "none", "revoked", "self"),
    reason_sha256: fc.constantFrom<unknown>(undefined, "0".repeat(64), "x", null), extra: often(undefined, fc.constant(1)), v: often(1, fc.constantFrom<unknown>(raw("1.0"), true, 2)) }), fc.boolean(),
).map(([r, flip]) => {
  const by = SUBS[0], body = render({ vernot_grant_revocation: r.v, issuer: ROOT.kid, grant_id: r.grant_id, ...(r.by ? { revoked_by: r.by === "self" ? ROOT.kid : by.kid } : {}), signed_at: r.signed_at, reason_sha256: r.reason_sha256, extra: r.extra });
  const sig = sign(r.by && r.by !== "self" ? by : ROOT, te.encode(jcs(JSON.parse(body))), GRANT_REVOCATION_CONTEXT);
  if (flip && r.by === "same") sig[5] ^= 1;
  return { op: "grant_revocation.verify", input: { text: `${body.slice(0, -1)},"sig":"${b64url(sig)}"}`,
    keys: [keyOf(ROOT, { owner: "acme" }), ...(r.by === "none" ? [] : [keyOf(by, { owner: r.by === "other" ? "evil" : "acme", ...(r.by === "revoked" ? { revoked_at: iso(NOW - 1) } : {}) })])] } };
});

const record: fc.Arbitrary<Request> = fc.tuple(
  fc.record({ expires_at: often(null, fc.constantFrom<unknown>(...KEY_TIMES, ...ODD_TIMES, 5)), revoked_at: often(null, fc.constantFrom<unknown>(...KEY_TIMES, "")), compromised_since: often(undefined, fc.constantFrom<unknown>(iso(NOW), null, 5)),
    algorithm: often("ML-DSA-44", fc.constantFrom("X-Wing", "ML-DSA-65", "SLH-DSA-SHAKE-128f", "Ed25519")), formats: often(undefined, fc.constantFrom<unknown>([], ["NQ2"], ["NQ3", "SJ1"], ["NQ4"], "NQ2", [1], null, ["NQ7"])),
    suites: often(undefined, fc.constantFrom<unknown>([3], [], [raw("3.0")], [true], null)), codebook_version: often(undefined, fc.constantFrom<unknown>(1, raw("1.0"), 0, 255, 256, true, null)), key_id: often(ROOT.kid, fc.constant(ME.kid)),
    public_key: often(b64url(ROOT.pk), fc.constantFrom<unknown>(b64(ROOT.pk) + "=", "", 5, null)) }),
  fc.oneof({ weight: 4, arbitrary: timesNear([-300_000, 30_000, 0]).map(iso) }, { weight: 1, arbitrary: fc.constantFrom(...ODD_TIMES, ...KEY_TIMES) }),
).map(([r, issued_at]) => {
  const body = render({ record: { agent_id: "", owner: "", registered_at: iso(NOW - DAY), ...r }, issued_at });
  const sig = b64url(sign(REGISTRY, te.encode(jcs(JSON.parse(body))), REGISTRY_SIG_CONTEXT));
  return { op: "signed_record.verify", input: { text: `${body.slice(0, -1)},"signature":"${sig}"}`, registry_pk_b64: rpk, key_id: ROOT.kid, now_ms: NOW } };
});

const LOG_ORIGIN = "vernot.dev/revocations";
/** Feed pages served late, twice, out of order, from a clock that drifts, or damaged. */
const feed: fc.Arbitrary<Request> = fc.tuple(
  fc.array(fc.record({ add: fc.nat(2), wait: fc.constantFrom(0, 1, 60_000, 3_599_999, 3_600_000, 3_600_001, -1, -300_000), lag: fc.constantFrom(0, 0, 0, 1, 3_600_000, 3_600_001, -300_000, -300_001),
    serve: fc.constantFrom("new", "new", "new", "new", "again", "since0"), harm: fc.oneof({ weight: 6, arbitrary: fc.constant("") }, { weight: 1, arbitrary: fc.constantFrom("drop", "swap", "proof", "proofhex", "consistency", "entry", "since", "since1.0", "index", "note", "entries", "noconsistency") }),
    compromised: fc.constantFrom(undefined, iso(NOW - DAY), iso(NOW - 2 * DAY), "2026-12-30", "not a time", "") }), { minLength: 1, maxLength: 4 }),
).map(([steps]) => ({ op: "feed.run", input: { log_pk_b64: rpk, origin: LOG_ORIGIN, max_age_ms: 3_600_000, steps } }));

/** feed.run cases hold a plan until the log has been built (that part is async). */
async function buildFeedSteps(r: Request): Promise<Request> {
  let now = NOW, logNow = NOW, last: any = null, since = 0;
  const log = new TransparencyLog(new MemoryLogStore(), REGISTRY.sk, REGISTRY.pk, LOG_ORIGIN, () => logNow);
  const out: unknown[] = [];
  for (const s of r.input.steps) {
    now += s.wait; logNow = now - s.lag;
    for (let i = 0; i < s.add; i++) await log.append({ v: 1, type: "revocation", key_id: SUBS[(await log.size()) % 3].kid, revoked_at: iso(now), logged_at: iso(now), ...(s.compromised !== undefined ? { compromised_since: s.compromised } : {}) });
    const f: any = s.serve === "again" && last ? last : structuredClone(await buildFeed(log, s.serve === "since0" ? 0 : since));
    last = structuredClone(f); since = f.since + f.entries.length;
    const e = f.entries[0];
    if (s.harm === "drop") f.entries.pop();
    if (s.harm === "swap") f.entries.reverse();
    if (s.harm === "proof" && e) e.proof.push("00".repeat(32));
    if (s.harm === "proofhex" && e) e.proof = ["zz", "0", ...e.proof];
    if (s.harm === "consistency") f.consistency.push("00".repeat(32));
    if (s.harm === "entry" && e) e.entry = e.entry.replace("revocation", "revocatioN");
    if (s.harm === "since") f.since += 1;
    if (s.harm === "index" && e) e.index += 1;
    if (s.harm === "note") f.checkpoint = f.checkpoint.replace("vernot-time 2", "vernot-time 3");
    if (s.harm === "entries") f.entries = null;
    if (s.harm === "noconsistency") delete f.consistency;
    out.push({ now, feed: f });
  }
  return { ...r, input: { ...r.input, steps: out } };
}

// ─── Small ones ─────────────────────────────────────────────────────────────

const H = "a".repeat(64);
const header: fc.Arbitrary<Request> = fc.array(fc.constantFrom(`"${H}"`, `"${H}";log="${H}";index=1`, `"${H}";log="${H}";index=1;blind`, ", ", ",", ";blind=?0", ";blind=?1", ";blind=1", ";index=999999999999999", ";index=1000000000000000", ";index=-0", ";index=1.5", ";index=01", ";x=\"\\\"\"", ";x=\"\\a\"", ";x=tok:/*", ";X=1", " ", "\t", "\u00a0", "(", ")", ";", ";*=1", ";log=abc", "é"), { maxLength: 7 })
  .map((p) => ({ op: "receipt_header.parse", input: { value: p.join("") } }));

const acceptance: fc.Arbitrary<Request> = fc.tuple(
  fc.record({ v: often(1, fc.constantFrom<unknown>(raw("1.0"), true, 2)), wire_sha256: fc.constant(H), signer: often(ROOT.kid, str), message_id: often("m1", str), decision: fc.constantFrom<unknown>("accepted", "rejected", "Accepted", ["accepted"], null), receipt: fc.oneof(fc.constant(undefined), str) }),
  fc.boolean(), fc.oneof({ weight: 8, arbitrary: fc.constant("") }, { weight: 1, arbitrary: fc.constantFrom("[".repeat(5000), "[".repeat(30_000), "9".repeat(5000)) }),
).chain(([a, doEdit, odd]) => {
  const wire = te.encode(jcs({ format: "SJ1", x: 1 }));
  const v = JSON.parse(render({ ...a, wire_sha256: hex(sha256(wire)) })) as Record<string, unknown>;
  const t = odd || jcs(v);
  return (doEdit ? textEdit(t) : fc.constant(t)).map((text) => ({ op: "acceptance.check", input: { reply: { metadata: { "vernot.accepts": text } }, original: { format: "SJ1", x: 1 }, expect: { signer: ROOT.kid } } }));
});

/** Each area with the number of cases a default run makes. */
export const AREAS: Record<string, { arb: fc.Arbitrary<Request>; runs: number }> = {
  "JSON and JCS": { arb: canonical, runs: 3000 },
  "signed JSON messages": { arb: signedJ, runs: 1000 },
  "NQ2 messages": { arb: nq2, runs: 1000 },
  "wire framing": { arb: framing, runs: 1000 },
  "encrypted messages": { arb: bqe, runs: 600 },
  "delegation chains": { arb: delegation, runs: 1300 },
  "approvals": { arb: approval, runs: 600 },
  "replay window and clock steps": { arb: replay, runs: 3000 },
  "grant status answers": { arb: statusRead, runs: 600 },
  "cached grant status": { arb: statusRun, runs: 300 },
  "grant revocations": { arb: revocation, runs: 400 },
  "signed key records": { arb: record, runs: 600 },
  "revocation feed": { arb: feed, runs: 200 },
  "receipt header": { arb: header, runs: 3000 },
  "signed acceptance": { arb: acceptance, runs: 1000 },
};

export async function makeCases(area: string, seed: number, runs: number): Promise<Request[]> {
  goodNq ??= await encodeVernotNQ2({ id: "req_0123456789ab", type: "tool_call", content: "hi", confidence: null, metadata: {}, timestamp: iso(NOW - 5000), signature: "" } as VernotJ, ROOT.sk, ROOT.pk, ME.kid);
  const reqs = fc.sample(AREAS[area].arb, { seed, numRuns: runs });
  return area === "revocation feed" ? Promise.all(reqs.map(buildFeedSteps)) : reqs;
}

const LONG = (() => {
  const run = (c: string) => c.repeat(100_000 / c.length);
  return [`1.${run("0")}1`, run("9"), `1e${run("9")}`, `1e-${run("0")}1`, ...["a", "=", "/", " ", "-", ".", "0", "\\n", "a@", "a:", "{"].map((c) => `"${run(c)}!"`), `[${run("1,")}1]`, `[${run("{},")}1]`, "[".repeat(50_000) + "]".repeat(50_000)];
})();
/** Inputs of every area that takes JSON text, with one value of the text made very long. */
export async function longValues(seed: number): Promise<Request[]> {
  const out: Request[] = [];
  for (const area of Object.keys(AREAS)) {
    for (const [i, r] of (await makeCases(area, seed, 60)).entries()) {
      const k = ["text", "chain_text", "answer_text"].find((x) => typeof r.input[x] === "string");
      if (!k) continue;
      const text = r.input[k] as string, spots = [...text.matchAll(/:("[^"]*"|-?\d[\d.eE+-]*|null|true)/g)];
      const at = spots[i % Math.max(1, spots.length)], long = LONG[i % LONG.length];
      out.push({ op: r.op, input: { ...r.input, [k]: at ? text.slice(0, at.index + 1) + long + text.slice(at.index + at[0].length) : long } });
    }
  }
  return out;
}
