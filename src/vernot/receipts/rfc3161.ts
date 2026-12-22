/**
 * RFC 3161 time-stamp requests and verification, for anchoring log checkpoints
 * (docs/spec/audit, PRO-04). Pure DER, Web Crypto only, so it runs in Workers,
 * browsers and Node.
 *
 * A token is trusted when its signer certificate's SPKI, or the SPKI of a
 * certificate in the token that signed it, matches a pinned SHA-256 hash. The
 * signer certificate must carry the timeStamping EKU and be valid at genTime.
 */

export interface Der { tag: number; start: number; hdr: number; len: number; end: number; bytes: Uint8Array }

/** Parses one DER element at `off`. Throws on anything malformed or indefinite. */
export function der(buf: Uint8Array, off = 0): Der {
  if (off + 2 > buf.length) throw new Error("der: truncated");
  const tag = buf[off];
  if ((tag & 0x1f) === 0x1f) throw new Error("der: high tag numbers not supported");
  let len = buf[off + 1], hdr = 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || off + 2 + n > buf.length) throw new Error("der: bad length");
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[off + 2 + i];
    hdr += n;
  }
  const end = off + hdr + len;
  if (end > buf.length) throw new Error("der: truncated");
  return { tag, start: off, hdr, len, end, bytes: buf.subarray(off, end) };
}

/** Children of a constructed element. */
export function kids(buf: Uint8Array, e: Der): Der[] {
  const out: Der[] = [];
  for (let p = e.start + e.hdr; p < e.end; ) { const c = der(buf, p); out.push(c); p = c.end; }
  return out;
}

/** The content bytes of an element. */
export const body = (buf: Uint8Array, e: Der) => buf.subarray(e.start + e.hdr, e.end);

export function oid(buf: Uint8Array, e: Der): string {
  if (e.tag !== 0x06) throw new Error("der: expected OID");
  const b = body(buf, e);
  const parts = [Math.floor(b[0] / 40), b[0] % 40];
  let v = 0;
  for (let i = 1; i < b.length; i++) { v = v * 128 + (b[i] & 0x7f); if (!(b[i] & 0x80)) { parts.push(v); v = 0; } }
  return parts.join(".");
}

function encLen(n: number): number[] {
  if (n < 128) return [n];
  const out: number[] = [];
  for (let x = n; x > 0; x = Math.floor(x / 256)) out.unshift(x & 0xff);
  return [0x80 | out.length, ...out];
}
export function tlv(tag: number, ...parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array([tag, ...encLen(len)].length + len);
  const h = [tag, ...encLen(len)];
  out.set(h, 0);
  let o = h.length;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const OID_SHA256 = new Uint8Array([0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01]);

function intBytes(n: Uint8Array): Uint8Array {
  let i = 0;
  while (i < n.length - 1 && n[i] === 0) i++;
  const v = n.subarray(i);
  return v[0] & 0x80 ? new Uint8Array([0, ...v]) : v;
}

/** TimeStampReq for a SHA-256 digest, with a nonce and certReq=true. */
export function buildTimeStampReq(digest: Uint8Array, nonce: Uint8Array): Uint8Array {
  if (digest.length !== 32) throw new Error("rfc3161: digest must be SHA-256");
  const imprint = tlv(0x30, tlv(0x30, OID_SHA256, new Uint8Array([0x05, 0x00])), tlv(0x04, digest));
  return tlv(0x30, new Uint8Array([0x02, 0x01, 0x01]), imprint, tlv(0x02, intBytes(nonce)), new Uint8Array([0x01, 0x01, 0xff]));
}

const HASH: Record<string, string> = {
  "2.16.840.1.101.3.4.2.1": "SHA-256", "2.16.840.1.101.3.4.2.2": "SHA-384", "2.16.840.1.101.3.4.2.3": "SHA-512",
};
const SIG: Record<string, { kind: "rsa" | "ecdsa"; hash?: string }> = {
  "1.2.840.113549.1.1.1": { kind: "rsa" },
  "1.2.840.113549.1.1.11": { kind: "rsa", hash: "SHA-256" }, "1.2.840.113549.1.1.12": { kind: "rsa", hash: "SHA-384" },
  "1.2.840.113549.1.1.13": { kind: "rsa", hash: "SHA-512" },
  "1.2.840.10045.4.3.2": { kind: "ecdsa", hash: "SHA-256" }, "1.2.840.10045.4.3.3": { kind: "ecdsa", hash: "SHA-384" },
  "1.2.840.10045.4.3.4": { kind: "ecdsa", hash: "SHA-512" },
};
const CURVES: Record<string, { name: string; size: number }> = {
  "1.2.840.10045.3.1.7": { name: "P-256", size: 32 }, "1.3.132.0.34": { name: "P-384", size: 48 }, "1.3.132.0.35": { name: "P-521", size: 66 },
};

const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
async function digestOf(alg: string, data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest(alg, data as BufferSource));
}

