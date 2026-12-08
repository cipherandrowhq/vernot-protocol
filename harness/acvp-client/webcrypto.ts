// Answers ACVP vector sets for the algorithms VERNOT runs through WebCrypto
// (crypto.subtle). Uses only web APIs, so it runs inside workerd, the runtime
// that ships; see workerd.ts. ML-DSA/ML-KEM stay in responders.ts.
import type { VectorSet } from "./responders";

const subtle = globalThis.crypto.subtle;

const hex = (s: string | undefined): Uint8Array => {
  const h = s ?? "";
  if (h.length % 2 || /[^0-9a-fA-F]/.test(h)) throw new Error(`bad hex field: ${h.slice(0, 16)}`);
  const out = new Uint8Array(h.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
};
const HEX = (b: ArrayBuffer | Uint8Array): string =>
  Array.from(b instanceof Uint8Array ? b : new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("").toUpperCase();
const b64u = (s: string): Uint8Array => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const toB64u = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const cat = (...p: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of p) { out.set(x, o); o += x.length; }
  return out;
};
/** Left-pads (or rejects) a big-endian integer to exactly n bytes. */
const fixed = (b: Uint8Array, n: number): Uint8Array | null => {
  let i = 0;
  while (i < b.length - n && b[i] === 0) i++;
  const t = b.subarray(i);
  if (t.length > n) return null;
  const out = new Uint8Array(n);
  out.set(t, n - t.length);
  return out;
};

const SHA: Record<string, string> = { "SHA2-256": "SHA-256", "SHA2-384": "SHA-384", "SHA2-512": "SHA-512" };
const CURVE: Record<string, { name: string; size: number }> = {
  "P-256": { name: "P-256", size: 32 }, "P-384": { name: "P-384", size: 48 }, "P-521": { name: "P-521", size: 66 },
};
const need = <T>(v: T | undefined, what: string): T => {
  if (v === undefined) throw new Error(`unsupported ${what}`);
  return v;
};
const digest = async (alg: string, m: Uint8Array) => new Uint8Array(await subtle.digest(alg, m));

/** SHA-2 Monte Carlo test, "standard" and "alternate" forms from the ACVP SHA spec. */
async function shaMct(alg: string, seed: Uint8Array, version: string) {
  const initialLen = seed.length;
  const results: Array<{ md: string }> = [];
  for (let j = 0; j < 100; j++) {
    let a = seed, b = seed, c = seed;
    for (let i = 0; i < 1000; i++) {
      let msg = cat(a, b, c);
      // Alternate form: fix the message at the seed's length (zero-pad or truncate).
      if (version === "alternate") msg = cat(msg, new Uint8Array(Math.max(0, initialLen - msg.length))).subarray(0, initialLen);
      const md = await digest(alg, msg);
      a = b; b = c; c = md;
    }
    results.push({ md: HEX(c) });
    seed = c;
  }
  return results;
}

type Ctx = Record<string, unknown>;
interface Handler {
  /** Per-group setup; returned `extras` are added to the response group. */
  group?: (g: any) => Promise<{ ctx?: Ctx; extras?: Record<string, unknown> }>;
  test: (g: any, t: any, ctx: Ctx) => Promise<Record<string, unknown>>;
}

const sha: Handler = {
  test: async (g, t) => {
    const alg = need(SHA[g.__algorithm], g.__algorithm);
    if (t.len !== undefined && Number(t.len) % 8) throw new Error("bit-oriented messages not supported");
    if (g.testType === "AFT") return { md: HEX(await digest(alg, hex(t.msg))) };
    if (g.testType === "MCT") {
      const v = g.mctVersion ?? "standard";
      if (v !== "standard" && v !== "alternate") throw new Error(`unsupported mctVersion ${v}`);
      return { resultsArray: await shaMct(alg, hex(t.msg), v) };
    }
    throw new Error(`unsupported testType ${g.testType}`);
  },
};

const hmac: Handler = {
  test: async (g, t) => {
    const alg = need(SHA[g.__algorithm.replace("HMAC-", "")], g.__algorithm);
    if (Number(t.keyLen) % 8 || Number(t.msgLen) % 8 || Number(t.macLen) % 8) throw new Error("bit lengths must be bytes");
    const k = await subtle.importKey("raw", hex(t.key), { name: "HMAC", hash: alg }, false, ["sign"]);
    const mac = new Uint8Array(await subtle.sign("HMAC", k, hex(t.msg)));
    return { mac: HEX(mac.subarray(0, Number(t.macLen) / 8)) };
  },
};

const ed25519 = () => ({ name: "Ed25519" }) as const;
const edCheck = (g: any) => {
  if (g.curve !== "ED-25519") throw new Error(`unsupported curve ${g.curve}`);
  if (g.preHash) throw new Error("EdDSA preHash not supported by VERNOT");
};
const edKeyPair = async () => {
  const kp = (await subtle.generateKey(ed25519(), true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = (await subtle.exportKey("jwk", kp.privateKey)) as JsonWebKey;
  return { kp, d: b64u(jwk.d!), q: b64u(jwk.x!) };
};

const eddsaKeyGen: Handler = {
  test: async (g) => {
    edCheck(g);
    const { d, q } = await edKeyPair();
    return { d: HEX(d), q: HEX(q) };
  },
};
const eddsaSigGen: Handler = {
  group: async (g) => {
    edCheck(g);
    const { kp, q } = await edKeyPair();
    return { ctx: { key: kp.privateKey }, extras: { q: HEX(q) } };
  },
  test: async (_g, t, ctx) => {
    if (t.context) throw new Error("Ed25519 contexts not supported");
    return { signature: HEX(await subtle.sign(ed25519(), ctx.key as CryptoKey, hex(t.message))) };
  },
};
const eddsaSigVer: Handler = {
  test: async (g, t) => {
    edCheck(g);
    try {
      const k = await subtle.importKey("raw", hex(t.q), ed25519(), false, ["verify"]);
      return { testPassed: await subtle.verify(ed25519(), k, hex(t.signature), hex(t.message)) };
    } catch {
      return { testPassed: false };
    }
  },
};

const ecCurve = (g: any) => need(CURVE[g.curve], `curve ${g.curve}`);
const ecHash = (g: any) => need(SHA[g.hashAlg], `hashAlg ${g.hashAlg}`);
// SP 800-106 randomized hashing is not something WebCrypto does.
const noConformance = (g: any) => {
  if (g.conformance) throw new Error(`unsupported conformance ${g.conformance}`);
};
const ecKeyPair = async (curve: string) => {
  const kp = (await subtle.generateKey({ name: "ECDSA", namedCurve: curve }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = (await subtle.exportKey("jwk", kp.privateKey)) as JsonWebKey;
  return { kp, d: b64u(jwk.d!), qx: b64u(jwk.x!), qy: b64u(jwk.y!) };
};

const ecdsaKeyGen: Handler = {
  test: async (g) => {
    const { d, qx, qy } = await ecKeyPair(ecCurve(g).name);
    return { d: HEX(d), qx: HEX(qx), qy: HEX(qy) };
  },
};
const ecdsaSigGen: Handler = {
  group: async (g) => {
    if (g.componentTest) throw new Error("component test not supported");
    noConformance(g);
    const { kp, qx, qy } = await ecKeyPair(ecCurve(g).name);
    return { ctx: { key: kp.privateKey }, extras: { qx: HEX(qx), qy: HEX(qy) } };
  },
  test: async (g, t, ctx) => {
    const { size } = ecCurve(g);
    const sig = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: ecHash(g) }, ctx.key as CryptoKey, hex(t.message)));
    return { r: HEX(sig.subarray(0, size)), s: HEX(sig.subarray(size)) };
  },
};
const ecdsaSigVer: Handler = {
  test: async (g, t) => {
    noConformance(g);
    const { name, size } = ecCurve(g);
    const x = fixed(hex(t.qx), size), y = fixed(hex(t.qy), size);
    const r = fixed(hex(t.r), size), s = fixed(hex(t.s), size);
    if (!x || !y || !r || !s) return { testPassed: false };
    try {
      const k = await subtle.importKey("jwk", { kty: "EC", crv: name, x: toB64u(x), y: toB64u(y), ext: true },
        { name: "ECDSA", namedCurve: name }, false, ["verify"]);
      return { testPassed: await subtle.verify({ name: "ECDSA", hash: ecHash(g) }, k, cat(r, s), hex(t.message)) };
    } catch {
      return { testPassed: false };
    }
  },
};

const aesGcm: Handler = {
  test: async (g, t) => {
    if (g.ivGen !== "external") throw new Error(`unsupported ivGen ${g.ivGen}`);
    const params = { name: "AES-GCM", iv: hex(t.iv), additionalData: hex(t.aad), tagLength: g.tagLen } as AesGcmParams;
    const key = await subtle.importKey("raw", hex(t.key), "AES-GCM", false, ["encrypt", "decrypt"]);
    if (g.direction === "encrypt") {
      const out = new Uint8Array(await subtle.encrypt(params, key, hex(t.pt)));
      const split = out.length - g.tagLen / 8;
      return { ct: HEX(out.subarray(0, split)), tag: HEX(out.subarray(split)) };
    }
    try {
      return { pt: HEX(await subtle.decrypt(params, key, cat(hex(t.ct), hex(t.tag)))) };
    } catch {
      return { testPassed: false };
    }
  },
};

const handlers: Record<string, Handler> = {
  "SHA2-256/": sha, "SHA2-384/": sha, "SHA2-512/": sha,
  "HMAC-SHA2-256/": hmac, "HMAC-SHA2-384/": hmac, "HMAC-SHA2-512/": hmac,
  "EDDSA/keyGen": eddsaKeyGen, "EDDSA/sigGen": eddsaSigGen, "EDDSA/sigVer": eddsaSigVer,
  "ECDSA/keyGen": ecdsaKeyGen, "ECDSA/sigGen": ecdsaSigGen, "ECDSA/sigVer": ecdsaSigVer,
  "ACVP-AES-GCM/": aesGcm,
};
const keyOf = (vs: Pick<VectorSet, "algorithm" | "mode">) => `${vs.algorithm}/${vs.mode ?? ""}`;

export function webCryptoSupported(vs: Pick<VectorSet, "algorithm" | "mode">): boolean {
  return keyOf(vs) in handlers;
}

/** Builds the ACVP response body for one vector set, using crypto.subtle only. */
export async function respondWebCrypto(vs: VectorSet): Promise<VectorSet> {
  const h = handlers[keyOf(vs)];
  if (!h) throw new Error(`unsupported ${keyOf(vs)}`);
  const testGroups = [];
  for (const g0 of vs.testGroups) {
    const g = { ...g0, __algorithm: vs.algorithm };
    const { ctx = {}, extras = {} } = h.group ? await h.group(g) : {};
    const tests = [];
    for (const t of g.tests) tests.push({ tcId: t.tcId, ...(await h.test(g, t, ctx)) });
    testGroups.push({ tgId: g.tgId, ...extras, tests });
  }
  const { vsId, algorithm, mode, revision, isSample } = vs;
  return { vsId, algorithm, ...(mode ? { mode } : {}), revision, isSample, testGroups } as VectorSet;
}
