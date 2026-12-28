// The blog's cover pictures, one per topic: small still lifes with no words in them, so one picture serves every language.
// Built from the same studio, metal, glass and concrete as the scenes on cipherandrow.com.
import * as THREE from "three";
import { studio, studioEnv, M, T, G, A, V, mesh, rbox, cyl, rod, glow, inst, shade, put } from "../../cipherandrow/scenes3d/look.js";
import { buildArm } from "../../cipherandrow/scenes3d/arm.js";
import { carton } from "../../cipherandrow/scenes3d/parts.js";
import { M as KIT } from "../../cipherandrow/field3d/kit.js";
import { buildDrone } from "../../cipherandrow/field3d/drone.js";

const LIT = () => glow(G, 1.5), WALL = (w = 15, h = 4.2, n = 9) => ({ w, h, z: -3, n });
const group = (s, x, y, z, ry = 0) => put(new THREE.Group(), s, x, y, z, ry);
/** A record: a white sheet in an aluminium frame, its text drawn as bars. The last bar is the signature. */
function sheet(s, x, z, ry, { w = 1.5, h = 2, y = 0, signed = true, rows = 5, foot = true } = {}) {
  const g = group(s, x, y, z, ry), bar = M.bar ||= new THREE.MeshPhysicalMaterial({ color: 0xc3c9c7, roughness: 0.7 }), y0 = foot ? 0.07 : 0, B = (bw, bh, by, m) => { mesh(rbox(bw, bh, 0.012, 0.006, 1), m, [-w * 0.41 + bw / 2, y0 + by, 0.036], [0, 0, 0], g).castShadow = false; };
  mesh(rbox(w, h, 0.05, 0.02, 3), M.alu, [0, y0 + h / 2, 0], [0, 0, 0], g); mesh(rbox(w - 0.035, h - 0.035, 0.014, 0.012, 2), M.white, [0, y0 + h / 2, 0.024], [0, 0, 0], g).castShadow = false;
  B(w * 0.5, h * 0.075, h * 0.86, M.graphite); for (let i = 0; i < rows; i++) B(w * [0.82, 0.74, 0.8, 0.52, 0.7][i % 5], h * 0.026, h * (0.7 - i * 0.085), bar);
  if (signed) { mesh(cyl(0.045 * w, 0.045 * w, 0.014, 32), LIT(), [-w * 0.41 + 0.045 * w, y0 + h * 0.13, 0.036], [Math.PI / 2, 0, 0], g).castShadow = false; mesh(rbox(w * 0.42, h * 0.026, 0.012, 0.006, 1), LIT(), [-w * 0.41 + w * 0.36, y0 + h * 0.13, 0.036], [0, 0, 0], g).castShadow = false; }
  if (foot) { mesh(rbox(w, 0.07, 0.3, 0.012), M.graphite, [0, 0.035, 0], [0, 0, 0], g); shade(s, x, z, w + 0.5, 0.9, 0.42); }
  return g;
}
/** A graphite machine with vents and one lit line. */
function machine(s, x, z, ry, { w = 1.05, h = 1.7, d = 0.7, y = 0, vents = 6 } = {}) {
  const g = group(s, x, y, z, ry); mesh(rbox(w + 0.04, 0.05, d + 0.04, 0.01), M.alu, [0, 0.025, 0], [0, 0, 0], g); mesh(rbox(w, h, d, 0.025, 3), M.graphite, [0, 0.05 + h / 2, 0], [0, 0, 0], g); mesh(rbox(w - 0.07, h - 0.07, 0.014, 0.012, 2), M.dark, [0, 0.05 + h / 2, d / 2], [0, 0, 0], g).castShadow = false;
  mesh(rbox(w - 0.2, 0.018, 0.014, 0.005, 1), LIT(), [0, h - 0.18, d / 2 + 0.01], [0, 0, 0], g).castShadow = false; for (let i = 0; i < vents; i++) mesh(rbox(w - 0.2, 0.03, 0.02, 0.008, 1), M.graphite, [0, 0.2 + i * 0.085, d / 2 + 0.008], [0, 0, 0], g).castShadow = false;
  if (!y) shade(s, x, z, w + 0.7, d + 0.6, 0.45); return g;
}
/** A lit line on the floor through [x, z] corners. */
const floorLine = (s, pts, w = 0.045) => { const m = new THREE.MeshBasicMaterial({ color: G }); pts.slice(1).forEach(([x, z], i) => { const [a, b] = pts[i], q = new THREE.Mesh(new THREE.BoxGeometry(Math.hypot(x - a, z - b) + w, 0.008, w), m); q.position.set((x + a) / 2, 0.01, (z + b) / 2); q.rotation.y = -Math.atan2(z - b, x - a); s.add(q); }); };

