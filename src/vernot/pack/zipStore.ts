/** Store-only ZIP writer (no compression): enough for a small download of a few files, no dependency. */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipFile { name: string; data: Uint8Array }

/** One ZIP archive holding `files` as stored entries, all dated `at` (UTC). */
export function zipStore(files: ZipFile[], at: Date): Uint8Array {
  const te = new TextEncoder();
  const time = (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | (at.getUTCSeconds() >> 1);
  const date = ((Math.max(1980, at.getUTCFullYear()) - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate();
  const locals: Uint8Array[] = [], centrals: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = te.encode(f.name), crc = crc32(f.data), size = f.data.length;
    const lh = new Uint8Array(30 + name.length);
    const l = new DataView(lh.buffer);
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x0800, true); l.setUint16(8, 0, true);
    l.setUint16(10, time, true); l.setUint16(12, date, true); l.setUint32(14, crc, true);
    l.setUint32(18, size, true); l.setUint32(22, size, true); l.setUint16(26, name.length, true); l.setUint16(28, 0, true);
    lh.set(name, 30);
    const ch = new Uint8Array(46 + name.length);
    const c = new DataView(ch.buffer);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true);
    c.setUint32(20, size, true); c.setUint32(24, size, true); c.setUint16(28, name.length, true);
    c.setUint32(38, 0o100644 << 16, true); c.setUint32(42, offset, true);
    ch.set(name, 46);
    locals.push(lh, f.data); centrals.push(ch);
    offset += lh.length + size;
  }
  const cdSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, cdSize, true); e.setUint32(16, offset, true);
  const parts = [...locals, ...centrals, end];
  const out = new Uint8Array(parts.reduce((n, b) => n + b.length, 0));
  let p = 0;
  for (const b of parts) { out.set(b, p); p += b.length; }
  return out;
}

/** Most bytes a zip may unpack to here, so a small file cannot fill memory. */
export const UNZIP_MAX_BYTES = 512 * 1024 * 1024;
const UNZIP_MAX_FILES = 100_000;

async function inflate(data: Uint8Array, size: number): Promise<Uint8Array> {
  const out = new Uint8Array(size);
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value as Uint8Array;
    if (n + chunk.length > size) { await reader.cancel().catch(() => undefined); throw new Error("zip: an entry is larger than it says"); }
    out.set(chunk, n);
    n += chunk.length;
  }
  if (n !== size) throw new Error("zip: an entry is shorter than it says");
  return out;
}

/** Reads a zip through its central directory: stored or deflated entries, sizes and checksums checked. */
export async function unzip(z: Uint8Array, maxBytes = UNZIP_MAX_BYTES): Promise<ZipFile[]> {
  const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
  let end = -1;
  for (let p = z.length - 22; p >= 0 && p >= z.length - 22 - 65_535; p--) if (dv.getUint32(p, true) === 0x06054b50) { end = p; break; }
  if (end < 0) throw new Error("zip: not a zip file");
  const count = dv.getUint16(end + 10, true);
  let p = dv.getUint32(end + 16, true), total = 0;
  if (count === 0xffff || p === 0xffffffff || count > UNZIP_MAX_FILES) throw new Error("zip: too large to read here");
  const out: ZipFile[] = [];
  const td = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (p + 46 > z.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error("zip: damaged directory");
    const flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true), crc = dv.getUint32(p + 16, true);
    const packed = dv.getUint32(p + 20, true), size = dv.getUint32(p + 24, true), nameLen = dv.getUint16(p + 28, true), at = dv.getUint32(p + 42, true);
    const name = td.decode(z.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
    if (name.endsWith("/")) continue;
    if (flags & 1) throw new Error("zip: password-protected entries cannot be read");
    total += size;
    if (total > maxBytes) throw new Error("zip: too large to read here");
    if (at + 30 > z.length || dv.getUint32(at, true) !== 0x04034b50) throw new Error("zip: damaged entry");
    const start = at + 30 + dv.getUint16(at + 26, true) + dv.getUint16(at + 28, true);
    if (start + packed > z.length) throw new Error("zip: damaged entry");
    const raw = z.slice(start, start + packed);
    if (method !== 0 && method !== 8) throw new Error("zip: unknown compression");
    const data = method === 8 ? await inflate(raw, size) : raw;
    if (data.length !== size || crc32(data) !== crc) throw new Error(`zip: ${name} is damaged`);
    out.push({ name, data });
  }
  return out;
}