export interface Cert { raw: Uint8Array; tbs: Uint8Array; issuer: Uint8Array; serial: Uint8Array; subject: Uint8Array; spki: Uint8Array; sigAlg: string; sig: Uint8Array; notBefore: number; notAfter: number; eku: string[]; /** Extension values by OID (the content of extnValue). */ exts: Map<string, Uint8Array> }

function time(buf: Uint8Array, e: Der): number {
  const s = new TextDecoder().decode(body(buf, e));
  const m = e.tag === 0x17 ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(s) : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.\d+)?Z$/.exec(s);
  if (!m) throw new Error("der: bad time");
  let y = Number(m[1]);
  if (e.tag === 0x17) y += y < 50 ? 2000 : 1900;
  return Date.UTC(y, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
}

export function parseCert(raw: Uint8Array): Cert {
  const top = der(raw);
  const [tbsE, algE, sigE] = kids(raw, top);
  let t = kids(raw, tbsE);
  if (t[0].tag === 0xa0) t = t.slice(1);
  const [serialE, , issuerE, validityE, subjectE, spkiE] = t;
  const [nb, na] = kids(raw, validityE);
  const eku: string[] = [];
  const exts = new Map<string, Uint8Array>();
  const extsE = t.find((x) => x.tag === 0xa3);
  if (extsE) {
    for (const ext of kids(raw, kids(raw, extsE)[0])) {
      const f = kids(raw, ext);
      const id = oid(raw, f[0]), val = body(raw, f[f.length - 1]);
      if (exts.has(id)) throw new Error("der: repeated extension");
      exts.set(id, val);
      if (id !== "2.5.29.37") continue;
      for (const o of kids(val, der(val))) eku.push(oid(val, o));
    }
  }
  const sigBits = body(raw, sigE);
  return {
    raw, tbs: tbsE.bytes, issuer: issuerE.bytes, serial: body(raw, serialE), subject: subjectE.bytes, spki: spkiE.bytes,
    sigAlg: oid(raw, kids(raw, algE)[0]), sig: sigBits.subarray(1), notBefore: time(raw, nb), notAfter: time(raw, na), eku, exts,
  };
}

/** ECDSA DER signature (SEQ{r,s}) to the raw r||s form Web Crypto expects. */
function ecdsaRaw(sig: Uint8Array, size: number): Uint8Array {
  const [r, s] = kids(sig, der(sig)).map((e) => body(sig, e));
  const out = new Uint8Array(size * 2);
  const put = (v: Uint8Array, at: number) => { const t = v.subarray(Math.max(0, v.length - size)); out.set(t, at + size - t.length); };
  put(r, 0); put(s, size);
  return out;
}

