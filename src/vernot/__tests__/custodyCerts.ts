// A small certificate maker for the custody proof tests.
export const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((a, x) => a + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
export const len = (n: number) => n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
export const T = (tag: number | number[], ...p: Uint8Array[]) => { const b = cat(...p); return cat(new Uint8Array([...(Array.isArray(tag) ? tag : [tag]), ...len(b.length)]), b); };
export const I = (n: number) => T(2, new Uint8Array([n]));
export const E = (n: number) => T(0x0a, new Uint8Array([n]));
export const B = (v: boolean) => T(1, new Uint8Array([v ? 255 : 0]));
export const OID = (hex: string) => T(6, Uint8Array.from(hex.match(/../g)!, (x) => parseInt(x, 16)));
export const ctx = (n: number, v: Uint8Array) => T(n < 31 ? [0xa0 | n] : n < 128 ? [0xbf, n] : [0xbf, 0x80 | (n >> 7), n & 127], v);
export const name = (s: string) => T(0x30, T(0x31, T(0x30, OID("550403"), T(0x0c, new TextEncoder().encode(s)))));
export const utc = (s: string) => T(0x17, new TextEncoder().encode(s));
export const ES256 = T(0x30, OID("2a8648ce3d040302"));

export const newKey = async () => { const k = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair; return { k, spki: new Uint8Array(await crypto.subtle.exportKey("spki", k.publicKey) as ArrayBuffer) }; };
export type Key = Awaited<ReturnType<typeof newKey>>;
export async function cert(subject: string, spki: Uint8Array, issuer: string, by: Key, o: { ca?: boolean; exts?: [string, Uint8Array][] } = {}) {
  const exts = [
    ...(o.ca ? [T(0x30, OID("551d13"), B(true), T(4, T(0x30, B(true))))] : []),
    ...(o.exts ?? []).map(([id, v]) => T(0x30, OID(id), T(4, v))),
  ];
  const tbs = T(0x30, ctx(0, I(2)), I(7), ES256, name(issuer), T(0x30, utc("260101000000Z"), utc("360101000000Z")), subject ? name(subject) : T(0x30), spki, ...(exts.length ? [ctx(3, T(0x30, ...exts))] : []));
  const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, by.k.privateKey, tbs as BufferSource));
  const n = (b: Uint8Array) => { let i = 0; while (i < 31 && !b[i]) i++; const v = b.subarray(i); return T(2, v[0] & 128 ? cat(new Uint8Array([0]), v) : v); };
  return T(0x30, tbs, ES256, T(3, new Uint8Array([0]), T(0x30, n(raw.subarray(0, 32)), n(raw.subarray(32)))));
}
