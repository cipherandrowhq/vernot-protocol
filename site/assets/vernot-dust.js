/* vernot-dust.js: the UI turns to dust, gathers into the VERNOT mark, then keeps morphing
   (Cipher & Row, the stamp, a receipt, a shield, a magnifier) while work runs, with a floating
   progress strip. Ported from the Cipher & Row packet scanner (cr-dashboard src/lib/scanDust.ts).
   Shared by the dashboard, the staff console and the sites.
   Use: const seed = VernotDust.sample(el); VernotDust.play({ seed, steps, origin, onCover, onDone });
   then VernotDust.progress(0..1, detail) as work moves and VernotDust.finish() when it is done.
   opts.beatMs (1800 to 4800, default 4800) sets how long each shape holds before the next.
   Motion, density, palette and timing follow scanDust.ts; under reduced motion no grains fly. */
(() => {
const lerp = (a, b, t) => a + (b - a) * t;
const easeIO = (t) => t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const qbez = (p0, p1, p2, t) => {
  const u = 1 - t;
  return [
    u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
    u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]
  ];
};
function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(h / 60 % 2 - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}
function parseColor(s) {
  s = (s || "").trim();
  if (s[0] === "#") {
    let h = s.slice(1);
    if (h.length === 3) h = h.replace(/./g, (c) => c + c);
    const n = parseInt(h, 16);
    return [n >> 16 & 255, n >> 8 & 255, n & 255];
  }
  const rgbM = s.match(/rgba?\(([^)]+)\)/);
  if (rgbM) {
    const p = rgbM[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat);
    return [p[0] || 0, p[1] || 0, p[2] || 0];
  }
  const hslM = s.match(/hsla?\(([^)]+)\)/);
  if (hslM) {
    const p = hslM[1].split(/[\s,/]+/).filter(Boolean);
    const h = parseFloat(p[0]);
    const sat = parseFloat(p[1]) / 100;
    const lig = parseFloat(p[2]) / 100;
    if (Number.isFinite(h) && Number.isFinite(sat) && Number.isFinite(lig)) {
      return hslToRgb((h % 360 + 360) % 360, sat, lig);
    }
  }
  return null;
}
function resolveRGB(expr) {
  if (typeof document === "undefined" || !document.body) return null;
  const probe = document.createElement("span");
  probe.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:0;height:0;pointer-events:none;color:" + expr;
  document.body.appendChild(probe);
  const rgb = getComputedStyle(probe).color;
  probe.remove();
  return parseColor(rgb);
}
function readTheme() {
  const bg = resolveRGB("var(--desk, var(--bg, #faf9f6))") || [250, 249, 246];
  const white = resolveRGB("var(--ink, #191918)") || [25, 25, 24];
  const gray = resolveRGB("var(--soft, #6f6d68)") || [111, 109, 104];
  const accent = resolveRGB("var(--accent, #12805c)") || [18, 128, 92];
  const ash = [lerp(bg[0], white[0], 0.62) | 0, lerp(bg[1], white[1], 0.62) | 0, lerp(bg[2], white[2], 0.62) | 0];
  const dark = bg[0] * 0.3 + bg[1] * 0.59 + bg[2] * 0.11 < 110;
  // Flight tints, as in scanDust: grains fade toward the ash while they fly, and grains bound for a green
  // target fade toward a muted green instead, so the green region stays visible in the cloud. A bit dimmer in dark.
  const teal = accent.map((v, i) => lerp(v, ash[i], 0.1) * (dark ? 0.82 : 1) | 0);
  // Neutral grains in flight: a light grey-teal, as in the reference cloud (15 % lighter than the ash on light beds).
  const fly = ash.map((v, i) => lerp(dark ? v : lerp(bg[i], white[i], 0.62 * 0.85), accent[i], 0.1) | 0);
  return { bg, white, gray, accent, ash, teal, fly, dark };
}
// Shapes from pictures: any dark or green pixel becomes a grain; green pixels stay accent.
const IMGS = {}, PTS = {};
function loadShape(key, src) {
  if (typeof window === "undefined" || IMGS[key]) return;
  const img = new Image();
  img.onload = () => { IMGS[key] = img; PTS[key] = null; };
  img.src = src;
}
// The VERNOT lockup: the Block V mark (as in assets/vernot-favicon.svg) beside the wordmark.
// Drawn on a 640 x 140 grid; scale > 1 makes a sharper copy for high density screens.
function wordmark(ink = "#111", green = "#12805c", scale = 1) {
  const c = document.createElement("canvas"); c.width = Math.round(640 * scale); c.height = Math.round(140 * scale);
  const o = c.getContext("2d"), k = 1.5, ox = 10, oy = 10;
  o.scale(c.width / 640, c.height / 140);
  const cells = [[0, 0, 0], [66, 0, 0], [0, 16.5, 0], [66, 16.5, 0], [16.5, 33, 1], [49.5, 33, 1], [16.5, 49.5, 1], [49.5, 49.5, 1], [33, 66, 1]];
  for (const [x, y, g] of cells) { o.fillStyle = g ? green : ink; o.beginPath(); o.roundRect(ox + x * k, oy + y * k, 14 * k, 14 * k, 3.5 * k); o.fill(); }
  o.fillStyle = ink; o.font = "700 100px Hanken Grotesk, Inter, system-ui, sans-serif"; o.textBaseline = "middle"; o.fillText("VERNOT", 148, 74);
  return c;
}
function picPoints(key) {
  const img = key === "vernot" ? (IMGS.vernot ||= wordmark()) : IMGS[key];
  if (!img) return null;
  if (PTS[key]) return PTS[key];
  const ow = 440, oh = Math.round(ow * img.height / img.width);
  const off = document.createElement("canvas"); off.width = ow; off.height = oh;
  const o = off.getContext("2d"); o.drawImage(img, 0, 0, ow, oh);
  const d = o.getImageData(0, 0, ow, oh).data, ins = new Uint8Array(ow * oh), grn = new Uint8Array(ow * oh);
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9, count = 0;
  for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) {
    const j = y * ow + x, i = j * 4, r = d[i], g = d[i + 1], b = d[i + 2];
    const green = g > r + 30 && g > b + 10;
    if (d[i + 3] > 120 && (green || r + g + b < 330)) {
      ins[j] = 1; grn[j] = green ? 1 : 0; count++;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  const at = (x, y) => x >= 0 && y >= 0 && x < ow && y < oh && ins[y * ow + x] === 1;
  const edge = (x, y) => at(x, y) && (!at(x - 2, y) || !at(x + 2, y) || !at(x, y - 2) || !at(x, y + 2));
  const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY), all = [], rim = [];
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) if (at(x, y)) { const q = { x, y, g: grn[y * ow + x] === 1 }; all.push(q); if (edge(x, y)) rim.push(q); }
  // Grains land on random ink pixels, as in scanDust. A solid picture (the round stamp) keeps mostly its outlines.
  const solid = key !== "vernot" && count > 0.4 * bw * bh && rim.length;
  const raw = solid ? Array.from({ length: 4000 }, (_, i) => { const L = i % 5 ? rim : all; return L[Math.random() * L.length | 0]; }) : all;
  for (let i = raw.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [raw[i], raw[j]] = [raw[j], raw[i]]; }
  return PTS[key] = { raw, bw, bh, mx: minX + bw / 2, my: minY + bh / 2 };
}
// The VERNOT lockup as dust, sampled from a mask drawn at the final size. The Block V's squares are filled with
// airy dust (grains on random interior pixels, 48 % of all grains, all flying green); the wordmark letters are
// hollow outlines, grains in a 1.25 px band just inside each edge, like the scanner's engraved lettering.
const MARK_SHARE = 0.48, MARK_DENSITY = 0.2, BAND_DENSITY = 0.38; // grains per square px: about 55 % and 78 % cover
function lockupTargets(n, cx, cy, targetW, maxH, P) {
  const L = picPoints("vernot");
  const k = Math.min(targetW / L.bw, maxH / L.bh), g = k * 440 / 640, SS = 2;
  const c = wordmark("#000", "#0a0", g * SS), w = c.width, h = c.height;
  const d = c.getContext("2d").getImageData(0, 0, w, h).data, ins = new Uint8Array(w * h);
  for (let j = 0; j < w * h; j++) ins[j] = d[j * 4 + 3] > 140 ? 1 : 0;
  const R = 1.25 * SS, ri = Math.ceil(R), offs = [];
  for (let y = -ri; y <= ri; y++) for (let x = -ri; x <= ri; x++) if ((x || y) && x * x + y * y <= R * R) offs.push([x, y]);
  const band = [], mark = [], markEnd = 140 * g * SS; // the V ends at x 130 on the 640 grid, the letters start at 148
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!ins[y * w + x]) continue;
    const i = (y * w + x) * 4, q = { x: cx + x / SS - L.mx * k, y: cy + y / SS - L.my * k, g: d[i + 1] > d[i] + 40 };
    // Mark grains sit at least 1 px inside a square, so the gaps between the squares stay open.
    if (x < markEnd) { if (ins[y * w + x - SS] && ins[y * w + x + SS] && ins[(y - SS) * w + x] && ins[(y + SS) * w + x]) mark.push(q); continue; }
    for (const [ox, oy] of offs) { const X = x + ox, Y = y + oy; if (X < 0 || Y < 0 || X >= w || Y >= h || !ins[Y * w + X]) { band.push(q); break; } }
  }
  if (!band.length || !mark.length) return picTargets("vernot", n, cx, cy, targetW, maxH, P);
  // Both halves are dust of one grain: a fixed number of distinct landing spots per square px, picked at random
  // (so gaps show, as in the scanner's lettering), each with a little jitter. The squares are a bit airier than the
  // letters' thin band. Extra grains land on spots already taken, so the cloud keeps its full count and its green share.
  const spots = (A, per, jit) => {
    const k = clamp(Math.round(A.length / (SS * SS) * per), 1, A.length), o = [];
    for (let i = 0; i < k; i++) { const p = A[Math.random() * A.length | 0]; o.push({ x: p.x + (Math.random() - 0.5) * jit, y: p.y + (Math.random() - 0.5) * jit, g: p.g }); }
    return o;
  };
  // A phone's mark is half the size with the same grain, so it takes 1.5 x the spots to stay legible.
  const dk = innerWidth < 640 ? 1.5 : 1, mk = spots(mark, MARK_DENSITY * dk, 1.2), bd = spots(band, BAND_DENSITY * dk, 0.6);
  const nMark = Math.round(n * MARK_SHARE), out = [];
  for (let i = 0; i < n; i++) {
    const m = i < nMark, L = m ? mk : bd, j = m ? i : i - nMark, p = j < L.length ? L[j] : L[Math.random() * L.length | 0];
    out.push({ x: p.x, y: p.y, c: p.g ? P.accent : P.white, t: m ? 1 : 0 });
  }
  for (let i = out.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}