export async function verifySig(spki: Uint8Array, sigAlg: string, digestAlg: string | undefined, data: Uint8Array, sig: Uint8Array, extra?: ExtraSig): Promise<boolean> {
  const s = SIG[sigAlg];
  if (!s && extra) { try { return extra(spki, sigAlg, data, sig) === true; } catch { return false; } }
  const hash = s?.hash ?? digestAlg;
  if (!s || !hash) return false;
  try {
    if (s.kind === "rsa") {
      const k = await crypto.subtle.importKey("spki", spki as BufferSource, { name: "RSASSA-PKCS1-v1_5", hash }, false, ["verify"]);
      return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", k, sig as BufferSource, data as BufferSource);
    }
    const pk = der(spki);
    const curveOid = oid(spki, kids(spki, kids(spki, pk)[0])[1]);
    const curve = CURVES[curveOid];
    if (!curve) return false;
    const k = await crypto.subtle.importKey("spki", spki as BufferSource, { name: "ECDSA", namedCurve: curve.name }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "ECDSA", hash }, k, ecdsaRaw(sig, curve.size) as BufferSource, data as BufferSource);
  } catch { return false; }
}

export interface TsaToken { genTime: string; serial: string; signer_spki_sha256: string; anchor_spki_sha256: string }

/** Checks a signature by an algorithm Web Crypto lacks, by OID. null when it does not know the algorithm. */
export type ExtraSig = (spki: Uint8Array, sigAlg: string, data: Uint8Array, sig: Uint8Array) => boolean | null;

export class TimestampError extends Error {
  constructor(public code: string, msg?: string) { super(msg ?? code); }
}

/**
 * Verifies a TimeStampResp (or a bare token ContentInfo) over `digest`.
 * `pins` are hex SHA-256 hashes of SubjectPublicKeyInfo DER: the signer's, or an issuer's in the token.
 */
export async function verifyTimeStamp(resp: Uint8Array, digest: Uint8Array, pins: string[], nonce?: Uint8Array, extraSig?: ExtraSig): Promise<TsaToken> {
  try {
    return await verifyInner(resp, digest, pins.map((p) => p.toLowerCase()), nonce, extraSig);
  } catch (e) {
    if (e instanceof TimestampError) throw e;
    throw new TimestampError("malformed", (e as Error).message);
  }
}

