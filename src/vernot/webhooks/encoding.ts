/** Standard base64 (RFC 4648 section 4), as Standard Webhooks and RFC 9421 byte sequences use it. */
export function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Strict decode: padded standard base64 only. Returns null on anything else. */
export function unb64(s: unknown): Uint8Array | null {
  if (typeof s !== "string" || !B64_RE.test(s)) return null;
  try {
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export function toBytes(body: Uint8Array | string | null | undefined): Uint8Array {
  if (body == null) return new Uint8Array(0);
  return typeof body === "string" ? utf8(body) : body;
}
