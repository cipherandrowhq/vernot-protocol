// SPDX-License-Identifier: Apache-2.0
/**
 * A strict QR reader for tests: reads the format bits, unmasks, reads the codewords in the zigzag order,
 * checks every Reed Solomon block has zero syndromes (no error correction, so one wrong module fails)
 * and decodes the byte mode payload. Written apart from qr.ts: its own alignment table and GF tables.
 */
// Alignment pattern centres, ISO/IEC 18004 Annex E (versions 2 to 40).
const ALIGN: number[][] = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78], [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90], [6, 28, 50, 72, 94], [6, 26, 50, 74, 98], [6, 30, 54, 78, 102], [6, 28, 54, 80, 106], [6, 32, 58, 84, 110], [6, 30, 58, 86, 114], [6, 34, 62, 90, 118], [6, 26, 50, 74, 98, 122], [6, 30, 54, 78, 102, 126], [6, 26, 52, 78, 104, 130], [6, 30, 56, 82, 108, 134], [6, 34, 60, 86, 112, 138], [6, 30, 58, 86, 114, 142], [6, 34, 62, 90, 118, 146], [6, 30, 54, 78, 102, 126, 150], [6, 24, 50, 76, 102, 128, 154], [6, 28, 54, 80, 106, 132, 158], [6, 32, 58, 84, 110, 136, 162], [6, 26, 54, 82, 110, 138, 166], [6, 30, 58, 86, 114, 142, 170]];
// Level M: [ecc codewords per block, blocks in group 1, data per block g1, blocks in group 2, data per block g2], Table 9.
const M: Array<[number, number, number, number, number]> = [[0, 0, 0, 0, 0], [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0], [24, 2, 43, 0, 0], [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37], [26, 4, 43, 1, 44], [30, 1, 50, 4, 51], [22, 6, 36, 2, 37], [22, 8, 37, 1, 38], [24, 4, 40, 5, 41], [24, 5, 41, 5, 42], [28, 7, 45, 3, 46], [28, 10, 46, 1, 47], [26, 9, 43, 4, 44], [26, 3, 44, 11, 45], [26, 3, 41, 13, 42], [26, 17, 42, 0, 0], [28, 17, 46, 0, 0], [28, 4, 47, 14, 48], [28, 6, 45, 14, 46], [28, 8, 47, 13, 48], [28, 19, 46, 4, 47], [28, 22, 45, 3, 46], [28, 3, 45, 23, 46], [28, 21, 45, 7, 46], [28, 19, 47, 10, 48], [28, 2, 46, 29, 47], [28, 10, 46, 23, 47], [28, 14, 46, 21, 47], [28, 14, 46, 23, 47], [28, 12, 47, 26, 48], [28, 6, 47, 34, 48], [28, 29, 46, 14, 47], [28, 13, 46, 32, 47], [28, 40, 47, 7, 48], [28, 18, 47, 31, 48]];
const MASKS: Array<(x: number, y: number) => boolean> = [
  (x, y) => (x + y) % 2 === 0, (_x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];
const EXP = new Array<number>(512), LOG = new Array<number>(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

export interface QrRead { version: number; level: "M"; mask: number; text: string }

export function readQr(m: boolean[][]): QrRead {
  const size = m.length;
  const v = (size - 17) / 4;
  if (!Number.isInteger(v) || v < 1 || v > 40 || m.some((r) => r.length !== size)) throw new Error("bad size");
  // Format bits, first copy, then BCH check against all 32 valid words.
  let f = 0;
  const at = (x: number, y: number) => (m[y][x] ? 1 : 0);
  const fpos: Array<[number, number]> = [];
  for (let i = 0; i <= 5; i++) fpos.push([8, i]);
  fpos.push([8, 7], [8, 8], [7, 8]);
  for (let i = 9; i < 15; i++) fpos.push([14 - i, 8]);
  fpos.forEach(([x, y], i) => { f |= at(x, y) << i; });
  let fmt = -1;
  for (let d = 0; d < 32; d++) {
    let r = d; for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
    if ((((d << 10) | r) ^ 0x5412) === f) fmt = d;
  }
  if (fmt < 0) throw new Error("bad format bits");
  if (fmt >> 3 !== 0) throw new Error("not level M");
  const mask = fmt & 7;
  // Which modules are function patterns.
  const fn = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const mark = (x0: number, y0: number, w: number, h: number) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (x >= 0 && y >= 0 && x < size && y < size) fn[y][x] = true; };
  mark(0, 0, 9, 9); mark(size - 8, 0, 8, 9); mark(0, size - 8, 9, 8);
  mark(6, 0, 1, size); mark(0, 6, size, 1);
  const al = ALIGN[v];
  for (const ay of al) for (const ax of al) {
    if ((ax === 6 && ay === 6) || (ax === 6 && ay === al[al.length - 1]) || (ax === al[al.length - 1] && ay === 6)) continue;
    mark(ax - 2, ay - 2, 5, 5);
  }
  if (v >= 7) { mark(size - 11, 0, 3, 6); mark(0, size - 11, 6, 3); }
  // Codewords in the zigzag order.
  const bits: number[] = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let k = 0; k < size; k++) {
      const y = up ? size - 1 - k : k;
      for (const x of [right, right - 1]) if (!fn[y][x]) bits.push(at(x, y) ^ (MASKS[mask](x, y) ? 1 : 0));
    }
  }
  const cw: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) cw.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  const [ecc, b1, d1, b2, d2] = M[v];
  const nb = b1 + b2, lens = [...new Array(b1).fill(d1), ...new Array(b2).fill(d2)];
  const blocks = lens.map(() => [] as number[]);
  let p = 0;
  for (let i = 0; i < Math.max(d1, d2); i++) for (let j = 0; j < nb; j++) if (i < lens[j]) blocks[j].push(cw[p++]);
  const eccs = lens.map(() => [] as number[]);
  for (let i = 0; i < ecc; i++) for (let j = 0; j < nb; j++) eccs[j].push(cw[p++]);
  // Every syndrome must be zero: the codeword polynomial vanishes at alpha^0 .. alpha^(ecc-1).
  const data: number[] = [];
  blocks.forEach((d, j) => {
    const all = d.concat(eccs[j]);
    for (let s = 0; s < ecc; s++) {
      let y = 0;
      for (const c of all) y = mul(y, EXP[s]) ^ c;
      if (y !== 0) throw new Error(`block ${j}: syndrome ${s} is not zero`);
    }
    data.push(...d);
  });
  // Byte mode payload.
  let q = 0;
  const take = (n: number) => { let r = 0; for (let i = 0; i < n; i++) { r = (r << 1) | ((data[q >> 3] >> (7 - (q & 7))) & 1); q++; } return r; };
  if (take(4) !== 4) throw new Error("not byte mode");
  const len = take(v <= 9 ? 8 : 16);
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = take(8);
  if (q < data.length * 8 && take(Math.min(4, data.length * 8 - q)) !== 0) throw new Error("no terminator");
  return { version: v, level: "M", mask, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes) };
}
