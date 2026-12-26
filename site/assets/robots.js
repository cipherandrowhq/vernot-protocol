// Robots page: our own 3D replay of the recorded Webots run. It loads only when asked, and only from this site
// (scene, motion and textures are the Webots web export, Apache 2.0). The commands come from the results table.
(() => {
  const btn = document.getElementById("robo-3d"), stage = document.getElementById("robo-stage"), table = document.getElementById("robo-runs");
  if (!btn || !stage || !table) return;
  const START = 2, STARTS = [4, 7.95, 12, 16, 20, 23.9]; // seconds into the recording when each table row begins
  const runs = [...table.tBodies[0].rows].map((r, i) => ({ t: STARTS[i], what: r.cells[0].textContent, res: r.cells[1].textContent, no: !!r.cells[1].querySelector("code") }));
  const label = btn.textContent;

  btn.addEventListener("click", async () => {
    btn.disabled = true; btn.textContent = "Loading the 3D replay…";
    try {
      if (!window.THREE) await new Promise((ok, no) => {
        const s = document.createElement("script"); s.src = "/assets/three.min.js"; s.onload = ok; s.onerror = no; document.head.append(s);
      });
      const [scene, motion] = await Promise.all([btn.dataset.scene, btn.dataset.animation].map((u) => fetch(u).then((r) => { if (!r.ok) throw new Error(u); return r; })));
      const xml = new DOMParser().parseFromString(await scene.text(), "text/xml"), anim = await motion.json();
      const box = document.createElement("div"); box.className = "robo-view";
      const run = mount(box, xml, anim); // throws where WebGL is off, and the video stays
      const video = document.getElementById("robo-video"); video?.pause();
      stage.replaceChildren(box); stage.classList.add("is-3d");
      btn.closest(".robo-bar").hidden = true;
      run();
    } catch (e) {
      btn.disabled = false; btn.textContent = label;
      const note = btn.nextElementSibling; if (note) note.textContent = "This browser can't show 3D. The video above has the same run.";
    }
  });

  const nums = (s, d) => (s ? s.trim().split(/[\s,]+/).map(Number) : d);

  function build(xml) {
    const T = window.THREE, byId = {}, nodes = {}, loader = new T.TextureLoader(), tex = {}, mats = {};
    for (const n of xml.querySelectorAll("[id]")) byId[n.getAttribute("id")] = n;
    const real = (n) => (n && n.hasAttribute("USE") ? byId["n" + n.getAttribute("USE").replace(/^n/, "")] : n);
    const kid = (n, tag) => real([...n.children].find((c) => c.tagName === tag));
    const place = (o, n) => {
      const t = nums(n.getAttribute("translation"), [0, 0, 0]), r = nums(n.getAttribute("rotation"), [0, 0, 1, 0]), s = nums(n.getAttribute("scale"), [1, 1, 1]);
      o.position.set(...t); o.quaternion.setFromAxisAngle(new T.Vector3(r[0], r[1], r[2]).normalize(), r[3]); o.scale.set(...s);
    };
    const material = (shape) => {
      const a = kid(shape, "PBRAppearance"); if (!a) return new T.MeshStandardMaterial({ color: 0x222222 });
      const key = a.getAttribute("id"); if (mats[key]) return mats[key];
      const c = nums(a.getAttribute("baseColor"), [1, 1, 1]), img = [...a.children].find((x) => x.getAttribute("role") === "baseColorMap"), hide = +(a.getAttribute("transparency") || 0);
      // No environment map here, so full metal would draw black.
      const m = new T.MeshStandardMaterial({ color: new T.Color(...c).convertSRGBToLinear(), roughness: Math.max(0.35, +(a.getAttribute("roughness") || 0)), metalness: Math.min(0.25, +(a.getAttribute("metalness") || 1)), side: T.DoubleSide });
      if (hide) { m.transparent = true; m.opacity = 1 - hide; }
      if (img) {
        const name = img.getAttribute("url").replace(/["']/g, "").split("/").pop().replace(/\.\w+$/, ""), tt = kid(a, "TextureTransform"), k = name + (tt ? tt.getAttribute("rotation") + tt.getAttribute("scale") : "");
        m.map = tex[k] ||= loader.load("/assets/robots/tex/" + name + ".webp", () => build.draw?.());
        m.map.encoding = T.sRGBEncoding; m.map.wrapS = m.map.wrapT = T.RepeatWrapping; m.map.anisotropy = 8;
        if (tt) { m.map.rotation = +(tt.getAttribute("rotation") || 0); m.map.repeat.set(...nums(tt.getAttribute("scale"), [1, 1])); }
        if (/logo/.test(name)) m.alphaTest = 0.3;
      }
      return (mats[key] = m);
    };
    const faces = (n) => {
      const p = nums(kid(n, "Coordinate").getAttribute("point")), tc = kid(n, "TextureCoordinate"), uv = tc && nums(tc.getAttribute("point")), ci = nums(n.getAttribute("coordIndex")), ti = nums(n.getAttribute("texCoordIndex"), ci), flip = n.getAttribute("ccw") === "FALSE", crease = Math.cos(+(n.getAttribute("creaseAngle") || 0) + 1e-3);
      const pos = [], uvs = [], ids = []; let poly = [];
      const close = () => { for (let i = 1; i + 1 < poly.length; i++) for (const j of flip ? [0, i + 1, i] : [0, i, i + 1]) { const v = ci[poly[j]] * 3; ids.push(p[v] + "," + p[v + 1] + "," + p[v + 2]); pos.push(p[v], p[v + 1], p[v + 2]); if (uv) { const u = ti[poly[j]] * 2; uvs.push(uv[u], uv[u + 1]); } } poly = []; };
      ci.forEach((v, i) => (v < 0 ? close() : poly.push(i))); close();
      const g = new T.BufferGeometry(); g.setAttribute("position", new T.Float32BufferAttribute(pos, 3)); if (uv) g.setAttribute("uv", new T.Float32BufferAttribute(uvs, 2));
      g.computeVertexNormals();
      const N = g.attributes.normal, at = {}; ids.forEach((k, i) => (at[k] ||= []).push(i));
      const flat = N.array.slice();
      ids.forEach((k, i) => {
        let x = 0, y = 0, z = 0; const a = i * 3;
        for (const j of at[k]) { const b = j * 3; if (flat[a] * flat[b] + flat[a + 1] * flat[b + 1] + flat[a + 2] * flat[b + 2] >= crease) { x += flat[b]; y += flat[b + 1]; z += flat[b + 2]; } }
        const l = Math.hypot(x, y, z) || 1; N.setXYZ(i, x / l, y / l, z / l);
      });
      return g;
    };
    const shape = (n) => {
      let g = null, f;
      if ((f = kid(n, "Box"))) g = new T.BoxGeometry(...nums(f.getAttribute("size"), [0.1, 0.1, 0.1]));
      else if ((f = kid(n, "Cylinder"))) { const r = +(f.getAttribute("radius") || 0.05); g = new T.CylinderGeometry(r, r, +(f.getAttribute("height") || 0.1), Math.max(12, +(f.getAttribute("subdivision") || 24)), 1, f.getAttribute("top") === "FALSE"); g.rotateX(Math.PI / 2); }
      else if ((f = kid(n, "Sphere"))) g = new T.SphereGeometry(+(f.getAttribute("radius") || 0.05), 16, 12);
      else if ((f = kid(n, "IndexedFaceSet"))) g = faces(f);
      if (!g) return null;
      const m = new T.Mesh(g, material(n)); m.castShadow = m.receiveShadow = true; return m;
    };
    const walk = (n, parent) => {
      if (n.getAttribute("role") === "boundingObject") return;
      const src = real(n); if (!src) return;
      if (src.tagName === "Shape") { const m = shape(src); if (m) parent.add(m); return; }
      if (!/^(Solid|Robot|Pose|Transform|Group|LED|Camera|DistanceSensor)$/.test(src.tagName)) return;
      const o = new T.Group(); place(o, src); parent.add(o);
      const id = n.getAttribute("id"); if (id) nodes[id.slice(1)] = o;
      for (const c of src.children) walk(c, o);
    };
    const root = new T.Group(); for (const c of xml.querySelector("Scene").children) walk(c, root);
    return { root, nodes };
  }

  function mount(box, xml, anim) {
    const T = window.THREE, still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.innerHTML = `<canvas tabindex="0" role="img" aria-label="3D replay of the robot. Drag or use the arrow keys to look around."></canvas>
<div class="robo-cap" aria-live="polite"><span></span><b></b></div>
<div class="robo-ctl"><button type="button" class="robo-play"></button><input type="range" aria-label="Time in the replay" step="0.02"><button type="button" class="robo-zoom" aria-label="Zoom out">−</button><button type="button" class="robo-zoom" aria-label="Zoom in">+</button></div><div class="robo-jump" role="group" aria-label="Jump to a command"></div>`;
    const cv = box.querySelector("canvas"), cap = box.querySelector(".robo-cap"), play = box.querySelector(".robo-play"), bar = box.querySelector("input"), jump = box.querySelector(".robo-jump");
    const gl = new T.WebGLRenderer({ canvas: cv, antialias: true });
    gl.outputEncoding = T.sRGBEncoding; gl.shadowMap.enabled = true; gl.shadowMap.type = T.PCFSoftShadowMap;
    const sc = new T.Scene(); sc.background = new T.Color(0x14181d);
    sc.add(new T.HemisphereLight(0xffffff, 0x8a7f74, 0.62));
    const sun = new T.DirectionalLight(0xfff4e6, 0.9); sun.position.set(-0.8, 0.9, 1.6); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.002;
    Object.assign(sun.shadow.camera, { left: -1.2, right: 1.2, top: 1.2, bottom: -1.2, near: 0.1, far: 4 }); sc.add(sun);
    const { root, nodes } = build(xml); sc.add(root);

    // Only three things move: the robot and its two wheels. Keep a list of their recorded poses.
    const tracks = {}, end = anim.frames[anim.frames.length - 1].time / 1000;
    for (const f of anim.frames) for (const u of f.updates) {
      if (!nodes[u.id]) continue;
      const r = nums(u.rotation, [0, 0, 1, 0]), q = new T.Quaternion().setFromAxisAngle(new T.Vector3(r[0], r[1], r[2]).normalize(), r[3]);
      (tracks[u.id] ||= []).push({ t: f.time / 1000, p: new T.Vector3(...nums(u.translation, [0, 0, 0])), q });
    }
    const robot = nodes[Object.keys(tracks).find((id) => xml.querySelector(`Robot[id="n${id}"]`))];
    if (!robot) throw new Error("no robot");
    const pose = (t) => {
      for (const id in tracks) {
        const k = tracks[id]; let i = k.length - 1; while (i > 0 && k[i].t > t) i--;
        const a = k[i], b = k[i + 1], mix = b && b.t - a.t < 0.1 ? Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t || 1))) : 0;
        nodes[id].position.copy(a.p); nodes[id].quaternion.copy(a.q); if (mix) { nodes[id].position.lerp(b.p, mix); nodes[id].quaternion.slerp(b.q, mix); }
      }
    };

    const cam = new T.PerspectiveCamera(38, 1.6, 0.02, 10); cam.up.set(0, 0, 1);
    let yaw = -2.1, tilt = 0.62, dist = 0.62, t = START, on = false, last = 0, raf = 0, now = -2;
    const aim = new T.Vector3();
    const look = (snap) => {
      const to = robot.position; if (snap) aim.copy(to); else aim.lerp(to, 0.08);
      cam.position.set(aim.x + Math.cos(yaw) * Math.cos(tilt) * dist, aim.y + Math.sin(yaw) * Math.cos(tilt) * dist, 0.02 + Math.sin(tilt) * dist);
      cam.lookAt(aim.x, aim.y, 0.03);
    };
    const show = () => {
      const i = runs.reduce((a, r, k) => (t >= r.t - 0.01 ? k : a), -1), r = runs[i];
      if (i !== now) {
        now = i; cap.firstChild.textContent = r ? r.what : "The operator's robot, waiting for an order"; cap.lastChild.textContent = r ? r.res : ""; cap.dataset.no = r ? r.no : "";
        [...jump.children].forEach((b, k) => b.setAttribute("aria-pressed", k === i));
      }
      if (document.activeElement !== bar || on) bar.value = t;
      bar.setAttribute("aria-valuetext", `${Math.round(t - START)} of ${Math.round(end - START)} seconds`);
      play.textContent = on ? "Pause" : t >= end ? "Play again" : "Play";
    };
    const draw = (snap) => { pose(t); look(snap); show(); gl.render(sc, cam); };
    const loop = (ts) => {
      raf = 0; const dt = Math.min(0.05, (ts - last) / 1000 || 0); last = ts;
      if (on) { t = Math.min(end, t + dt); if (t >= end) on = false; }
      draw(); if (on || aim.distanceTo(robot.position) > 0.001) raf = requestAnimationFrame(loop);
    };
    const kick = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(loop); } };
    build.draw = () => { if (!raf) draw(); };
    const go = (to, run) => { t = Math.max(START, Math.min(end, to)); on = run; kick(); };
    const size = () => { const w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return; gl.setPixelRatio(Math.min(2, devicePixelRatio || 1)); gl.setSize(w, h, false); cam.aspect = w / h; cam.fov = w < 520 ? 48 : 38; cam.updateProjectionMatrix(); draw(); };

    bar.min = START; bar.max = end; bar.value = START;
    runs.forEach((r) => { const b = document.createElement("button"); b.type = "button"; b.textContent = r.what; b.dataset.no = r.no; b.onclick = () => go(r.t, true); jump.append(b); });
    play.onclick = () => (on ? ((on = false), show()) : go(t >= end ? START : t, true));
    bar.oninput = () => go(+bar.value, false);
    const zoom = (k) => { dist = Math.max(0.25, Math.min(1.5, dist * k)); kick(); };
    const [out, inn] = box.querySelectorAll(".robo-zoom"); out.onclick = () => zoom(1.25); inn.onclick = () => zoom(0.8);
    const turn = (dx, dy) => { yaw -= dx; tilt = Math.max(0.12, Math.min(1.45, tilt + dy)); kick(); };
    const held = new Map(); let gap = 0;
    cv.addEventListener("pointerdown", (e) => { held.set(e.pointerId, [e.clientX, e.clientY]); cv.setPointerCapture(e.pointerId); gap = 0; });
    cv.addEventListener("pointermove", (e) => {
      const p = held.get(e.pointerId); if (!p) return;
      const dx = e.clientX - p[0], dy = e.clientY - p[1]; held.set(e.pointerId, [e.clientX, e.clientY]);
      if (held.size === 2) { const [a, b] = [...held.values()], g = Math.hypot(a[0] - b[0], a[1] - b[1]); if (gap) zoom(gap / g); gap = g; } else turn(dx * 0.007, dy * 0.006);
    });
    for (const n of ["pointerup", "pointercancel"]) cv.addEventListener(n, (e) => { held.delete(e.pointerId); gap = 0; });
    cv.addEventListener("keydown", (e) => { const k = { ArrowLeft: [-0.12, 0], ArrowRight: [0.12, 0], ArrowUp: [0, 0.1], ArrowDown: [0, -0.1] }[e.key]; if (k) { e.preventDefault(); turn(...k); } });
    document.addEventListener("visibilitychange", () => { if (document.hidden && on) { on = false; show(); } });
    return () => { pose(t); look(true); new ResizeObserver(size).observe(cv); size(); cv.focus({ preventScroll: true }); if (!still) go(START, true); };
  }
})();