const COVERS = {
  // Two agents and the signed message between them.
  build(env) { const s = studio(env, { range: 8, wall: WALL() }); machine(s, -2.75, 0, 0.3, { h: 2 }); machine(s, 2.75, 0, -0.3, { h: 2 }); sheet(s, 0, 0.35, 0, { w: 1.75, h: 2.15 }); floorLine(s, [[-2.2, 0.75], [-1, 0.75]]); floorLine(s, [[1, 0.75], [2.2, 0.75]]); return { s, p: [1.5, 2.4, 12], l: [0, 1.12, 0], f: 18.5 }; },
  // Records in order, each tied to the one before.
  proof(env) { const s = studio(env, { range: 9, wall: WALL(18, 4.4, 10) }), N = 6; for (let i = 0; i < N; i++) sheet(s, -4 + i * 1.55, -1.5 + i * 0.52, 0.42, { w: 1.5, h: 1.95 }); for (let i = 0; i < N - 1; i++) for (const y of [0.55, 1.6]) rod([-3.42 + i * 1.55, y, -1.68 + i * 0.52], [-3.1 + i * 1.55, y, -0.78 + i * 0.52], 0.02, 0.02, LIT(), s); return { s, p: [0.6, 2.8, 12.5], l: [0, 0.98, 0], f: 23 }; },
  // A gate on a rail: everyday calls go through, one waits outside.
  controls(env) {
    const s = studio(env, { range: 8, wall: WALL() }), y = 0.75; for (const z of [-0.1, 0.1]) mesh(rbox(11, 0.05, 0.04, 0.008, 1), M.alu, [0, y, z], [0, 0, 0], s); for (const x of [-4, 4]) { mesh(rbox(0.07, y, 0.07, 0.01), M.graphite, [x, y / 2, 0], [0, 0, 0], s); mesh(rbox(0.4, 0.03, 0.4, 0.01), M.graphite, [x, 0.02, 0], [0, 0, 0], s); } shade(s, 0, 0, 11, 1, 0.28);
    for (const x of [-0.95, 0.95]) mesh(rbox(0.42, 2.9, 1.3, 0.03, 3), M.graphite, [x, 1.45, 0], [0, 0, 0], s); mesh(rbox(2.32, 0.42, 1.3, 0.03, 3), M.graphite, [0, 2.9, 0], [0, 0, 0], s); mesh(rbox(1.42, 0.02, 0.02, 0.006, 1), LIT(), [0, 2.68, 0.655], [0, 0, 0], s); for (const x of [-0.735, 0.735]) mesh(rbox(0.02, 1.92, 0.02, 0.006, 1), LIT(), [x, 1.72, 0.655], [0, 0, 0], s); shade(s, 0, 0, 3.6, 2.2, 0.45);
    sheet(s, 2.35, 0, 0.34, { w: 0.95, h: 1.15, y: y + 0.03, foot: false, rows: 3 }); sheet(s, 3.95, 0, 0.34, { w: 0.95, h: 1.15, y: y + 0.03, foot: false, rows: 3 }); sheet(s, -3.7, 0, 0.34, { w: 0.95, h: 1.15, y: y + 0.03, foot: false, rows: 3, signed: false }); const w = sheet(s, -2.2, 0, 0.34, { w: 0.95, h: 1.15, y: y + 0.03, foot: false, rows: 3, signed: false }), am = glow(A, 1.4); mesh(cyl(0.045, 0.045, 0.014, 32), am, [-0.345, 0.15, 0.036], [Math.PI / 2, 0, 0], w); mesh(rbox(0.4, 0.03, 0.012, 0.006, 1), am, [-0.05, 0.15, 0.036], [0, 0, 0], w);
    return { s, p: [2.4, 2.6, 12], l: [0.05, 1.45, 0], f: 22.5 }; },
  // Different parts that fit the same base.
  frameworks(env) {
    const s = studio(env, { range: 8 }), g = group(s, 0, 0, 0, -0.42); mesh(rbox(6.4, 0.3, 3.4, 0.05, 4), M.graphite, [0, 0.15, 0], [0, 0, 0], g); mesh(rbox(6.42, 0.03, 3.42, 0.01), LIT(), [0, 0.15, 0], [0, 0, 0], g); shade(s, 0, 0, 8.4, 5.4, 0.5);
    const at = (i, j) => [-2.3 + i * 1.53, 0.8 - j * 1.55]; for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) mesh(rbox(1.36, 0.05, 1.36, 0.02), M.dark, [at(i, j)[0], 0.31, at(i, j)[1]], [0, 0, 0], g);
    const B = (i, j, geo, m, y) => mesh(geo, m, [at(i, j)[0], y, at(i, j)[1]], [0, 0, 0], g); B(0, 0, rbox(1.1, 0.7, 1.1, 0.05, 4), M.white, 0.69); B(1, 0, cyl(0.54, 0.54, 0.95, 64), M.alu, 0.81); B(2, 0, rbox(1.1, 0.42, 1.1, 0.05, 4), M.pale, 0.55); B(3, 0, new THREE.SphereGeometry(0.54, 64, 40), M.white, 0.87); B(0, 1, cyl(0.54, 0.54, 1.5, 6), M.pale, 1.09); B(1, 1, rbox(1.1, 1.9, 1.1, 0.05, 4), M.white, 1.29); B(3, 1, rbox(1.1, 1.25, 1.1, 0.05, 4), M.graphite, 0.96);
    const up = B(2, 1, rbox(1.1, 1.1, 1.1, 0.05, 4), M.alu, 1.75); up.rotation.y = 0.0; for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) rod([at(2, 1)[0] + x * 0.46, 0.34, at(2, 1)[1] + z * 0.46], [at(2, 1)[0] + x * 0.46, 1.2, at(2, 1)[1] + z * 0.46], 0.012, 0.012, LIT(), g);
    return { s, p: [0, 5.4, 11.5], l: [0, 0.88, 0], f: 21.5 }; },
  // ML-DSA rests on lattices: a regular grid of points in space, with one short path through it.
  quantum(env) {
    const s = studio(env, { range: 8 }), g = group(s, 0, 1.72, 0, -0.55), X = 7, Y = 4, Z = 4, a = 0.92, P = (i, j, k) => [(i - (X - 1) / 2) * a + (j - 1.5) * 0.2, (j - (Y - 1) / 2) * a * 0.95, (k - (Z - 1) / 2) * a], pts = [], bars = []; for (let i = 0; i < X; i++) for (let j = 0; j < Y; j++) for (let k = 0; k < Z; k++) { pts.push(P(i, j, k)); for (const [x, y, z] of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) if (i + x < X && j + y < Y && k + z < Z) bars.push([P(i, j, k), P(i + x, j + y, k + z)]); }
    inst(g, new THREE.SphereGeometry(0.085, 28, 20), M.alu, pts, (o, p) => o.position.set(...p)); inst(g, cyl(0.011, 0.011, 1, 8), M.steel, bars, (o, [p, q]) => { const A0 = V(...p), D = V(...q).sub(A0); o.position.copy(A0).addScaledVector(D, 0.5); o.scale.set(1, D.length(), 1); o.quaternion.setFromUnitVectors(V(0, 1, 0), D.normalize()); });
    const walk = [[1, 0, 3], [2, 1, 3], [3, 1, 2], [4, 2, 3], [5, 3, 3]].map(p => P(...p)); walk.forEach((p, i) => { mesh(new THREE.SphereGeometry(i % 4 ? 0.12 : 0.17, 32, 24), LIT(), p, [0, 0, 0], g); if (i) rod(walk[i - 1], p, 0.03, 0.03, LIT(), g); }); shade(s, 0, 0, 8, 5, 0.4);
    return { s, p: [0.4, 3.6, 12], l: [0, 1.6, 0], f: 20 }; },
  // A card, a reader and coins.
  payments(env) {
    const s = studio(env, { range: 7 }), g = group(s, -0.35, 0, 0.1, 0.3), r = new THREE.Group(); g.add(r); r.rotation.x = -0.5; r.position.set(0, 0.95, 0); mesh(rbox(1.75, 2.75, 0.4, 0.12, 6), M.graphite, [0, 0, 0], [0, 0, 0], r); mesh(rbox(1.45, 0.95, 0.03, 0.04, 3), M.smoke, [0, 0.72, 0.2], [0, 0, 0], r); mesh(rbox(1.0, 0.03, 0.012, 0.006, 1), LIT(), [0, 0.5, 0.222], [0, 0, 0], r); mesh(cyl(0.16, 0.16, 0.012, 40), LIT(), [0, 0.84, 0.222], [Math.PI / 2, 0, 0], r);
    for (let i = 0; i < 12; i++) mesh(rbox(0.36, 0.2, 0.08, 0.035, 4), i === 11 ? LIT() : M.pale, [-0.46 + (i % 3) * 0.46, -0.08 - Math.floor(i / 3) * 0.3, 0.215], [0, 0, 0], r); shade(s, -0.35, 0.1, 3, 3.4, 0.5);
    const c = group(s, 2.2, 0.86, 0.35, -0.35), bar = new THREE.MeshPhysicalMaterial({ color: 0xaab2b0, roughness: 0.5 }); mesh(rbox(2.5, 1.58, 0.045, 0.02, 4), M.graphite, [0, 0, 0], [0, 0, 0], c); mesh(rbox(0.38, 0.29, 0.014, 0.03, 3), M.alu, [-0.84, 0.16, 0.024], [0, 0, 0], c); for (let i = 0; i < 4; i++) mesh(rbox(0.4, 0.05, 0.01, 0.01, 1), bar, [-0.84 + i * 0.54, -0.22, 0.025], [0, 0, 0], c); mesh(rbox(0.8, 0.04, 0.01, 0.01, 1), LIT(), [-0.64, -0.5, 0.025], [0, 0, 0], c); mesh(rbox(2.5, 0.07, 0.3, 0.012), M.alu, [0, -0.825, 0], [0, 0, 0], c); shade(s, 2.2, 0.35, 3, 1, 0.4);
    [[-3.1, 0.5, 9], [-3.75, -0.35, 5], [-2.75, -0.65, 14]].forEach(([x, z, n]) => { for (let i = 0; i < n; i++) { mesh(cyl(0.34, 0.34, 0.075, 48), M.alu, [x + Math.sin(i * 2.1) * 0.015, 0.04 + i * 0.082, z], [0, 0, 0], s); mesh(cyl(0.25, 0.25, 0.08, 48), M.steel, [x + Math.sin(i * 2.1) * 0.015, 0.04 + i * 0.082, z], [0, 0, 0], s); } shade(s, x, z, 1.1, 1, 0.4); });
    return { s, p: [0, 3.0, 11], l: [-0.1, 1.06, 0], f: 21.5 }; },
  // Shelves of binders with one pulled out.
  compliance(env) {
    const s = studio(env, { range: 8 }), tone = [0x4b5355, 0x8d9596, 0xb9bfc0, 0xe2e5e5].map(c => new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.62 })), Z = -1, W = 0.42, R = [[], [], [], []], L = []; let q = 7; const rnd = () => ((q = (q * 16807) % 2147483647) / 2147483647); mesh(rbox(15, 5.4, 0.1, 0.01), M.deep, [0, 2.7, Z - 0.6], [0, 0, 0], s); for (let r = 0; r < 4; r++) mesh(rbox(15, 0.08, 1.15, 0.012), M.pale, [0, 0.04 + r * 1.32, Z], [0, 0, 0], s); for (const x of [-7.4, -3.7, 0, 3.7, 7.4]) mesh(rbox(0.08, 5.4, 1.15, 0.012), M.pale, [x, 2.7, Z], [0, 0, 0], s);
    for (let r = 0; r < 4; r++) for (let b = 0; b < 4; b++) for (let i = 0; i < 8; i++) { if (rnd() > 0.92) continue; const x = -7.4 + b * 3.7 + 0.27 + i * 0.44; if (r === 1 && b === 2 && i === 2) { L.push([x, r]); continue; } R[Math.floor(rnd() * 4)].push([x, r]); }
    R.forEach((l, i) => inst(s, rbox(W, 1.08, 0.86, 0.03, 2), tone[i], l, (o, [x, r]) => o.position.set(x, 0.08 + r * 1.32 + 0.54, Z + 0.02))); const lab = R.flat(); inst(s, rbox(0.24, 0.34, 0.012, 0.005, 1), M.white, lab, (o, [x, r]) => o.position.set(x, 0.08 + r * 1.32 + 0.74, Z + 0.452), false); inst(s, cyl(0.06, 0.06, 0.012, 24).rotateX(Math.PI / 2), M.steel, lab, (o, [x, r]) => o.position.set(x, 0.08 + r * 1.32 + 0.28, Z + 0.452), false);
    const [x, r] = L[0], y = 0.08 + r * 1.32 + 0.54; mesh(rbox(W, 1.08, 0.86, 0.03, 2), M.white, [x, y, Z + 0.62], [0, 0, 0], s); mesh(rbox(0.24, 0.34, 0.012, 0.005, 1), LIT(), [x, y + 0.2, Z + 1.052], [0, 0, 0], s); mesh(cyl(0.06, 0.06, 0.012, 24), M.steel, [x, y - 0.26, Z + 1.052], [Math.PI / 2, 0, 0], s);
    return { s, p: [-2.6, 2.6, 9.5], l: [0.5, 1.98, -0.6], f: 22 }; },
  // A city with one lit route through it.
  industries(env) {
    const s = studio(env, { range: 11, near: 20, far: 46 }), B = [], C = [], W = []; let q = 23; const rnd = () => ((q = (q * 16807) % 2147483647) / 2147483647); for (let i = -8; i <= 8; i++) for (let j = -5; j <= 4; j++) { if (j === 1 && i <= 2 || i === 2 && j <= 1 && j >= -2 || j === -2 && i >= 2) continue; const h = j === 2 ? 0.3 + rnd() * 0.25 : 0.35 + rnd() * 0.75 + (j < -2 ? rnd() * 1.4 : 0), w = 0.78 + rnd() * 0.12, d = 0.78 + rnd() * 0.12; (rnd() > 0.86 ? C : B).push([i * 1.12, h, j * 1.12, w, d]); if (h > 1) W.push([i * 1.12, h, j * 1.12, w, d]); }
    for (const [l, m] of [[B, M.pale], [C, M.graphite]]) inst(s, rbox(1, 1, 1, 0.02, 2), m, l, (o, [x, h, z, w, d]) => { o.position.set(x, h / 2, z); o.scale.set(w, h, d); }); inst(s, rbox(1, 1, 1, 0.04, 1), M.white, W, (o, [x, h, z, w, d]) => { o.position.set(x, h + 0.05, z); o.scale.set(w * 0.55, 0.12, d * 0.55); });
    mesh(new THREE.PlaneGeometry(40, 30), T.dark ? M.dark : M.deep, [0, 0.003, 0], [-Math.PI / 2, 0, 0], s); floorLine(s, [[-10, 1.12], [2.24, 1.12], [2.24, -2.24], [10, -2.24]], 0.14); for (const [x, z] of [[-4.4, 1.12], [2.24, 1.12], [2.24, -2.24]]) { mesh(cyl(0.27, 0.27, 0.06, 40), LIT(), [x, 0.03, z], [0, 0, 0], s); }
    return { s, p: [1.6, 11.5, 11], l: [0.1, 0.2, -0.5], f: 22 }; },
  // A robot arm and a drone.
  robots(env) {
    const s = studio(env, { range: 8, wall: WALL() }), a = buildArm(); put(a.group, s, 1.1, 0, -0.4); a.reach(-1.75, 1.05, 0.95); shade(s, 1.1, -0.4, 2.2, 2.2, 0.55); const c = carton(0.62, 0.42, 0.5); c.position.set(1.1 - 1.75, 0.78, 0.55); c.rotation.y = 0.5; s.add(c); mesh(rbox(1.5, 0.72, 1.1, 0.03), M.pale, [-0.65, 0.36, 0.55], [0, 0, 0], s); shade(s, -0.65, 0.55, 2.2, 1.8, 0.42);
    const d = buildDrone(); put(d.group, s, -2.55, 2.3, 0.3, 0.5, 1.1); d.group.rotation.x = 0.06; shade(s, -2.55, 0.4, 2.4, 1.6, 0.22); const ring = new THREE.Mesh(new THREE.RingGeometry(0.98, 1.03, 96), new THREE.MeshBasicMaterial({ color: G })); ring.rotation.x = -Math.PI / 2; ring.position.set(-2.55, 0.012, 0.4); s.add(ring);
    machine(s, 3.3, 0.3, -0.32, { h: 1.35, w: 0.8, vents: 4 }); return { s, p: [0.4, 2.6, 12], l: [0.3, 1.45, 0], f: 21.5 }; },
  // A row of servers.
  cloud(env) {
    const s = studio(env, { range: 9 }); for (let i = 0; i < 7; i++) { const g = group(s, -4.5 + i * 1.5, 0, 0, 0); mesh(rbox(1.36, 3.2, 1.5, 0.03, 3), M.graphite, [0, 1.6, 0], [0, 0, 0], g); mesh(rbox(1.24, 3.06, 0.02, 0.012, 2), M.dark, [0, 1.6, 0.75], [0, 0, 0], g); for (let k = 0; k < 11; k++) { mesh(rbox(1.12, 0.2, 0.03, 0.012, 2), k % 4 === 2 ? M.steel : M.graphite, [0, 0.27 + k * 0.262, 0.765], [0, 0, 0], g); mesh(rbox((i * 7 + k * 3) % 5 === 0 ? 0.34 : 0.1, 0.022, 0.012, 0.005, 1), LIT(), [-0.44 + ((i * 7 + k * 3) % 5 === 0 ? 0.12 : 0), 0.27 + k * 0.262, 0.785], [0, 0, 0], g); } }
    shade(s, 0, 0.3, 12.5, 3, 0.55); floorLine(s, [[-9, 1.75], [9, 1.75]], 0.05); return { s, p: [6.4, 2.6, 10], l: [0.3, 1.52, 0.2], f: 24 }; },
  // Steps up, the newest one lit.
  releases(env) {
    const s = studio(env, { range: 8, wall: WALL(15, 4.6, 9) }), H = [0.4, 0.75, 1.1, 1.5, 1.95, 2.45]; H.forEach((h, i) => { const x = -3.6 + i * 1.44, last = i === H.length - 1; mesh(rbox(1.36, h, 1.5, 0.03, 3), last ? M.graphite : i % 2 ? M.white : M.pale, [x, h / 2, 0], [0, 0, 0], s); if (last) { mesh(rbox(1.37, 0.03, 1.51, 0.01), LIT(), [x, h - 0.16, 0], [0, 0, 0], s); } }); shade(s, 0, 0.2, 10, 2.6, 0.45);
    const c = carton(0.8, 0.6, 0.7); c.position.set(-3.6 + 5 * 1.44, 2.45, 0); c.rotation.y = 0.35; s.add(c); return { s, p: [-2.4, 3.6, 12], l: [0.15, 1.42, 0], f: 23 }; },
};
export const NAMES = Object.keys(COVERS);
let made;
/** Draws one cover and returns it as a WebP data address. */
export function draw(name, dark, w, h) {
  if (!made) { T.dark = dark; if (dark) { KIT.graphite.color.set(0x99a2a5); KIT.dark.color.set(0x6b7477); M.graphite.color.set(0x697276); } const c = document.createElement("canvas"), r = new THREE.WebGLRenderer({ canvas: c, antialias: true, preserveDrawingBuffer: true }); r.setSize(w, h, false); r.toneMapping = THREE.NeutralToneMapping; r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFShadowMap; made = { c, r, env: studioEnv(r) }; }
  const { s, p, l, f } = COVERS[name](made.env), cam = new THREE.PerspectiveCamera(f, w / h, 0.1, 200); cam.position.set(...p); cam.lookAt(...l); made.r.render(s, cam); return made.c.toDataURL("image/webp", 0.82);
}
