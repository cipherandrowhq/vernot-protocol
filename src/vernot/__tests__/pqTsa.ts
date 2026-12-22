// A time-stamp authority with a post-quantum key, as RFC 9882 and RFC 9814 lay it out: no public one exists yet.
import { tlv } from "../receipts/rfc3161";

export type Alg = { oid: string; keygen: (s?: Uint8Array) => { publicKey: Uint8Array; secretKey: Uint8Array }; sign: (m: Uint8Array, sk: Uint8Array, o?: { extraEntropy?: false }) => Uint8Array };
const enc = (o: string) => {
  const p = o.split(".").map(Number), b = [p[0] * 40 + p[1]];
  for (const n of p.slice(2)) { const t = [n & 0x7f]; for (let x = Math.floor(n / 128); x; x = Math.floor(x / 128)) t.unshift((x & 0x7f) | 0x80); b.push(...t); }
  return tlv(0x06, Uint8Array.from(b));
};
const seq = (...x: Uint8Array[]) => tlv(0x30, ...x), int = (n: number) => tlv(0x02, Uint8Array.of(n)), text = (tag: number, s: string) => tlv(tag, new TextEncoder().encode(s));
/** With a seed, the key, certificate and tokens come out the same every time. */
export async function pqTsa(a: Alg, o: { spkiOid?: string; seed?: Uint8Array } = {}) {
  const sign = (m: Uint8Array) => a.sign(m, k.secretKey, o.seed ? { extraEntropy: false } : undefined);
  const k = a.keygen(o.seed), spkiOid = o.spkiOid ?? a.oid, alg = seq(enc(a.oid)), name = seq(tlv(0x31, seq(enc("2.5.4.3"), text(0x0c, "Test TSA"))));
  const spki = seq(seq(enc(spkiOid)), tlv(0x03, Uint8Array.of(0), k.publicKey));
  const eku = tlv(0xa3, seq(seq(enc("2.5.29.37"), tlv(0x04, seq(enc("1.3.6.1.5.5.7.3.8"))))));
  const tbs = seq(tlv(0xa0, int(2)), int(7), alg, name, seq(text(0x17, "260101000000Z"), text(0x17, "270101000000Z")), name, spki, eku);
  const cert = seq(tbs, alg, tlv(0x03, Uint8Array.of(0), sign(tbs)));
  const h = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-512", b as BufferSource));
  const sha = (n: string) => seq(enc(n));
  const token = async (digest: Uint8Array) => {
    const tst = seq(int(1), enc("1.2.3"), seq(sha("2.16.840.1.101.3.4.2.1"), tlv(0x04, digest)), int(9), text(0x18, "20261221120000Z"), tlv(0x02, Uint8Array.from({ length: 8 }, (_, i) => 0x11 * (i + 1))));
    const attrs = [seq(enc("1.2.840.113549.1.9.3"), tlv(0x31, enc("1.2.840.113549.1.9.16.1.4"))), seq(enc("1.2.840.113549.1.9.4"), tlv(0x31, tlv(0x04, await h(tst))))];
    const si = seq(int(1), seq(name, int(7)), sha("2.16.840.1.101.3.4.2.3"), tlv(0xa0, ...attrs), alg, tlv(0x04, sign(tlv(0x31, ...attrs))));
    const sd = seq(int(3), tlv(0x31, sha("2.16.840.1.101.3.4.2.3")), seq(enc("1.2.840.113549.1.9.16.1.4"), tlv(0xa0, tlv(0x04, tst))), tlv(0xa0, cert), tlv(0x31, si));
    return seq(seq(int(0)), seq(enc("1.2.840.113549.1.7.2"), tlv(0xa0, sd)));
  };
  return { cert, token };
}