function picTargets(key, n, cx, cy, targetW, maxH, P) {
  const L = picPoints(key);
  if (!L || !L.raw.length) return star4(cx, cy, targetW * 0.22, n, P.accent);
  const scale = Math.min(targetW / L.bw, maxH / L.bh), out = [];
  // The Cipher & Row mark flies and lands green, as in the scanner's lockup.
  const allGreen = key === "cr";
  for (let i = 0; i < n; i++) { const p = L.raw[i % L.raw.length], gr = allGreen || p.g; out.push({ x: cx + (p.x - L.mx) * scale, y: cy + (p.y - L.my) * scale, c: gr ? P.accent : P.white, t: gr ? 1 : 0 }); }
  return out;
}
function star4(cx, cy, r, n, col) {
  const o = [];
  for (let i = 0; i < n; i++) {
    const arm = Math.floor(Math.random() * 4);
    const ang = arm * Math.PI / 2;
    const rr = Math.pow(Math.random(), 0.6) * r;
    const a = ang + (Math.random() - 0.5) * (1 - rr / r) * 0.5;
    o.push({ x: cx + Math.cos(a) * rr, y: cy + Math.sin(a) * rr, c: col });
  }
  return o;
}
function rectPt(x0, y0, w, h, t) {
  const per = 2 * (w + h);
  let d = t % 1 * per;
  if (d < w) return [x0 + d, y0];
  d -= w;
  if (d < h) return [x0 + w, y0 + d];
  d -= h;
  if (d < w) return [x0 + w - d, y0 + h];
  d -= w;
  return [x0, y0 + h - d];
}
function docTargets(n, cx, cy, w, h, P) {
  const x0 = cx - w / 2, y0 = cy - h / 2;
  const out = [];
  const nPer = Math.floor(n * 0.46), nLine = n - nPer, lines = 5, lm = w * 0.16;
  for (let i = 0; i < nPer; i++) {
    const [x, y] = rectPt(x0, y0, w, h, i / nPer);
    out.push({ x, y, c: P.white });
  }
  for (let i = 0; i < nLine; i++) {
    const li = i % lines, ly = y0 + h * (0.27 + li * 0.12);
    const lw = (li === 0 ? w * 0.46 : w * 0.66) * (0.7 + 0.3 * (i * 53 % 17 / 17));
    out.push({ x: x0 + lm + Math.random() * lw, y: ly, c: li === 0 ? P.accent : P.white });
  }
  return out;
}
function glassTargets(n, cx, cy, r, P) {
  const out = [], gr = r * 0.64, gx = cx - r * 0.16, gy = cy - r * 0.18;
  const nRing = Math.floor(n * 0.74), nH = n - nRing;
  for (let i = 0; i < nRing; i++) {
    const a = i / nRing * Math.PI * 2;
    out.push({ x: gx + Math.cos(a) * gr, y: gy + Math.sin(a) * gr, c: i % 8 === 0 ? P.accent : P.white });
  }
  const h0 = [gx + Math.cos(Math.PI / 4) * gr, gy + Math.sin(Math.PI / 4) * gr];
  const h1 = [cx + r * 0.74, cy + r * 0.74];
  for (let i = 0; i < nH; i++) {
    const t = i / nH;
    out.push({ x: lerp(h0[0], h1[0], t), y: lerp(h0[1], h1[1], t), c: P.accent });
  }
  return out;
}
function beamTargets(n, cx, cy, w, h, P) {
  const x0 = cx - w / 2, y0 = cy - h / 2;
  const out = [];
  const nPer = Math.floor(n * 0.55), nBeam = Math.floor(n * 0.22), nLine = n - nPer - nBeam;
  for (let i = 0; i < nPer; i++) {
    const [x, y] = rectPt(x0, y0, w, h, i / nPer);
    out.push({ x, y, c: P.white });
  }
  for (let i = 0; i < nBeam; i++) out.push({ x: x0 + i / nBeam * w, y: cy + (Math.random() - 0.5) * 10, c: P.accent });
  for (let i = 0; i < nLine; i++) {
    const li = i % 4, ly = y0 + h * (0.3 + li * 0.14);
    out.push({ x: x0 + w * 0.14 + Math.random() * w * 0.62, y: ly, c: li === 0 ? P.accent : P.white });
  }
  return out;
}
function shieldTargets(n, cx, cy, r, P) {
  const out = [], top = [-r * 0.82, -r * 0.82], topR = [r * 0.82, -r * 0.82], bot = [0, r];
  const nChk = Math.floor(n * 0.16), body = n - nChk;
  const nTop = Math.floor(body * 0.24), nR = Math.floor((body - nTop) / 2), nL = body - nTop - nR;
  for (let i = 0; i < nTop; i++) {
    const x = lerp(top[0], topR[0], i / nTop);
    out.push({ x: cx + x, y: cy + top[1], c: P.white });
  }
  for (let i = 0; i < nR; i++) {
    const [x, y] = qbez(topR, [r * 0.92, r * 0.2], bot, i / nR);
    out.push({ x: cx + x, y: cy + y, c: P.white });
  }
  for (let i = 0; i < nL; i++) {
    const [x, y] = qbez(top, [-r * 0.92, r * 0.2], bot, i / nL);
    out.push({ x: cx + x, y: cy + y, c: P.white });
  }
  const a = [-r * 0.34, 0], b = [-r * 0.06, r * 0.3], c = [r * 0.42, -r * 0.28];
  for (let i = 0; i < nChk; i++) {
    const t = i / nChk;
    const p = t < 0.42 ? [lerp(a[0], b[0], t / 0.42), lerp(a[1], b[1], t / 0.42)] : [lerp(b[0], c[0], (t - 0.42) / 0.58), lerp(b[1], c[1], (t - 0.42) / 0.58)];
    out.push({ x: cx + p[0], y: cy + p[1], c: P.accent });
  }
  return out;
}
// Line shapes (receipt, shield, magnifier, beam) as dust like the pictures: their strokes are drawn as a thick
// mask, then grains land on random mask pixels with a little per grain jitter, so the line is grainy with gaps.
function grainy(pts, P, thick) {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const p of pts) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
  const pad = Math.ceil(thick) + 2, w = Math.ceil(x1 - x0) + pad * 2, h = Math.ceil(y1 - y0) + pad * 2;
  // One mask per colour; where both cover a pixel, a grain takes green as often as the shape's own points do.
  const mask = (green) => {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const o = c.getContext("2d"); o.fillStyle = "#000"; o.beginPath();
    for (const p of pts) if ((p.c === P.accent) === green) { o.moveTo(p.x - x0 + pad + thick / 2, p.y - y0 + pad); o.arc(p.x - x0 + pad, p.y - y0 + pad, thick / 2, 0, 6.2832); }
    o.fill(); return o.getImageData(0, 0, w, h).data;
  };
  const dk = mask(false), dg = mask(true), share = pts.filter((p) => p.c === P.accent).length / pts.length, px = [];
  for (let j = 0; j < w * h; j++) if (dk[j * 4 + 3] > 140 || dg[j * 4 + 3] > 140) px.push(j);
  if (!px.length) return pts;
  return pts.map(() => {
    const j = px[Math.random() * px.length | 0], k = dk[j * 4 + 3] > 140, g = dg[j * 4 + 3] > 140, gr = g && (!k || Math.random() < share);
    return { x: x0 - pad + j % w + (Math.random() - 0.5) * 1.6, y: y0 - pad + (j / w | 0) + (Math.random() - 0.5) * 1.6, c: gr ? P.accent : P.white, t: gr ? 1 : 0 };
  });
}
function sampleScanDust(root) {
  if (!root) return [];
  const P = readTheme();
  let els = root.querySelectorAll("[data-dust]");
  // Nothing tagged: dust the visible headings, text and buttons so the cover is never blank.
  if (!els.length) { els = [...root.querySelectorAll("h1,h2,h3,p,li,label,.btn,button,input,td")].filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }); els.forEach((e) => { e.dataset.dust = /^H[1-3]$/.test(e.tagName) || e.classList.contains("btn") ? "white" : "gray"; }); queueMicrotask(() => els.forEach((e) => delete e.dataset.dust)); }
  const pts = [];
  els.forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const area = r.width * r.height, dense = el.dataset.dense ? 1.6 : 1;
    const n = clamp(Math.round(area / 240 * dense), 4, 520);
    const key = el.dataset.dust;
    const c = P[key] || P.gray;
    for (let i = 0; i < n; i++) pts.push({ x: r.left + Math.random() * r.width, y: r.top + Math.random() * r.height, c });
  });
  if (pts.length > 4e3) {
    for (let i = pts.length - 1; i > 0; i--) {
      const j = Math.random() * (i + 1) | 0;
      [pts[i], pts[j]] = [pts[j], pts[i]];
    }
    pts.length = 4e3;
  }
  return pts;
}
function injectStyles() {
  if (document.getElementById("scandust-styles")) return;
  const s = document.createElement("style");
  s.id = "scandust-styles";
  s.textContent = `
    /* pointer-events:auto \u2014 the backdrop CAPTURES all pointer input for the
       whole dust phase. It was :none, so clicks fell THROUGH the (even fully
       opaque) cover onto the live page beneath \u2014 early in the morph that is
       the workspace dropzone mid-screen, i.e. an invisible file-picker target.
       During the dust the only interactive surface is the strip's CTAs. */
    #scandust-back{position:fixed;inset:0;z-index:9000;background:var(--desk,#faf9f6);opacity:0;pointer-events:auto;cursor:default}
    #scandust-cv{position:fixed;inset:0;z-index:9001;pointer-events:none}
    #scandust-mark{position:fixed;z-index:9001;pointer-events:none;opacity:0}
    #scandust-strip{position:fixed;left:0;right:0;bottom:15%;display:flex;justify-content:center;z-index:9002;opacity:0;transform:translateY(10px);transition:opacity .55s ease, transform .55s cubic-bezier(.22,1,.36,1);pointer-events:none;padding:0 16px}
    .sd-strip{display:flex;align-items:center;gap:11px;min-width:min(528px,100%);max-width:100%;box-sizing:border-box;background:color-mix(in srgb,var(--bg,#fff) 95%,transparent);border:1px solid var(--rule,#e8e6e1);border-radius:999px;padding:7px 8px 7px 16px;box-shadow:0 18px 50px rgba(0,0,0,.12);font-family:inherit}
    .sd-stat{width:15px;height:15px;flex:none;display:grid;place-items:center;color:var(--accent,#12805c)}
    .sd-txt{flex:1;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
    .sd-txt b{color:var(--ink,#191918);font-weight:600}
    .sd-txt span{color:var(--soft,#6f6d68)}
    .sd-pct{font-family:var(--font-mono,monospace);font-size:11px;font-weight:600;color:var(--accent,#12805c);min-width:2.4em;text-align:right;flex:none}
    .sd-dots{display:flex;gap:3px;align-items:center;flex:none;opacity:0;transition:opacity .3s}
    .sd-dots.on{opacity:1}
    .sd-dots i{width:4px;height:4px;border-radius:50%;background:color-mix(in srgb,var(--accent,#12805c) 35%,transparent);animation:sd-dot 1s ease-in-out infinite}
    .sd-dots i:nth-child(2){animation-delay:.15s}
    .sd-dots i:nth-child(3){animation-delay:.3s}
    @keyframes sd-dot{0%,80%,100%{opacity:.25;transform:scale(.85)}40%{opacity:1;transform:scale(1)}}
    .sd-pips{display:flex;gap:5px;flex:none}
    .sd-pips i{width:5px;height:5px;border-radius:50%;background:color-mix(in srgb,var(--ink,#191918) 22%,transparent);transition:background .25s,box-shadow .25s}
    .sd-pips i.on{background:var(--accent,#12805c)}
    .sd-pips i.cur{background:var(--accent,#12805c);box-shadow:0 0 7px var(--accent,#12805c)}
    .sd-div{width:1px;height:20px;background:var(--rule,#e8e6e1);flex:none}
    .sd-add{flex:none;display:inline-flex;align-items:center;gap:5px;padding:6px 11px;border-radius:999px;border:1px solid color-mix(in srgb,var(--accent,#12805c) 32%,transparent);background:color-mix(in srgb,var(--accent,#12805c) 10%,transparent);color:var(--accent,#12805c);font-family:inherit;font-size:11.5px;font-weight:600;cursor:pointer;pointer-events:auto}
    .sd-add:hover{background:color-mix(in srgb,var(--accent,#12805c) 18%,transparent)}
    .sd-qcount{font-family:var(--font-mono,monospace);font-size:9px;background:var(--accent,#12805c);color:var(--bg,#fff);border-radius:999px;padding:0 5px;height:14px;display:inline-flex;align-items:center;margin-left:1px}
    .sd-cancel,.sd-back{flex:none;display:inline-flex;align-items:center;gap:5px;padding:6px 12px;border-radius:999px;border:1px solid var(--rule,#e8e6e1);background:transparent;color:var(--soft,#6f6d68);font-family:inherit;font-size:11.5px;font-weight:600;line-height:1;cursor:pointer;pointer-events:auto}
    .sd-cancel:hover,.sd-back:hover{border-color:color-mix(in srgb,var(--ink,#191918) 30%,transparent);color:var(--ink,#191918)}
    .sd-sp{width:13px;height:13px;border:2px solid color-mix(in srgb,var(--accent,#12805c) 25%,transparent);border-top-color:var(--accent,#12805c);border-radius:50%;animation:sd-spin .7s linear infinite}
    @keyframes sd-spin{to{transform:rotate(360deg)}}
    /* Ready keeps the strip's width and swaps its contents. */
    #scandust-strip.ready .sd-cancel,#scandust-strip.ready .sd-div,#scandust-strip.ready .sd-back,#scandust-strip.ready .sd-add{display:none}
    /* Phones: two rows at a readable size: the step on top, then one centred group: the percent, the step pips and
       Cancel (a 32 px target). Ready keeps the same rows, with the percent and the filled pips centred. */
    @media (max-width:640px){
      #scandust-strip{bottom:max(12%,calc(env(safe-area-inset-bottom,0px) + 16px));padding:0 12px}
      .sd-strip{width:100%;flex-wrap:wrap;justify-content:center;gap:6px 14px;border-radius:18px;padding:10px 12px 8px}
      .sd-txt{flex:1 1 calc(100% - 30px);font-size:13px}
      .sd-pct{font-size:12px;min-width:0;text-align:center;line-height:32px}
      .sd-pips{display:flex;gap:6px}
      .sd-pips i{width:6px;height:6px}
      .sd-cancel{min-height:32px;padding:0 14px;font-size:12px}
      .sd-div,.sd-dots{display:none}
    }
    /* Reduced motion: the strip stands still; the spinner becomes a plain ring. */
    @media (prefers-reduced-motion:reduce){
      #scandust-strip{transition:opacity .3s ease;transform:none!important}
      .sd-sp{animation:none;border-color:color-mix(in srgb,var(--accent,#12805c) 55%,transparent)}
      .sd-dots i{animation:none;opacity:.6}
    }
  `;
  document.head.appendChild(s);
}
const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" style="width:13px;height:13px"><path d="M20 6L9 17l-5-5"/></svg>';
const SPIN = '<span class="sd-sp"></span>';
const PLUS = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
const XICON = '<span aria-hidden="true" style="font-size:13px;line-height:1">\u2715</span>';
const BACKICON = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>';
const DEFAULT_BOOT_STEPS = [
  { label: "Initializing scanner", detail: "spinning up the secure sandbox" },
  { label: "Loading OCR + extraction models", detail: "high-resolution read" },
  { label: "Connecting to CR verify", detail: "mutual-TLS handshake" },
  { label: "Pulling registry records", detail: "FMCSA \xB7 CVOR \xB7 MTO" },
  { label: "Screening fraud + sanctions feeds", detail: "OFAC \xB7 identity graph" },
  { label: "Grounding the hallucination guard", detail: "binding every field to its source" }
];
let running = false;
let cancelCurrent = null;
let requestFinishCurrent = null;
let externalProg = null;
let externalDetail = null;
function updateScanDustProgress(prog, detail) {
  if (!running) return;
  externalProg = clamp(prog, 0, 0.99);
  externalDetail = detail ?? null;
}
function purgeScanDustDom() {
  for (const id of ["scandust-back", "scandust-cv", "scandust-mark", "scandust-strip"]) {
    document.getElementById(id)?.remove();
  }
}
function playScanDust(opts) {
  opts = opts || {};
  const steps = opts.steps && opts.steps.length ? opts.steps : DEFAULT_BOOT_STEPS;
  const onReady = opts.onReady || (() => {
  });
  const onDone = opts.onDone || (() => {
  });
  const onCancel = opts.onCancel || (() => {
  });
  const onAddFiles = opts.onAddFiles || (() => {
  });
  const onBackToUpload = opts.onBackToUpload;
  const onCover = opts.onCover || (() => {
  });
  if (running) cancelScanDust();
  purgeScanDustDom();
  running = true;
  injectStyles();
  const vw = window.innerWidth, vh = window.innerHeight, dpr = Math.min(1.5, window.devicePixelRatio || 1);
  // Reduced motion: no flying grains; the cover, the crisp mark and the strip simply fade.
  const still = !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const P = readTheme();
  const back = document.createElement("div");
  back.id = "scandust-back";
  back.style.background = "rgb(" + P.bg.join(",") + ")";
  const cv = document.createElement("canvas");
  cv.id = "scandust-cv";
  cv.width = vw * dpr;
  cv.height = vh * dpr;
  cv.style.width = vw + "px";
  cv.style.height = vh + "px";
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const strip = document.createElement("div");
  strip.id = "scandust-strip";
  strip.setAttribute("role", "status");
  strip.setAttribute("aria-live", "polite");
  strip.innerHTML = `<div class="sd-strip"><span class="sd-stat">${SPIN}</span><span class="sd-txt"></span><span class="sd-pct">0%</span><span class="sd-dots"><i></i><i></i><i></i></span><span class="sd-pips">${steps.map(() => "<i></i>").join("")}</span><span class="sd-div"></span><input type="file" multiple class="sd-file" style="display:none"/>${opts.onAddFiles || opts.onAddFilesClick ? `<button class="sd-add">${PLUS} Add files</button>` : ""}${onBackToUpload ? `<button class="sd-back">${BACKICON} Back to upload</button>` : ""}<button class="sd-cancel">${XICON} Cancel</button></div>`;
  document.body.appendChild(back);
  document.body.appendChild(cv);
  document.body.appendChild(strip);
  const txtEl = strip.querySelector(".sd-txt");
  const statEl = strip.querySelector(".sd-stat");
  const pctEl = strip.querySelector(".sd-pct");
  const dotsEl = strip.querySelector(".sd-dots");
  externalProg = null;
  externalDetail = null;
  const pipEls = [...strip.querySelectorAll(".sd-pips i")];
  const addBtn = strip.querySelector(".sd-add");
  const fileInput = strip.querySelector(".sd-file");
  let added = 0;
  const refreshAdd = () => {
    if (addBtn) addBtn.innerHTML = `${PLUS} Add files` + (added ? ` <span class="sd-qcount">${added}</span>` : "");
  };
  if (addBtn) addBtn.onclick = opts.onAddFilesClick ? () => opts.onAddFilesClick() : () => fileInput.click();
  const backBtn = strip.querySelector(".sd-back");
  if (backBtn && onBackToUpload) backBtn.onclick = () => onBackToUpload();
  fileInput.onchange = () => {
    const files = [...fileInput.files || []];
    if (!files.length) return;
    added += files.length;
    refreshAdd();
    onAddFiles(files);
    fileInput.value = "";
  };
  const setStepText = (bold, muted) => {
    txtEl.replaceChildren();
    const b = document.createElement("b");
    b.textContent = bold;
    const sp = document.createElement("span");
    sp.textContent = " " + muted;
    txtEl.append(b, sp);
  };
  let lastCur = -1, lastReady = null, lastPct = -1, lastProg = 0;
  let holdStartMs = 0;
  function showStep(prog, ready) {
    if (!ready) {
      prog = Math.max(prog, lastProg);
      lastProg = prog;
    }
    const cur = ready ? steps.length : clamp(Math.floor(prog * steps.length), 0, steps.length - 1);
    const prepared = ready ? 1 : Math.min(1, prog);
    let pct = ready ? 100 : Math.max(1, Math.min(90, Math.round(prepared * 100)));
    if (!ready && pct >= 90) {
      if (!holdStartMs) holdStartMs = performance.now();
      const heldSec = (performance.now() - holdStartMs) / 1e3;
      pct = Math.min(96, 90 + Math.round(6 * (1 - Math.exp(-heldSec / 35))));
    }
    if (cur === lastCur && ready === lastReady && pct === lastPct) return;
    lastCur = cur;
    lastReady = ready;
    lastPct = pct;
    if (pctEl) pctEl.textContent = pct + "%";
    if (dotsEl) dotsEl.classList.toggle("on", !ready && prepared >= 0.68);
    if (ready) {
      const inner = strip.firstElementChild;
      if (!strip.classList.contains("ready")) inner.style.width = inner.getBoundingClientRect().width + "px";
      strip.classList.add("ready");
      statEl.innerHTML = CHECK;
      setStepText(opts.doneLabel || "Ready", opts.doneDetail ? "\xB7 " + opts.doneDetail : "");
      pipEls.forEach((p) => p.className = "on");
    } else {
      statEl.innerHTML = SPIN;
      const s = steps[cur];
      const detail = externalDetail || s.detail || "";
      setStepText(s.label, detail ? "\xB7 " + detail : "");
      pipEls.forEach((p, i) => p.className = i < cur ? "on" : i === cur ? "cur" : "");
    }
  }
  let A = opts.seed && opts.seed.length ? opts.seed : sampleScanDust(document.body);
  // A phone's smaller mark clumps past ~2600 grains, so keep a random 2600 of a bigger seed there.
  if (innerWidth < 640 && A.length > 2600) A = A.map((g) => [Math.random(), g]).sort((x, y) => x[0] - y[0]).slice(0, 2600).map((x) => x[1]);
  // Sizes as in scanDust; the VERNOT lockup is long and thin, so phones give it half the width to stay legible.
  const cx = vw / 2, cy = vh * (vw < 640 ? 0.39 : 0.42), logoW = Math.max(Math.min(340, vw * 0.32, vh * 0.62), vw < 640 ? vw * 0.5 / 1.15 : 0), R = logoW * 0.46;
  const ox = opts.origin?.x ?? cx, oy = opts.origin?.y ?? cy;
  const originMaxDist = Math.hypot(Math.max(ox, vw - ox), Math.max(oy, vh - oy));
  const SHOCK_W = 90;
  if (!A.length) A.push({ x: cx, y: cy, c: P.gray });
  const N = Math.max(opts.grains || 2600, A.length);
  while (A.length < N) A.push({ ...A[Math.floor(Math.random() * A.length)] });
  const LG = lockupTargets(N, cx, cy, logoW * 1.15, R * 0.9, P);
  const STROKE = Math.max(6, logoW * 0.028); // the line shapes' stroke width, about the stamp icon's
  // Reduced motion only: no grains fly. The formed mark (the same grains and colours as the hold frame) is
  // drawn once on its own canvas, at full contrast, and simply cross-fades with the page.
  const crisp = still ? (() => {
    const el = document.createElement("canvas");
    el.id = "scandust-mark"; el.width = vw * dpr; el.height = vh * dpr;
    el.style.cssText = `left:0;top:0;width:${vw}px;height:${vh}px`;
    const o = el.getContext("2d"); o.setTransform(dpr, 0, 0, dpr, 0, 0); o.globalAlpha = 0.92;
    for (let i = 0; i < N; i++) {
      const b = LG[i], sz = 0.5 + Math.pow(Math.random(), 1.9) * 0.95, hh = Math.max(1, Math.round(sz));
      o.fillStyle = "rgb(" + b.c.join(",") + ")"; o.fillRect(Math.round(b.x) - hh, Math.round(b.y) - hh, hh * 2, hh * 2);
    }
    return { el };
  })() : null;
  if (crisp) document.body.insertBefore(crisp.el, strip);
  // Build only the shapes the sequence uses, once each: the picture shapes cost a getImageData.
  const MAKE = {
    logo: () => LG,
    cr: () => picTargets("cr", N, cx, cy, logoW * 1.1, R * 1.3, P),
    stamp: () => picTargets("stamp", N, cx, cy, R * 1.9, R * 1.9, P),
    doc: () => grainy(docTargets(N, cx, cy, logoW * 0.62, R * 1.5, P), P, STROKE),
    beam: () => grainy(beamTargets(N, cx, cy, logoW * 0.62, R * 1.5, P), P, STROKE),
    glass: () => grainy(glassTargets(N, cx, cy, R * 0.92, P), P, STROKE),
    shield: () => grainy(shieldTargets(N, cx, cy, R * 0.82, P), P, STROKE)
  };
  const SHAPES = {};
  const SEQ = opts.sequence && opts.sequence.length ? opts.sequence : ["logo", "cr", "stamp", "doc", "shield", "glass", "logo", "stamp"];
  for (const k of SEQ) SHAPES[k] ??= (MAKE[k] || MAKE.logo)();
  const BEAT = clamp(opts.beatMs ?? 4800, 1800, 4800); // one shape to the next; short beats suit quick actions like a sign up
  const seeds = Array.from({ length: N }, () => Math.random());
  const grainSz = Array.from({ length: N }, () => 0.5 + Math.pow(Math.random(), 1.9) * 0.95);
  const phs = new Float32Array(N).map(() => Math.random() * 6.2831853);
  const r0 = new Float32Array(N), th0 = new Float32Array(N), r1 = new Float32Array(N), th1 = new Float32Array(N), turn = new Float32Array(N), bAmp = new Float32Array(N);
  const sDist = new Float32Array(N), sUx = new Float32Array(N), sUy = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const a = A[i], b = LG[i], s = seeds[i];
    r0[i] = Math.hypot(a.x - cx, a.y - cy);
    th0[i] = Math.atan2(a.y - cy, a.x - cx);
    r1[i] = Math.hypot(b.x - cx, b.y - cy);
    th1[i] = Math.atan2(b.y - cy, b.x - cx);
    // A gentle arc into place (a fraction of a turn) and a soft outward bloom on the way.
    turn[i] = (s > 0.5 ? 1 : -1) * (0.22 + s * 0.33);
    bAmp[i] = (32 + s * 88) * (b.t ? 1.35 : 1); // green bound grains bloom wider, so the green mass is broad and soft
    const sx0 = a.x - ox, sy0 = a.y - oy;
    const sd = Math.hypot(sx0, sy0) || 1;
    sDist[i] = sd;
    sUx[i] = sx0 / sd;
    sUy[i] = sy0 / sd;
  }
  const snapX = new Float32Array(N), snapY = new Float32Array(N);
  const _col = [0, 0, 0];
  // scanDust's per grain spread: how far each grain breathes outward from its shape while the cloud floats.
  // Mostly close, with a short tail, so the float is a loose, lumpy cloud around the shape, not a ring.
  const spreadReach = 0.14 * Math.min(vw, vh);
  const spread = new Float32Array(N);
  for (let i = 0; i < N; i++) spread[i] = (0.12 + Math.pow(seeds[i], 1.6) * 0.88) * spreadReach * (LG[i].t ? 1.25 : 1);
  // The cloud stays on screen: on a narrow or tall screen it is scaled about the centre so its width stays within
  // ~0.75 x the viewport and its height in proportion: no clipped edges, no full height streams (wide screens are
  // left as they were). A uniform scale keeps the cloud's own density, with no pile up at a border. The gather scales
  // about the centre and eases back to full size as the grains land; the float does the same (see gF).
  const tall = vh > vw * 1.2, XCAP = 0.375 * vw, YCAP = tall ? Math.max(0.55 * vw, 0.22 * vh) : Infinity;
  // The scale comes from the gather's own path (its spiral turns height into width): the 98th percentile of how far
  // the grains reach from the centre across the middle of the gather, plus room for the drift.
  let gX = 1, gY = 1;
  if (vw < 640 || tall) {
    const ex = [], ey = [];
    for (let i = 0; i < N; i++) {
      let mx2 = 0, my2 = 0;
      for (let lt = 0.3; lt < 0.85; lt += 0.1) {
        const te = easeIO(lt), rr = lerp(r0[i], r1[i], te) + Math.pow(Math.sin(lt * Math.PI), 1.5) * bAmp[i];
        const th = lerp(th0[i], th1[i], te) + turn[i] * Math.PI * Math.sin(lt * Math.PI);
        mx2 = Math.max(mx2, Math.abs(Math.cos(th) * rr)); my2 = Math.max(my2, Math.abs(Math.sin(th) * rr));
      }
      ex.push(mx2); ey.push(my2);
    }
    const p98 = (E) => E.sort((a, b) => a - b)[Math.floor(E.length * 0.98)] + 30;
    gX = Math.min(1, XCAP / p98(ex)); gY = Math.min(1, YCAP / p98(ey));
  }
  // While floating (the shape is not readable then) the whole cloud scales about the centre by one factor, back to
  // full size as the next shape forms, so it stays a soft round blob.
  const flo = spreadReach * 1.25 + 50, gF = vw < 640 || tall ? Math.min(1, XCAP / (logoW * 0.58 + flo), YCAP / (R + flo)) : 1;
  // Re-gather after finish(): each grain sets off at its own moment and eases straight home, so the cloud keeps
  // its spread and soft alpha while the mark fills in, instead of shrinking as one block.
  const anX = new Float32Array(N), anY = new Float32Array(N);
  for (let i = 0; i < N; i++) { const a = Math.random() * 6.2831853, r = Math.sqrt(Math.random()); anX[i] = Math.cos(a) * r; anY[i] = Math.sin(a) * r; }
  const rDelay = Float32Array.from({ length: N }, () => Math.random() * 0.45);
  const tintOf = (t) => (t ? P.teal : P.fly);
  const RW = Math.max(95, Math.min(vw, vh) * 0.16);
  const wox = new Float32Array(N), woy = new Float32Array(N);
  const wvx = new Float32Array(N), wvy = new Float32Array(N);
  const homeX = new Float32Array(N), homeY = new Float32Array(N);
  const GC = 26;
  const GW = Math.ceil(vw / GC) + 2, GH = Math.ceil(vh / GC) + 2;
  const gVX = new Float32Array(GW * GH), gVY = new Float32Array(GW * GH), gN = new Float32Array(GW * GH);
  let mx = -1e4, my = -1e4, mvx = 0, mvy = 0, mActive = false, mFade = 0;
  const onPtr = (e) => {
    const nx = e.clientX, ny = e.clientY;
    if (mx > -9999) {
      mvx = mvx * 0.5 + (nx - mx) * 0.5;
      mvy = mvy * 0.5 + (ny - my) * 0.5;
    }
    mx = nx;
    my = ny;
    mActive = true;
  };
  const onPtrOut = (e) => {
    if (!e.relatedTarget) mActive = false;
  };
  window.addEventListener("pointermove", onPtr, { passive: true });
  window.addEventListener("pointerout", onPtrOut, { passive: true });
  const T_DISSOLVE = still ? 300 : 1500, T_READY = still ? 700 : 1100, T_OUT = 800, T_COVER = still ? 200 : 780;
  // Ready: the cloud eases into the mark over R_FORMED ms, then the formed mark holds until the outro.
  const R_FORMED = 700;
  const MORPH_MIN = 300;
  const MORPH_MAX = clamp(opts.morphMaxMs ?? 75e3, 75e3, 24e4);
  const MORPH_NOMINAL = Math.max(5200, steps.length * 900);
  let morphEndAbs = null;
  let finishRequested = false;
  let start = performance.now(), readyFired = false, coverFired = false, snapped = false, raf = 0, cancelled = false, finished = false;
  let safety, crispA = 0, lastMs = 0;
  function turb(i, mt, wild) {
    const amp = wild * (8 + 30 * (0.4 + seeds[i] * 0.8));
    const dx = Math.sin(mt * 2e-3 + phs[i]) * amp + Math.cos(mt * 8e-4 + phs[i] * 1.7) * amp * 0.5;
    const dy = Math.cos(mt * 18e-4 + phs[i]) * amp + Math.sin(mt * 1e-3 + phs[i] * 1.3) * amp * 0.5;
    const wind = wild * 13;
    const wx = Math.sin(mt * 45e-5 + phs[i] * 0.25) * wind;
    const wy = Math.cos(mt * 38e-5 + phs[i] * 0.18) * wind * 0.65;
    return [dx + wx, dy + wy];
  }
  function morphState(mt) {
    const beat = Math.floor(mt / BEAT);
    const f = (mt - beat * BEAT) / BEAT;
    // scanDust's rhythm: hold, fling wide, float, then gather into the next shape at the end of the beat.
    let scatter;
    if (f < 0.08) scatter = 0;
    else if (f < 0.26) scatter = easeIO((f - 0.08) / 0.18);
    else if (f < 0.72) scatter = 1;
    else if (f < 0.92) scatter = 1 - easeIO((f - 0.72) / 0.2);
    else scatter = 0;
    const te = easeIO(clamp((f - 0.68) / 0.28, 0, 1));
    return { from: SHAPES[SEQ[beat % SEQ.length]], to: SHAPES[SEQ[(beat + 1) % SEQ.length]], te, motion: scatter };
  }
  // scanDust's morph: lerp between the shapes, drift, and a radial bulge that peaks while the cloud floats.
  // The drift is cut about 40 % while the shape is (nearly) formed, so a held shape barely wobbles.
  function place(M, i, mt) {
    const a = M.from[i], b = M.to[i];
    const [dx, dy] = turb(i, mt, M.motion * (0.6 + 0.4 * M.motion));
    let mxp = lerp(a.x, b.x, M.te) + dx, myp = lerp(a.y, b.y, M.te) + dy;
    // Green grains drift most of the way toward their own spot in the cloud, so the green spreads through it, not one clump.
    const gm = M.motion * 0.75 * lerp(a.t ? 1 : 0, b.t ? 1 : 0, M.te);
    if (gm) { mxp = lerp(mxp, cx + anX[i] * logoW * 0.55, gm); myp = lerp(myp, cy + anY[i] * R * 0.7, gm); }
    const ang = Math.atan2(myp - cy, mxp - cx), bulge = M.motion * spread[i];
    const k = lerp(1, gF, M.motion);
    return [cx + (mxp + Math.cos(ang) * bulge - cx) * k, cy + (myp + Math.sin(ang) * bulge - cy) * k];
  }
  let snapMt = 0, snapWild = 0;
  function snap(mt) {
    const M = morphState(mt);
    snapMt = mt; snapWild = M.motion * (0.6 + 0.4 * M.motion);
    for (let i = 0; i < N; i++) [snapX[i], snapY[i]] = place(M, i, mt);
  }
  function renderAt(ms) {
    ctx.clearRect(0, 0, vw, vh);
    let phase, lt = 0, stripOn = false, logoAlpha = 1;
    if (ms < T_DISSOLVE) {
      phase = "dissolve";
      lt = ms / T_DISSOLVE;
      stripOn = ms > 840;
    } else {
      const morphElapsed = ms - T_DISSOLVE;
      if (morphEndAbs === null && (finishRequested && morphElapsed >= MORPH_MIN || morphElapsed >= MORPH_MAX)) {
        // One shape gathers from wherever the dust is; several end on the next beat, where a shape is formed.
        morphEndAbs = SEQ.length === 1 ? ms : T_DISSOLVE + Math.max(1, Math.ceil(morphElapsed / BEAT)) * BEAT;
      }
      if (morphEndAbs === null || ms < morphEndAbs) {
        phase = "morph";
        stripOn = true;
      } else if (ms < morphEndAbs + T_READY) {
        phase = "ready";
        stripOn = true;
      } else {
        phase = "outro";
      }
    }
    if (!coverFired && ms > 840) {
      coverFired = true;
      onCover();
    }
    if (phase !== "outro") {
      strip.style.opacity = stripOn ? "1" : "0";
      strip.style.transform = stripOn ? "translateY(0)" : "translateY(10px)";
    }
    if (phase === "dissolve") back.style.opacity = String(easeIO(clamp(ms / T_COVER, 0, 1)));
    else if (phase !== "outro") back.style.opacity = "1";
    if (phase === "dissolve" && stripOn) {
      const prog = externalProg !== null ? externalProg : clamp(0.04 + lt * 0.1, 0.02, 0.16);
      showStep(prog, false);
    }
    if (phase === "morph") {
      const morphT = (ms - T_DISSOLVE) / MORPH_NOMINAL;
      const idleProg = morphT <= 1 ? morphT * 0.42 : 0.42 + Math.min(0.5, (morphT - 1) * 0.01);
      const prog = externalProg !== null ? externalProg : clamp(idleProg, 0, 0.98);
      showStep(prog, false);
    } else if (phase === "ready") {
      // 100 % and the done text show when the mark locks in, not at finish().
      if (still || ms - morphEndAbs >= R_FORMED) showStep(1, true);
      else showStep(lastProg, false);
      if (!readyFired) {
        readyFired = true;
        onReady();
      }
    }
    if (phase === "outro" && morphEndAbs !== null) {
      // The mark and the strip fade out together over the first 35 % of the outro, in place (the mark's centre
      // never moves); the page starts fading in at 15 %, so the two cross-fade for about 150 ms and the
      // mark never sits over readable text. Driven per frame, so no half-faded strip lingers.
      const f = clamp((ms - (morphEndAbs + T_READY)) / T_OUT, 0, 1);
      logoAlpha = 1 - easeIO(clamp(f / 0.35, 0, 1));
      back.style.opacity = String(1 - easeIO(clamp((f - 0.15) / 0.85, 0, 1)));
      strip.style.transition = "none";
      strip.style.opacity = logoAlpha.toFixed(3);
    }
    const mt = ms - T_DISSOLVE;
    const M = phase === "morph" ? morphState(mt) : null;
    let readyT = 0;
    if (phase === "ready" && morphEndAbs !== null) {
      if (!snapped) {
        snap(morphEndAbs - T_DISSOLVE);
        snapped = true;
      }
      readyT = ms - morphEndAbs;
    }
    if (crisp) {
      const dt = clamp(ms - lastMs, 0, 100); lastMs = ms;
      // In as the cover closes (overlapping the page's fade by about 150 ms, so no blank frame), out with the outro.
      crispA = phase === "outro" ? Math.min(crispA, logoAlpha) : ms < T_COVER - 150 ? 0 : clamp(crispA + dt / 260, 0, 1);
      crisp.el.style.opacity = easeIO(crispA).toFixed(3);
    }
    if (still) { mActive = false; return; }
    const settled = phase === "outro"; // in ready, each grain snaps once it has landed (motion < 0.02 below)
    mFade += ((mActive ? 1 : 0) - mFade) * 0.12;
    mvx *= 0.55;
    mvy *= 0.55;
    const mRaw = Math.hypot(mvx, mvy);
    const mSpeed = Math.min(1, mRaw / 13);
    const mux = mRaw > 1e-3 ? mvx / mRaw : 0;
    const muy = mRaw > 1e-3 ? mvy / mRaw : 0;
    const wakeActive = mFade > 3e-3 || mActive;
    if (wakeActive) {
      gVX.fill(0);
      gVY.fill(0);
      gN.fill(0);
      for (let i = 0; i < N; i++) {
        const gx = homeX[i] / GC + 1 | 0, gy = homeY[i] / GC + 1 | 0;
        if (gx >= 0 && gx < GW && gy >= 0 && gy < GH) {
          const gi = gy * GW + gx;
          gVX[gi] += wvx[i];
          gVY[gi] += wvy[i];
          gN[gi]++;
        }
      }
    }
    // scanDust's grain paths. Dissolve: a polar lerp from the page to the mark with a transient spiral, a soft
    // bloom and drift, landing exactly on the mark at T_DISSOLVE. Morph: see place(). Ready: the cloud eases in.
    const teD = easeIO(lt), bulgeD = Math.pow(Math.sin(lt * Math.PI), 1.5);
    for (let i = 0; i < N; i++) {
      let px, py, cA, cB, tA, tB, cmix, motion;
      const b = LG[i];
      if (phase === "dissolve") {
        const dmot = 1 - Math.abs(lt - 0.5) * 2;
        const rr = lerp(r0[i], r1[i], teD) + bulgeD * bAmp[i];
        const th = lerp(th0[i], th1[i], teD) + turn[i] * 3.14159265 * Math.sin(lt * Math.PI);
        const [dx, dy] = turb(i, ms, dmot * (b.t ? 1.6 : 1)); // green bound grains wander wider: one broad soft green mass
        px = cx + Math.cos(th) * rr + dx;
        py = cy + Math.sin(th) * rr + dy;
        // A ring from the click shoves each grain outward as it passes.
        const wf = clamp(lt / 0.66, 0, 1);
        if (wf < 1) {
          const front = wf * originMaxDist;
          const ad = Math.abs(sDist[i] - front);
          if (ad < SHOCK_W) {
            const t = 1 - ad / SHOCK_W;
            const push = t * t * 46 * (1 - wf);
            px += sUx[i] * push;
            py += sUy[i] * push;
          }
        }
        // Full size on the page; then the cloud scales in about the centre, easing back to full size as it lands.
        const w = easeIO(clamp(lt / 0.3, 0, 1)) * (1 - easeIO(clamp((lt - 0.55) / 0.45, 0, 1)));
        px = cx + (px - cx) * lerp(1, gX, w);
        py = cy + (py - cy) * lerp(1, gY, w);
        cA = A[i].c;
        cB = b.c;
        // The tint follows the target from the start, so the mark's green gathers visibly in the cloud.
        tA = tB = b.t;
        cmix = teD;
        motion = dmot;
      } else if (phase === "morph" && M) {
        [px, py] = place(M, i, mt);
        cA = M.from[i].c;
        cB = M.to[i].c;
        tA = M.from[i].t;
        tB = M.to[i].t;
        cmix = M.te;
        motion = M.motion;
      } else if (phase === "ready") {
        const e = easeIO(clamp((readyT / R_FORMED - rDelay[i]) / 0.55, 0, 1));
        // Until it sets off, a grain keeps drifting with the cloud.
        const [dx1, dy1] = snapWild ? turb(i, mt, snapWild) : [0, 0], [dx0, dy0] = snapWild ? turb(i, snapMt, snapWild) : [0, 0];
        px = lerp(snapX[i] + dx1 - dx0, b.x, e);
        py = lerp(snapY[i] + dy1 - dy0, b.y, e);
        cA = cB = b.c;
        tA = tB = b.t;
        cmix = 1;
        motion = 1 - e * e; // stays light and soft in flight, inks only as it lands
      } else {
        px = b.x;
        py = b.y;
        cA = cB = b.c;
        tA = tB = b.t;
        cmix = 1;
        motion = 0;
      }
      homeX[i] = px;
      homeY[i] = py;
      if (phase === "dissolve" || phase === "morph") {
        if (mFade > 2e-3 && mSpeed > 0.04) {
          const ddx = px - mx, ddy = py - my;
          const along = ddx * mux + ddy * muy;
          const perp = ddx * -muy + ddy * mux;
          const LEN = RW * (1 + 0.7 * mSpeed), WID = RW * 0.55;
          const an = (along + RW * 0.3) / LEN, pn = perp / WID, e2 = an * an + pn * pn;
          if (e2 < 1) {
            const k = 1 - Math.sqrt(e2);
            const jitter = 0.7 + 0.6 * Math.sin(phs[i] * 3 + ms * 4e-3);
            const ps = perp >= 0 ? 1 : -1;
            const mag = k * mSpeed * 3 * mFade * jitter;
            wvx[i] += (mux * 1.15 + -muy * ps * 0.4) * mag;
            wvy[i] += (muy * 1.15 + mux * ps * 0.4) * mag;
          }
        }
        const cgx = px / GC + 1 | 0, cgy = py / GC + 1 | 0;
        if (wakeActive && cgx > 0 && cgx < GW - 1 && cgy > 0 && cgy < GH - 1) {
          let ax = 0, ay = 0, cn = 0;
          for (let oy2 = -1; oy2 <= 1; oy2++) for (let ox2 = -1; ox2 <= 1; ox2++) {
            const gi = (cgy + oy2) * GW + (cgx + ox2);
            ax += gVX[gi];
            ay += gVY[gi];
            cn += gN[gi];
          }
          if (cn > 0) {
            wvx[i] += (ax / cn - wvx[i]) * 0.05;
            wvy[i] += (ay / cn - wvy[i]) * 0.05;
          }
        }
      }
      wvx[i] = (wvx[i] - wox[i] * 0.08) * 0.8;
      wvy[i] = (wvy[i] - woy[i] * 0.08) * 0.8;
      if (wvx[i] > 9) wvx[i] = 9;
      else if (wvx[i] < -9) wvx[i] = -9;
      if (wvy[i] > 9) wvy[i] = 9;
      else if (wvy[i] < -9) wvy[i] = -9;
      wox[i] += wvx[i];
      woy[i] += wvy[i];
      if (wox[i] > 44) wox[i] = 44;
      else if (wox[i] < -44) wox[i] = -44;
      if (woy[i] > 44) woy[i] = 44;
      else if (woy[i] < -44) woy[i] = -44;
      px += wox[i];
      py += woy[i];
      // Colour as in scanDust: the grain's own colour toward its target's, faded up to 80 % toward its flight
      // tint while it moves (ash, or a muted green for grains bound for a green target).
      const cmot = Math.min(0.8, motion * 0.8), TA = tintOf(tA), TB = tintOf(tB);
      for (let q = 0; q < 3; q++) _col[q] = lerp(lerp(cA[q], cB[q], cmix), lerp(TA[q], TB[q], cmix), cmot);
      // In flight: a little stronger on dark beds, where the ash cloud is faint; green bound grains a little stronger
      // and neutral ones 15 % lighter, for a broad soft green mass among grey-teal neutrals.
      const sz = grainSz[i] * lerp(1, 0.74, motion), al = lerp(0.92, tB ? (P.dark ? 0.8 : 0.72) : P.dark ? 0.72 : 0.6, motion) * logoAlpha * (tB ? 1 : 1 - 0.15 * clamp(motion * 3, 0, 1));
      ctx.globalAlpha = clamp(al, 0, 1);
      ctx.fillStyle = "rgb(" + (_col[0] | 0) + "," + (_col[1] | 0) + "," + (_col[2] | 0) + ")";
      if (settled || motion < 0.02) { // a formed shape snaps to whole pixels, the same at hold and after the re-form
        const sx = Math.round(px), sy = Math.round(py), h = Math.max(1, Math.round(sz));
        ctx.fillRect(sx - h, sy - h, h * 2, h * 2);
      } else ctx.fillRect(px - sz, py - sz, sz * 2, sz * 2);
    }
    ctx.globalAlpha = 1;
  }
  function frame(now) {
    if (cancelled || finished) return;
    const ms = now - start;
    try {
      renderAt(ms);
    } catch {
      doCancel();
      return;
    }
    if (morphEndAbs !== null && ms >= morphEndAbs + T_READY + T_OUT) {
      finish();
      return;
    }
    raf = requestAnimationFrame(frame);
  }
  function finish() {
    if (finished || cancelled) return;
    finished = true;
    cleanup();
    onDone();
  }
  function cleanup() {
    cancelAnimationFrame(raf);
    if (safety) clearTimeout(safety);
    running = false;
    externalProg = null;
    externalDetail = null;
    cancelCurrent = null;
    requestFinishCurrent = null;
    window.removeEventListener("pointermove", onPtr);
    window.removeEventListener("pointerout", onPtrOut);
    [back, cv, crisp?.el, strip].forEach((el) => el && el.parentNode && el.parentNode.removeChild(el));
  }
  const doCancel = () => {
    if (cancelled || finished) return;
    cancelled = true;
    cleanup();
  };
  cancelCurrent = doCancel;
  requestFinishCurrent = () => {
    finishRequested = true;
  };
  strip.querySelector(".sd-cancel").onclick = () => {
    doCancel();
    onCancel();
  };
  start = performance.now();
  renderAt(0);
  raf = requestAnimationFrame(frame);
  safety = setTimeout(finish, T_DISSOLVE + MORPH_MAX + T_READY + T_OUT + 1500);
}
function cancelScanDust() {
  if (cancelCurrent) cancelCurrent();
  else {
    running = false;
    cancelCurrent = null;
    requestFinishCurrent = null;
    purgeScanDustDom();
  }
}
function requestFinishScanDust() {
  if (requestFinishCurrent) requestFinishCurrent();
}
function isScanDustRunning() {
  return running;
}
window.VernotDust = {
  sample: sampleScanDust, play: playScanDust, progress: updateScanDustProgress,
  finish: requestFinishScanDust, cancel: cancelScanDust, running: isScanDustRunning,
  shapes: (map) => { for (const k in map) loadShape(k, map[k]); },
};
VernotDust.shapes({ cr: "/assets/cr-mark.svg", stamp: "/assets/vernot-stamp-icon.svg" });
})();
