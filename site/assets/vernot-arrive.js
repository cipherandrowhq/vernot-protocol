/* vernot-arrive.js: the sign-in box turns to dust and re-forms as the dashboard (about 1.1 s).
   Use: VernotArrive.begin(root) the moment sign-in succeeds (root = the sign-in box, or null for a
   virtual one), then VernotArrive.land(app) once the dashboard is drawn; VernotArrive.cancel() on failure.
   It only paints a canvas over the page and never blocks input. Callers skip it under reduced motion. */
(() => {
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const out3 = (t) => 1 - Math.pow(1 - t, 3);
const N = 1900, T1 = 440, T2 = 540, T3 = 150, WAIT_MAX = 2600;
const TEXT = "h1,h2,h3,h4,p,li,label,.btn,button,input,td,th,summary,.reading,.idp-btn,.side nav a";
const BOXES = ".panel,.meter-band,.side,.try-card,.receipt-card,input";
let cur = null;

function color(expr, fb) {
  const s = document.createElement("span");
  s.style.cssText = "position:absolute;visibility:hidden;color:" + expr;
  document.body.appendChild(s);
  const m = getComputedStyle(s).color.match(/[\d.]+/g);
  s.remove();
  return m && m.length >= 3 ? [+m[0], +m[1], +m[2]] : fb;
}
function theme() {
  return { ink: color("var(--ink,#191918)", [25, 25, 24]), soft: color("var(--soft,#6f6d68)", [111, 109, 104]), accent: color("var(--accent,#ff5b04)", [255, 91, 4]) };
}
const shown = (el, r) => r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && getComputedStyle(el).visibility !== "hidden";

function sample(root, T) {
  const pts = [], vw = innerWidth;
  const add = (x, y, c) => pts.push({ x, y, c: Math.random() < 0.07 ? T.accent : c });
  root.querySelectorAll(TEXT).forEach((el) => {
    const r = el.getBoundingClientRect();
    if (!shown(el, r)) return;
    const strong = /^H[1-3]$/.test(el.tagName) || el.classList.contains("btn");
    const n = clamp(Math.round(r.width * r.height / 260), 4, 260);
    for (let i = 0; i < n; i++) add(r.left + Math.random() * r.width, r.top + Math.random() * r.height, strong ? T.ink : T.soft);
  });
  root.querySelectorAll(BOXES).forEach((el) => {
    const r = el.getBoundingClientRect();
    if (!shown(el, r)) return;
    const n = clamp(Math.round((r.width + r.height) / 7), 8, 140);
    for (let i = 0; i < n; i++) {
      const t = Math.random() * 2 * (r.width + r.height);
      const w = r.width, h = r.height;
      if (t < w) add(r.left + t, r.top, T.soft);
      else if (t < w + h) add(r.right, r.top + t - w, T.soft);
      else if (t < 2 * w + h) add(r.right - (t - w - h), r.bottom, T.soft);
      else add(r.left, r.bottom - (t - 2 * w - h), T.soft);
    }
  });
  return pts;
}
// A sign-in-sized cloud for arrivals with no box on screen (the email link).
function virtual() {
  const T = theme(), pts = [], bw = Math.min(460, innerWidth - 48), x0 = (innerWidth - bw) / 2, y0 = innerHeight * 0.2;
  for (let i = 0; i < 900; i++) pts.push({ x: x0 + Math.random() * bw, y: y0 + Math.random() * 300, c: i % 7 === 0 ? T.accent : i % 3 ? T.soft : T.ink });
  return pts;
}
function fit(pts, n) {
  if (!pts.length) pts = virtual();
  for (let i = pts.length - 1; i > 0 && pts.length > n; i--) { const j = Math.random() * (i + 1) | 0; [pts[i], pts[j]] = [pts[j], pts[i]]; }
  if (pts.length > n) pts.length = n;
  const base = pts.length;
  while (pts.length < n) { const p = pts[Math.random() * base | 0]; pts.push({ x: p.x + (Math.random() - 0.5) * 6, y: p.y + (Math.random() - 0.5) * 6, c: p.c }); }
  // Pair by left to right order so the cloud flows across the page instead of scrambling it.
  return pts.map((p) => [p.x + (Math.random() - 0.5) * 90, p]).sort((a, b) => a[0] - b[0]).map((e) => e[1]);
}

function begin(root) {
  cancel();
  const T = theme(), vw = innerWidth, vh = innerHeight, dpr = Math.min(1.5, devicePixelRatio || 1);
  const app = document.getElementById("app");
  const A = fit(root ? sample(root, T) : [], N); // no box on screen (email link): a box-sized cloud
  const cv = document.createElement("canvas");
  cv.width = vw * dpr; cv.height = vh * dpr;
  cv.setAttribute("aria-hidden", "true");
  cv.style.cssText = `position:fixed;inset:0;width:${vw}px;height:${vh}px;pointer-events:none;z-index:2147483000;opacity:0;transition:opacity .12s`;
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  document.body.appendChild(cv);
  if (app) { app.style.transition = "opacity .12s"; app.style.opacity = "0"; }
  requestAnimationFrame(() => { cv.style.opacity = "1"; });
  const g = {
    cv, ctx, app, A, B: null, t0: performance.now(), tLand: 0, done: false, raf: 0, vw, vh,
    seed: Float32Array.from({ length: N }, Math.random), phs: Float32Array.from({ length: N }, () => Math.random() * 6.283),
    sz: Float32Array.from({ length: N }, () => 0.7 + Math.pow(Math.random(), 1.8) * 1.3),
    ang: Float32Array.from({ length: N }, () => -1.1 + (Math.random() - 0.5) * 2.2), // mostly up and to the right
    dist: Float32Array.from({ length: N }, () => 30 + Math.random() * 90),
    px: new Float32Array(N), py: new Float32Array(N), T,
  };
  cur = g;
  g.guard = setTimeout(() => { if (cur === g && !g.B) reveal(g); }, WAIT_MAX + T1 + 400);
  g.raf = requestAnimationFrame(frame);
}

function land(root) {
  const g = cur;
  if (!g || g.B) return;
  if (g.app) g.app.style.opacity = "0";
  g.B = fit(sample(root || document.body, g.T), N);
  g.tLand = Math.max(performance.now() - g.t0, T1);
}

function frame(now) {
  const g = cur;
  if (!g || g.done) return;
  const ms = now - g.t0, { ctx, A, B, T, seed, phs, sz, ang, dist, px, py } = g;
  ctx.clearRect(0, 0, g.vw, g.vh);
  const t1 = clamp(ms / T1, 0, 1), spread = out3(t1);
  // Where the dashboard grains start flying in: right after the scatter, once the page is drawn.
  const t2ms = B ? ms - g.tLand : -1;
  const reveal3 = B ? clamp((t2ms - T2) / T3, 0, 1) : 0;
  for (let i = 0; i < N; i++) {
    const a = A[i], s = seed[i];
    const d = dist[i] * spread;
    const wob = Math.sin(ms * 0.004 + phs[i]) * 5 * (B ? 1 - clamp(t2ms / T2, 0, 1) : 1);
    const sx = a.x + Math.cos(ang[i]) * d + wob;
    const sy = a.y + Math.sin(ang[i]) * d + Math.cos(ms * 0.003 + phs[i]) * 4 * (B ? 1 - clamp(t2ms / T2, 0, 1) : 1);
    let x = sx, y = sy, col = a.c;
    if (B) {
      const k = ease(clamp((t2ms - s * 0.35 * T2) / (T2 * 0.65), 0, 1));
      const b = B[i];
      const mx = (sx + b.x) / 2 + (sy - b.y) * 0.18 * (s - 0.5), my = (sy + b.y) / 2 - 40 * s * (1 - k);
      const u = 1 - k;
      x = u * u * sx + 2 * u * k * mx + k * k * b.x;
      y = u * u * sy + 2 * u * k * my + k * k * b.y;
      col = k > 0.5 ? b.c : a.c;
    }
    px[i] = x; py[i] = y;
    ctx.globalAlpha = clamp((1 - reveal3) * (0.55 + 0.45 * (1 - spread * (B ? 0 : 0.35))), 0, 1);
    ctx.fillStyle = `rgb(${col[0] | 0},${col[1] | 0},${col[2] | 0})`;
    const z = sz[i];
    ctx.fillRect(x - z, y - z, z * 2, z * 2);
  }
  ctx.globalAlpha = 1;
  if (B && g.app && reveal3 > 0) { g.app.style.transition = "opacity .15s"; g.app.style.opacity = "1"; }
  if (B && t2ms >= T2 + T3) return reveal(g);
  if (!B && ms > WAIT_MAX + T1) return reveal(g); // the page never arrived: give it back
  g.raf = requestAnimationFrame(frame);
}

function reveal(g) {
  if (g.done) return;
  g.done = true;
  clearTimeout(g.guard); cancelAnimationFrame(g.raf);
  g.cv.remove();
  if (g.app) { g.app.style.opacity = ""; g.app.style.transition = ""; }
  if (cur === g) cur = null;
}
function cancel() { if (cur) reveal(cur); }

window.VernotArrive = { begin, land, cancel, running: () => Boolean(cur) };
})();
