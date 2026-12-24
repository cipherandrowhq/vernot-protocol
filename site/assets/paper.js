// Home page as a paper: highlight the section you are reading in the contents list, close the list
// on phones after a jump, and build the Block V in 3D in the footer band. three.js (MIT, r128,
// assets/three.min.js) loads only when the footer comes near, so it costs nothing above the fold.
(() => {
  "use strict";
  // Sticky header height, for where a jump lands (the header wraps to more rows on narrow screens).
  const head = document.querySelector(".site-head");
  const setHead = () => { if (head) document.documentElement.style.setProperty("--pp-head", head.offsetHeight + "px"); };
  setHead(); addEventListener("resize", setHead); document.fonts?.ready.then(setHead);
  const toc = document.querySelector(".pp-toc");
  if (toc) {
    const links = [...toc.querySelectorAll("a[href^='#']")];
    const secs = links.map(a => document.getElementById(a.getAttribute("href").slice(1))).filter(Boolean);
    const mark = id => links.forEach(a => a.setAttribute("aria-current", a.getAttribute("href") === "#" + id ? "true" : "false"));
    const seen = new Map();
    const io = new IntersectionObserver(es => {
      es.forEach(e => seen.set(e.target.id, e.isIntersecting));
      const cur = secs.find(s => seen.get(s.id));
      if (cur) mark(cur.id);
    }, { rootMargin: "-80px 0px -55% 0px" });
    secs.forEach(s => io.observe(s));
    const det = toc.querySelector("details"), mq = matchMedia("(max-width:1000px)");
    const sum = det && det.querySelector("summary");
    // Desktop: the list is always open, so its summary is not a control (keyboard Enter must not hide it).
    const fit = () => { if (det) det.open = !mq.matches; if (sum) sum.tabIndex = mq.matches ? 0 : -1; };
    fit(); mq.addEventListener?.("change", fit);
    det?.addEventListener("toggle", () => { if (!mq.matches && !det.open) det.open = true; });
    if (secs[0] && !location.hash) mark(secs[0].id);
    // On phones the list sits above the page: close it first, then scroll, or the jump overshoots by its height.
    toc.addEventListener("click", e => {
      const a = e.target.closest("a"); if (!a || !mq.matches || !det || !det.open) return;
      const target = document.getElementById(a.getAttribute("href").slice(1)); if (!target) return;
      e.preventDefault(); det.open = false;
      requestAnimationFrame(() => { target.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); history.pushState(null, "", a.getAttribute("href")); });
    });
  }

  // Folds ([data-fold] details): open in the HTML, so no-JS readers and wide screens see everything.
  // Below 900px they close, so a phone reads headlines first and opens what it wants. On wide screens
  // the summary is not a control. A link or find-in-page into a closed fold opens it.
  // The home page's "Read more" folds are data-shut (content/fold.mjs): closed at every width until opened.
  const folds = [...document.querySelectorAll("details[data-fold]:not([data-shut])")];
  if (folds.length) {
    const fmq = matchMedia("(max-width:900px)");
    const set = () => folds.forEach(d => { d.open = !fmq.matches; const s = d.querySelector(":scope>summary"); if (s) s.tabIndex = fmq.matches ? 0 : -1; });
    set(); fmq.addEventListener?.("change", set);
    folds.forEach(d => d.addEventListener("toggle", () => { if (!fmq.matches && !d.open) d.open = true; }));
  }
  const reveal = () => { const t = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1))); const d = t && t.closest("details[data-fold]"); if (d && !d.open) { d.open = true; t.scrollIntoView(); } };
  reveal(); addEventListener("hashchange", reveal);

  // A link to an answer lands just under the header: folds and fonts change the page after the browser's
  // own jump, so line it up again once they have settled (unless the reader has scrolled since).
  const target = () => location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
  if (target()) {
    let moved = false; const mark = () => { moved = true; };
    ["wheel", "touchstart", "keydown"].forEach(t => addEventListener(t, mark, { once: true, passive: true }));
    const align = () => { const t = target(); if (t && !moved) t.scrollIntoView({ behavior: "instant", block: "start" }); };
    requestAnimationFrame(align); addEventListener("load", () => { align(); setTimeout(align, 400); }); document.fonts?.ready.then(align);
  }

  // Code that scrolls sideways shows a faded edge until it is scrolled to the end.
  const pres = [...document.querySelectorAll("main pre")];
  const edge = (e) => e.classList.toggle("x-more", e.scrollWidth - e.clientWidth - e.scrollLeft > 2);
  pres.forEach(e => { edge(e); e.addEventListener("scroll", () => edge(e), { passive: true }); });
  addEventListener("resize", () => pres.forEach(edge), { passive: true });

  const foot = document.querySelector(".vfoot"), cv = foot && foot.querySelector(".vf-stage");
  if (!foot || !cv) return;
  // Probe on a throwaway canvas, so three.js still creates the stage's context with its own settings.
  const glOk = () => { try { const t = document.createElement("canvas"); return !!(window.WebGLRenderingContext && (t.getContext("webgl") || t.getContext("experimental-webgl"))); } catch { return false; } };
  // Data saver: keep the still V and skip the 150 kB three.js download.
  const lean = navigator.connection?.saveData === true;
  const load = () => new Promise((res, rej) => {
    if (window.THREE) return res();
    const src = (document.querySelector('script[src*="/paper.js"], script[src^="paper.js"], script[src*="assets/paper.js"]')?.src || "assets/paper.js").replace(/paper\.js(\?.*)?$/, "three.min.js");
    const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s);
  });
  const near = new IntersectionObserver(es => {
    if (!es.some(e => e.isIntersecting)) return;
    near.disconnect();
    if (lean || !glOk()) return;
    load().then(build).catch(() => {});
  }, { rootMargin: "200px 0px" });
  near.observe(foot);

  function build() {
    const T = window.THREE;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const css = getComputedStyle(foot);
    const R = new T.WebGLRenderer({ canvas: cv, antialias: true, alpha: false });
    // If the GPU drops the context, show the still V again.
    cv.addEventListener("webglcontextlost", e => { e.preventDefault(); foot.classList.remove("gl"); onscreen = false; });
    R.setPixelRatio(Math.min(2, devicePixelRatio || 1));
    R.shadowMap.enabled = true; R.shadowMap.type = T.PCFSoftShadowMap;
    const S = new T.Scene();
    const cam = new T.PerspectiveCamera(30, 1, .1, 100); cam.position.set(0, 0, 22);
    S.add(new T.HemisphereLight(0xffffff, 0xd9d9d2, .75));
    const key = new T.DirectionalLight(0xffffff, .85); key.position.set(-5, 7, 12); key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024); key.shadow.radius = 6;
    Object.assign(key.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: 1, far: 40 }); S.add(key);
    // a wall behind the V that only shows its soft shadow
    const wallM = new T.ShadowMaterial({ opacity: .12 });
    const wall = new T.Mesh(new T.PlaneGeometry(60, 40), wallM); wall.position.z = -1.2; wall.receiveShadow = true; S.add(wall);
    const sh = new T.Shape(), h = .5, r = .25;
    sh.moveTo(-h + r, -h); sh.lineTo(h - r, -h); sh.quadraticCurveTo(h, -h, h, -h + r); sh.lineTo(h, h - r); sh.quadraticCurveTo(h, h, h - r, h);
    sh.lineTo(-h + r, h); sh.quadraticCurveTo(-h, h, -h, h - r); sh.lineTo(-h, -h + r); sh.quadraticCurveTo(-h, -h, -h + r, -h);
    const geo = new T.ExtrudeGeometry(sh, { depth: .6, bevelEnabled: true, bevelThickness: .07, bevelSize: .06, bevelSegments: 4, curveSegments: 10 }); geo.center();
    const inkM = new T.MeshStandardMaterial({ metalness: .1, roughness: .45 });
    const paint = () => { // follow the page's light or dark theme
      const c = getComputedStyle(foot), dark = matchMedia("(prefers-color-scheme: dark)").matches && document.documentElement.dataset.theme !== "light" || document.documentElement.dataset.theme === "dark";
      R.setClearColor(new T.Color(c.backgroundColor || "#f6f7f8"), 1);
      inkM.color.set(dark ? 0xe6e6e8 : 0x1c1c1c); wallM.opacity = dark ? .3 : .12;
    };
    paint();
    // the nine blocks of the Block V: top four ink, bottom five green, stacked from the tip upward
    const cells = [[0, 0, 1], [4, 0, 1], [0, 1, 1], [4, 1, 1], [1, 2, 0], [3, 2, 0], [1, 3, 0], [3, 3, 0], [2, 4, 0]];
    const order = [8, 6, 7, 4, 5, 2, 3, 0, 1];
    const g = new T.Group(); S.add(g);
    const blocks = cells.map(([cx, cy, ink], i) => {
      const m = new T.Mesh(geo, ink ? inkM : new T.MeshStandardMaterial({ color: 0x087f5b, metalness: .05, roughness: .38, emissive: 0x34d399, emissiveIntensity: 0 }));
      m.castShadow = true; g.add(m);
      return { m, ink, home: new T.Vector3((cx - 2) * 1.12, (2 - cy) * 1.12, 0), delay: order.indexOf(i) * .11, lift: 0 };
    });
    const rtl = getComputedStyle(foot).direction === "rtl";
    let narrow = false;
    const size = () => { const W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) return; R.setSize(W, H, false); cam.aspect = W / H; cam.updateProjectionMatrix(); narrow = innerWidth <= 880; };
    addEventListener("resize", size); size();
    const clamp = v => Math.max(0, Math.min(1, v));
    const bounce = x => { const n = 7.5625, d = 2.75; if (x < 1 / d) return n * x * x; if (x < 2 / d) return n * (x -= 1.5 / d) * x + .75; if (x < 2.5 / d) return n * (x -= 2.25 / d) * x + .9375; return n * (x -= 2.625 / d) * x + .984375; };
    // pointer: tilt the V a little and lift the block under the cursor
    const ray = new T.Raycaster(), ptr = new T.Vector2(9, 9); let tx = 0, ty = 0, mx = 0, my = 0;
    foot.addEventListener("pointermove", e => { const b = cv.getBoundingClientRect(); ptr.set((e.clientX - b.left) / b.width * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1); tx = ptr.x; ty = ptr.y; });
    let hover = false;
    foot.addEventListener("pointerenter", () => { hover = true; if (reduce && onscreen && !raf) raf = requestAnimationFrame(frame); });
    foot.addEventListener("pointerleave", () => { ptr.set(9, 9); tx = 0; ty = 0; hover = false; });
    let onscreen = false, raf = 0, start = 0;
    new IntersectionObserver(es => {
      const was = onscreen; onscreen = es[0].isIntersecting;
      if (onscreen && !was) { start = performance.now(); still = 0; size(); paint(); if (!raf) raf = requestAnimationFrame(frame); } // replay the build each time the band comes back
    }, { threshold: .2 }).observe(foot);
    document.addEventListener("visibilitychange", () => { if (!document.hidden && onscreen && !raf) raf = requestAnimationFrame(frame); });
    let still = 0;
    function frame(now) {
      if (!onscreen || document.hidden) { raf = 0; return; }
      // Reduced motion: nothing moves, so draw a few frames (fonts, size) and stop until the band comes back.
      if (reduce && ++still > 3 && !hover) { raf = 0; return; }
      raf = requestAnimationFrame(frame);
      const t = (now - start) / 1000;
      ray.setFromCamera(ptr, cam);
      const hit = ray.intersectObjects(blocks.map(b => b.m))[0];
      for (const k of blocks) {
        // 1) build: each block drops in, from the tip of the V upward, and lands with a bounce
        const q = reduce ? 1 : clamp((t - .15 - k.delay) / .75), y = reduce ? 0 : (1 - bounce(q)) * 9;
        // 2) once built, a press wave runs up the V every 3.2 s, like a seal coming down
        const built = t - 1.4 - .88, ph = built > 0 && !reduce ? (built - k.delay * .9) % 3.2 : -1;
        const press = ph > 0 && ph < .45 ? Math.sin(ph / .45 * Math.PI) : 0;
        k.lift += ((hit && hit.object === k.m ? 1 : 0) - k.lift) * .15;
        k.m.position.set(k.home.x, k.home.y + y + k.lift * .12, -press * .35 + k.lift * .6);
        k.m.rotation.set(0, 0, reduce ? 0 : (1 - q) * (k.delay * 3 - 1.2) * .6);
        k.m.scale.set(1, 1, 1 - press * .12);
        if (!k.ink) k.m.material.emissiveIntensity = press * .35 + k.lift * .15;
      }
      cv.style.cursor = hit ? "pointer" : "default";
      mx += (tx - mx) * .06; my += (ty - my) * .06;
      g.rotation.y = reduce ? -.3 : -.3 + mx * .25; g.rotation.x = reduce ? .08 : .08 - my * .12;
      const off = 4.2 * Math.min(1, cam.aspect / 2.4); g.position.set(narrow ? 0 : (rtl ? -off : off), narrow ? .6 : 0, 0);
      R.render(S, cam);
      foot.classList.add("gl"); // show the 3D V only once a frame has drawn; the still V stays until then
    }
  }
})();