async function verifyInner(resp: Uint8Array, digest: Uint8Array, pins: string[], nonce?: Uint8Array, extraSig?: ExtraSig): Promise<TsaToken> {
  let top = der(resp);
  if (top.end !== resp.length) throw new TimestampError("malformed", "trailing bytes");
  let parts = kids(resp, top);
  // TimeStampResp = SEQ { PKIStatusInfo SEQ, token? }; a bare ContentInfo starts with an OID.
  if (parts[0].tag === 0x30) {
    const status = kids(resp, parts[0])[0];
    const st = body(resp, status);
    if (status.tag !== 0x02 || st.length !== 1 || st[0] > 1) throw new TimestampError("not_granted");
    if (!parts[1]) throw new TimestampError("not_granted", "no token");
    top = parts[1];
    parts = kids(resp, top);
  }
  if (oid(resp, parts[0]) !== "1.2.840.113549.1.7.2") throw new TimestampError("malformed", "not SignedData");
  const sd = kids(resp, kids(resp, parts[1])[0]);
  const eci = kids(resp, sd[2]);
  if (oid(resp, eci[0]) !== "1.2.840.113549.1.9.16.1.4") throw new TimestampError("malformed", "not TSTInfo");
  const tstInfo = body(resp, kids(resp, eci[1])[0]);
  const certsE = sd.find((x) => x.tag === 0xa0);
  const certs = certsE ? kids(resp, certsE).filter((c) => c.tag === 0x30).map((c) => parseCert(c.bytes.slice())) : [];
  const signerInfos = kids(resp, sd[sd.length - 1]);
  if (signerInfos.length !== 1) throw new TimestampError("malformed", "need exactly one signer");
  const si = kids(resp, signerInfos[0]);
  const sid = si[1];
  const digestAlg = HASH[oid(resp, kids(resp, si[2])[0])];
  const attrsE = si[3];
  if (!digestAlg || attrsE.tag !== 0xa0) throw new TimestampError("malformed", "signed attributes required");
  const sigAlg = oid(resp, kids(resp, si[4])[0]);
  const signature = body(resp, si[5]);

  // TSTInfo: version, policy, messageImprint, serial, genTime, [accuracy], [ordering], [nonce] ...
  const t = kids(tstInfo, der(tstInfo));
  const imprint = kids(tstInfo, t[2]);
  if (oid(tstInfo, kids(tstInfo, imprint[0])[0]) !== "2.16.840.1.101.3.4.2.1" || !eq(body(tstInfo, imprint[1]), digest)) {
    throw new TimestampError("wrong_digest");
  }
  const serial = hex(body(tstInfo, t[3]));
  const genTime = time(tstInfo, t[4]);
  if (nonce) {
    const n = t.slice(5).find((x) => x.tag === 0x02);
    if (!n || !eq(intBytes(body(tstInfo, n)), intBytes(nonce))) throw new TimestampError("wrong_nonce");
  }

  // Signed attributes: content type TSTInfo, messageDigest over the TSTInfo DER.
  let md: Uint8Array | null = null, ct = "";
  for (const a of kids(resp, attrsE)) {
    const f = kids(resp, a);
    const id = oid(resp, f[0]);
    const v = kids(resp, f[1])[0];
    if (id === "1.2.840.113549.1.9.4") md = body(resp, v);
    if (id === "1.2.840.113549.1.9.3") ct = oid(resp, v);
  }
  if (ct !== "1.2.840.113549.1.9.16.1.4" || !md || !eq(md, await digestOf(digestAlg, tstInfo))) throw new TimestampError("bad_signature", "messageDigest");
  const signedAttrs = attrsE.bytes.slice();
  signedAttrs[0] = 0x31;

  // Signer certificate: issuerAndSerialNumber or [0] subjectKeyIdentifier (only the first is supported).
  if (sid.tag !== 0x30) throw new TimestampError("malformed", "signer id must be issuerAndSerialNumber");
  const [sidIssuer, sidSerial] = kids(resp, sid);
  const signer = certs.find((c) => eq(c.issuer, sidIssuer.bytes) && eq(c.serial, body(resp, sidSerial)));
  if (!signer) throw new TimestampError("untrusted", "signer certificate not in token");
  if (!(await verifySig(signer.spki, sigAlg, digestAlg, signedAttrs, signature, extraSig))) throw new TimestampError("bad_signature");
  if (!signer.eku.includes("1.3.6.1.5.5.7.3.8")) throw new TimestampError("untrusted", "signer lacks timeStamping EKU");
  if (genTime < signer.notBefore || genTime > signer.notAfter) throw new TimestampError("untrusted", "genTime outside signer validity");

  const signerPin = hex(await digestOf("SHA-256", signer.spki));
  if (pins.includes(signerPin)) {
    return { genTime: new Date(genTime).toISOString(), serial, signer_spki_sha256: signerPin, anchor_spki_sha256: signerPin };
  }
  // One level up: a pinned issuer in the token that signed the signer certificate.
  for (const ca of certs) {
    if (ca === signer || !eq(ca.subject, signer.issuer)) continue;
    const caPin = hex(await digestOf("SHA-256", ca.spki));
    if (!pins.includes(caPin)) continue;
    if (genTime < ca.notBefore || genTime > ca.notAfter) continue;
    if (await verifySig(ca.spki, signer.sigAlg, undefined, signer.tbs, signer.sig, extraSig)) {
      return { genTime: new Date(genTime).toISOString(), serial, signer_spki_sha256: signerPin, anchor_spki_sha256: caPin };
    }
  }
  throw new TimestampError("untrusted", "no pinned key");
}
