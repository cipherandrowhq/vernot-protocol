/* vernot-dust.js: the UI turns to dust, gathers into the VERNOT mark, then keeps morphing
   (Cipher & Row, the stamp, a receipt, a shield, a magnifier) while work runs, with a floating
   progress strip. Ported from the Cipher & Row packet scanner (cr-dashboard src/lib/scanDust.ts).
   Shared by the dashboard, the staff console and the sites.
   Use: const seed = VernotDust.sample(el); VernotDust.play({ seed, steps, origin, onCover, onDone });
   then VernotDust.progress(0..1, detail) as work moves and VernotDust.finish() when it is done.
   opts.beatMs (1800 to 4800, default 4800) sets how long each shape holds before the next. */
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
  return { bg, white, gray, accent, ash };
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
function wordmark(ink = "#111", green = "#12805c") {
  const c = document.createElement("canvas"); c.width = 640; c.height = 140;
  const o = c.getContext("2d"), k = 1.5, ox = 10, oy = 10;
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
  const d = o.getImageData(0, 0, ow, oh).data, raw = [];
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) {
    const i = (y * ow + x) * 4, r = d[i], g = d[i + 1], b = d[i + 2];
    const green = g > r + 30 && g > b + 10;
    if (d[i + 3] > 120 && (green || r + g + b < 330)) {
      raw.push({ x, y, g: green });
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  for (let i = raw.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [raw[i], raw[j]] = [raw[j], raw[i]]; }
  return PTS[key] = { raw, bw: Math.max(1, maxX - minX), bh: Math.max(1, maxY - minY), mx: minX + (maxX - minX) / 2, my: minY + (maxY - minY) / 2 };
}
function picTargets(key, n, cx, cy, targetW, maxH, P) {
  const L = picPoints(key);
  if (!L || !L.raw.length) return star4(cx, cy, targetW * 0.22, n, P.accent);
  const scale = Math.min(targetW / L.bw, maxH / L.bh), out = [];
  for (let i = 0; i < n; i++) { const p = L.raw[i % L.raw.length]; out.push({ x: cx + (p.x - L.mx) * scale, y: cy + (p.y - L.my) * scale, c: p.g ? P.accent : P.white }); }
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
    #scandust-strip{position:fixed;left:0;right:0;bottom:15%;display:flex;justify-content:center;z-index:9002;opacity:0;transform:translateY(10px);transition:opacity .55s ease, transform .55s cubic-bezier(.22,1,.36,1);pointer-events:none;padding:0 16px}
    .sd-strip{display:flex;align-items:center;gap:11px;min-width:240px;max-width:min(420px,92vw);box-sizing:border-box;background:var(--bg,#fff);border:1px solid var(--rule,#e8e6e1);border-radius:999px;padding:7px 8px 7px 16px;box-shadow:0 12px 40px rgba(0,0,0,.10);font-family:inherit}
    .sd-stat{width:15px;height:15px;flex:none;display:grid;place-items:center;color:var(--accent,#12805c)}
    .sd-txt{font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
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
    .sd-add{flex:none;display:inline-flex;align-items:center;gap:5px;padding:6px 11px;border-radius:999px;border:1px solid color-mix(in srgb,var(--accent,#12805c) 32%,transparent);background:color-mix(in srgb,var(--accent,#12805c) 10%,transparent);color:var(--accent,#12805c);font:600 11.5px inherit;cursor:pointer;pointer-events:auto}
    .sd-add:hover{background:color-mix(in srgb,var(--accent,#12805c) 18%,transparent)}
    .sd-qcount{font-family:var(--font-mono,monospace);font-size:9px;background:var(--accent,#12805c);color:var(--bg,#fff);border-radius:999px;padding:0 5px;height:14px;display:inline-flex;align-items:center;margin-left:1px}
    .sd-cancel,.sd-back{flex:none;display:inline-flex;align-items:center;gap:5px;padding:6px 8px;border-radius:999px;border:0;background:transparent;color:var(--soft,#6f6d68);font:600 11.5px inherit;cursor:pointer;pointer-events:auto}
    .sd-cancel:hover,.sd-back:hover{color:var(--ink,#191918)}
    .sd-sp{width:13px;height:13px;border:2px solid color-mix(in srgb,var(--accent,#12805c) 25%,transparent);border-top-color:var(--accent,#12805c);border-radius:50%;animation:sd-spin .7s linear infinite}
    @keyframes sd-spin{to{transform:rotate(360deg)}}
    /* Mobile: the single-row pill can't fit spinner+meta+3 buttons on a narrow
       viewport, so the right side (Back to upload / Cancel) ran off-screen. Let
       it wrap into a centered rounded card and drop the non-essential divider
       and per-page pips so the buttons stay fully reachable. */
    #scandust-strip.ready .sd-cancel,#scandust-strip.ready .sd-div{display:none}
    .sd-strip .sd-dots,.sd-strip .sd-div,.sd-strip .sd-pips,.sd-strip .sd-pct{display:none}
    #scandust-strip{top:calc(42% + 92px);bottom:auto}
    @media (max-width:640px){
      #scandust-strip{padding:0 12px}
      .sd-strip{flex-wrap:nowrap;gap:8px}
      .sd-dots{display:none}
      .sd-div{display:none}
      .sd-pips{display:none}
    }
  `;
  document.head.appendChild(s);
}
const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" style="width:13px;height:13px"><path d="M20 6L9 17l-5-5"/></svg>';
const SPIN = '<span class="sd-sp"></span>';
const PLUS = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
const XICON = '<span style="font-size:13px;line-height:1">\u2715</span>';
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
  for (const id of ["scandust-back", "scandust-cv", "scandust-strip"]) {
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
      strip.classList.add("ready");
      statEl.innerHTML = CHECK;
      setStepText(opts.doneLabel || "Ready", opts.doneDetail || "");
      pipEls.forEach((p) => p.className = "on");
    } else {
      statEl.innerHTML = SPIN;
      const s = steps[cur];
      const detail = externalDetail || s.detail || "";
      setStepText(s.label, detail);
      pipEls.forEach((p, i) => p.className = i < cur ? "on" : i === cur ? "cur" : "");
    }
  }
  const A = opts.seed && opts.seed.length ? opts.seed : sampleScanDust(document.body);
  const cx = vw / 2, cy = vh * 0.42, logoW = Math.min(340, vw * 0.32, vh * 0.62), R = logoW * 0.46;
  const ox = opts.origin?.x ?? cx, oy = opts.origin?.y ?? cy;
  const originMaxDist = Math.hypot(Math.max(ox, vw - ox), Math.max(oy, vh - oy));
  const SHOCK_W = 90;
  if (!A.length) A.push({ x: cx, y: cy, c: P.gray });
  const N = Math.max(opts.grains || 4200, A.length);
  while (A.length < N) A.push({ ...A[Math.floor(Math.random() * A.length)] });
  const LG = picTargets("vernot", N, cx, cy, logoW * 1.15, R * 0.9, P);
  // The grains settle, then the crisp mark fades in on top so the moment ends on a clean logo.
  const rgbS = (c) => "rgb(" + c.join(",") + ")";
  const crisp = (() => { const L = picPoints("vernot"); if (!L) return null; const img = wordmark(rgbS(P.white), rgbS(P.accent)); const k = Math.min(logoW * 1.15 / L.bw, R * 0.9 / L.bh); const sw = 440 * k, sh = 440 * img.height / img.width * k; return { img, x: cx - L.mx * k, y: cy - L.my * k, w: sw, h: sh }; })();
  let crispA = 0;
  // Build only the shapes the sequence uses, once each: the picture shapes cost a getImageData.
  const MAKE = {
    logo: () => LG,
    cr: () => picTargets("cr", N, cx, cy, logoW * 1.1, R * 1.3, P),
    stamp: () => picTargets("stamp", N, cx, cy, R * 1.9, R * 1.9, P),
    doc: () => docTargets(N, cx, cy, logoW * 0.62, R * 1.5, P),
    beam: () => beamTargets(N, cx, cy, logoW * 0.62, R * 1.5, P),
    glass: () => glassTargets(N, cx, cy, R * 0.92, P),
    shield: () => shieldTargets(N, cx, cy, R * 0.82, P)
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
    const a = A[i], b = LG[i % LG.length], s = seeds[i];
    r0[i] = Math.hypot(a.x - cx, a.y - cy);
    th0[i] = Math.atan2(a.y - cy, a.x - cx);
    r1[i] = Math.hypot(b.x - cx, b.y - cy);
    th1[i] = Math.atan2(b.y - cy, b.x - cx);
    turn[i] = (s > 0.5 ? 1 : -1) * (0.22 + s * 0.33);
    bAmp[i] = 32 + s * 88;
    const sx0 = a.x - ox, sy0 = a.y - oy;
    const sd = Math.hypot(sx0, sy0) || 1;
    sDist[i] = sd;
    sUx[i] = sx0 / sd;
    sUy[i] = sy0 / sd;
  }
  const spreadReach = 0.14 * Math.min(vw, vh);
  const spread = new Float32Array(N);
  for (let i = 0; i < N; i++) spread[i] = (0.12 + Math.pow(seeds[i], 1.6) * 0.88) * spreadReach;
  const snapX = new Float32Array(N), snapY = new Float32Array(N);
  const _col = [0, 0, 0];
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
  const T_DISSOLVE = 1500, T_READY = 1e3, T_OUT = 1e3;
  const MORPH_MIN = 300;
  const MORPH_MAX = clamp(opts.morphMaxMs ?? 75e3, 75e3, 24e4);
  const MORPH_NOMINAL = Math.max(5200, steps.length * 900);
  let morphEndAbs = null;
  let finishRequested = false;
  let start = performance.now(), readyFired = false, coverFired = false, snapped = false, raf = 0, cancelled = false, finished = false;
  let safety;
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
    if (SEQ.length === 1) return { from: SHAPES[SEQ[0]], to: SHAPES[SEQ[0]], te: 0, motion: 0 }; // one mark: form once and hold
    let scatter;
    // Hold each shape formed for about half the beat so it reads as a mark, not noise.
    if (f < 0.3) scatter = 0;
    else if (f < 0.44) scatter = easeIO((f - 0.3) / 0.14);
    else if (f < 0.56) scatter = 1;
    else if (f < 0.8) scatter = 1 - easeIO((f - 0.56) / 0.24);
    else scatter = 0;
    const te = easeIO(clamp((f - 0.5) / 0.3, 0, 1));
    return {
      from: SHAPES[SEQ[beat % SEQ.length]],
      to: SHAPES[SEQ[(beat + 1) % SEQ.length]],
      te,
      motion: scatter
    };
  }
  function snap(mt) {
    const m = morphState(mt);
    for (let i = 0; i < N; i++) {
      const [dx, dy] = turb(i, mt, m.motion);
      snapX[i] = lerp(m.from[i].x, m.to[i].x, m.te) + dx;
      snapY[i] = lerp(m.from[i].y, m.to[i].y, m.te) + dy;
    }
  }
  function renderAt(ms) {
    ctx.clearRect(0, 0, vw, vh);
    let phase, lt = 0, stripOn = false, logoAlpha = 1;
    if (ms < T_DISSOLVE) {
      phase = "dissolve";
      lt = ms / T_DISSOLVE;
      stripOn = ms > 240;
    } else {
      const morphElapsed = ms - T_DISSOLVE;
      if (morphEndAbs === null && // Finish when the page asks (after the min beat) OR the safety cap is hit.
      // The MORPH_MAX arm is the backstop that keeps the dust from freezing the
      // scan view forever when docReady never fires — the churn had dropped it.
      (finishRequested && morphElapsed >= MORPH_MIN || morphElapsed >= MORPH_MAX)) {
        morphEndAbs = T_DISSOLVE + Math.max(1, Math.ceil(morphElapsed / BEAT)) * BEAT;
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
    strip.style.opacity = stripOn ? "1" : "0";
    strip.style.transform = stripOn ? "translateY(0)" : "translateY(10px)";
    if (phase === "dissolve") back.style.opacity = String(easeIO(clamp(ms / 780, 0, 1)));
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
      showStep(1, true);
      if (!readyFired) {
        readyFired = true;
        onReady();
      }
    }
    if (phase === "outro" && morphEndAbs !== null) {
      const f = clamp((ms - (morphEndAbs + T_READY)) / T_OUT, 0, 1);
      logoAlpha = 1 - clamp(f * 2.2, 0, 1); // the mark is gone before the page shows through
      back.style.opacity = String(1 - easeIO(clamp((f - 0.2) / 0.8, 0, 1)));
    }
    const mt = ms - T_DISSOLVE;
    const teD = easeIO(lt), bulgeD = Math.pow(Math.sin(lt * Math.PI), 1.5);
    const M = phase === "morph" ? morphState(mt) : null;
    let readyT = 0;
    if (phase === "ready" && morphEndAbs !== null) {
      if (!snapped) {
        snap(morphEndAbs - T_DISSOLVE);
        snapped = true;
      }
      readyT = easeIO(clamp((ms - morphEndAbs) / T_READY, 0, 1));
      crispA = clamp((readyT - 0.35) / 0.5, 0, 1);
    }
    if (phase === "outro") crispA = logoAlpha;
    const settled = phase === "ready" || phase === "outro";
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
    for (let i = 0; i < N; i++) {
      let px, py, cA, cB, cmix, motion;
      if (phase === "dissolve") {
        const dmot = 1 - Math.abs(lt - 0.5) * 2;
        const rr = lerp(r0[i], r1[i], teD) + bulgeD * bAmp[i];
        const th = lerp(th0[i], th1[i], teD) + turn[i] * 3.14159265 * Math.sin(lt * Math.PI);
        const [dx, dy] = turb(i, ms, dmot);
        px = cx + Math.cos(th) * rr + dx;
        py = cy + Math.sin(th) * rr + dy;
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
        cA = A[i].c;
        cB = LG[i].c;
        cmix = teD;
        motion = dmot;
      } else if (phase === "morph" && M) {
        const a = M.from[i], b = M.to[i];
        const [dx, dy] = turb(i, mt, M.motion);
        const mxp = lerp(a.x, b.x, M.te) + dx;
        const myp = lerp(a.y, b.y, M.te) + dy;
        const ang = Math.atan2(myp - cy, mxp - cx);
        const bulge = M.motion * spread[i];
        px = mxp + Math.cos(ang) * bulge;
        py = myp + Math.sin(ang) * bulge;
        cA = a.c;
        cB = b.c;
        cmix = M.te;
        motion = M.motion;
      } else if (phase === "ready") {
        const b = LG[i];
        px = lerp(snapX[i], b.x, readyT);
        py = lerp(snapY[i], b.y, readyT);
        cA = LG[i].c;
        cB = LG[i].c;
        cmix = 1;
        motion = 1 - readyT;
      } else {
        const b = LG[i];
        px = b.x;
        py = b.y;
        cA = LG[i].c;
        cB = LG[i].c;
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
      const cmot = Math.min(0.55, motion * 0.55);
      _col[0] = lerp(lerp(cA[0], cB[0], cmix), P.ash[0], cmot);
      _col[1] = lerp(lerp(cA[1], cB[1], cmix), P.ash[1], cmot);
      _col[2] = lerp(lerp(cA[2], cB[2], cmix), P.ash[2], cmot);
      const gb = grainSz[i];
      const sz = gb * lerp(1, 0.74, motion), al = lerp(1, 0.72, motion) * logoAlpha * (1 - crispA * 0.92);
      ctx.globalAlpha = clamp(al, 0, 1);
      ctx.fillStyle = "rgb(" + (_col[0] | 0) + "," + (_col[1] | 0) + "," + (_col[2] | 0) + ")";
      if (settled) {
        const sx = Math.round(px), sy = Math.round(py), h = Math.max(1, Math.round(sz));
        ctx.fillRect(sx - h, sy - h, h * 2, h * 2);
      } else ctx.fillRect(px - sz, py - sz, sz * 2, sz * 2);
    }
    ctx.globalAlpha = 1;
    if (crisp && crispA > 0 && SEQ[0] === "logo") { ctx.globalAlpha = crispA; ctx.drawImage(crisp.img, crisp.x, crisp.y, crisp.w, crisp.h); ctx.globalAlpha = 1; }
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
    [back, cv, strip].forEach((el) => el && el.parentNode && el.parentNode.removeChild(el));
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
