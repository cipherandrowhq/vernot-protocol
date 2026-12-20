// VERNOT flow: a calm system map plus a step log that lights up as a run plays.
// Shared by the Cloud dashboard (real test runs, gateway self check) and the sites (simulated demo).
// It draws only what it is told: callers decide what really happened and pass the result in.
//
//   const f = VernotFlow.mount(el, { label, nodes, edges });
//   nodes: [{ id, title, sub, icon, state: "on"|"idle"|"off"|"warn", at: [col,row], atPhone: [col,row], href, label }]
//   edges: [{ id, from, to, label, short, dashed, wide }]   short: label for a narrow side to side gap   wide: drawn only when the map is wider than 620px
//   f.node(id, patch)                       update a node (title, sub, state; avatars: [names] shows name badges instead of the icon)
//   await f.travel(edgeId, { tag, tone })   move a packet along an edge; tone "sign" | "bad" | "hold"; reverse: true
//   f.flash(nodeId, tone)                   ring a node once
//   f.step(id, { state, title, detail, ms, fix, link })   add or update a step row
//      word: overrides the badge text (for example "Paused"); `backticks` in detail show as code
//      state: "wait" | "run" | "pass" | "refused" (refused as it should be) | "held" | "fail" | "warn" | "skip" | "sample"
//   f.clear()  f.destroy()
//   await VernotFlow.play(f, script)        scripted run for simulated site demos (see play below)
//   VernotFlow.checklist(el, rowsOrDoctorJson, { title, onRerun })  the same rows on their own (gateway self check)
// Reduced motion: packets arrive at once and nothing pulses.
(() => {
  const NS = "http://www.w3.org/2000/svg";
  const ICON = {
    agent: '<rect x="5" y="7" width="14" height="11" rx="3"/><path d="M12 7V4M9 12h.01M15 12h.01M9.5 15h5"/>',
    gateway: '<path d="M4 12h16M12 4v16"/><rect x="7" y="7" width="10" height="10" rx="2.5"/>',
    sidecar: '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M9.5 12h5"/>',
    person: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/>',
    peer: '<rect x="3" y="6" width="8" height="12" rx="2"/><rect x="13" y="6" width="8" height="12" rx="2"/><path d="M11 12h2"/>',
    cloud: '<path d="M7 18h10a4 4 0 0 0 .6-8A6 6 0 0 0 6.2 9.4 4.3 4.3 0 0 0 7 18z"/>',
    log: '<path d="M6 4h12v16H6z"/><path d="M9 8h6M9 12h6M9 16h4"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    code: '<path d="M9 8l-4 4 4 4M15 8l4 4-4 4"/>',
    key: '<circle cx="8" cy="14" r="4"/><path d="M11 11l8-8M16 6l2 2"/>',
  };
  const STATE_WORD = { pass: "", refused: "", held: "Held", fail: "Failed", warn: "Check", skip: "Not run", sample: "Sample", run: "Running", wait: "Waiting" };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const icon = (k) => `<svg class="vf-ic" viewBox="0 0 24 24" aria-hidden="true">${ICON[k] ?? ICON.agent}</svg>`;
  // Name badges (initials + a color picked from the name), used in place of an icon when a node lists avatars.
  const AV_TONES = ["#0f7a5a", "#3b5bab", "#b4682a", "#7a4a8c", "#2a7f8f", "#9a3f3f"];
  const hashName = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  const initials = (s) => { const w = String(s).replace(/[^A-Za-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean); return !w.length ? "?" : (w.length > 1 ? w[0][0] + w[1][0] : w[0].slice(0, 2)).toUpperCase(); };
  const badges = (names) => names.slice(0, 2).map((x) => `<span class="vf-av" style="--av:${AV_TONES[hashName(x) % AV_TONES.length]}">${esc(initials(x))}</span>`).join("");
  const mark = (state) => state === "run" ? '<i class="vf-spin" aria-hidden="true"></i>'
    : `<svg class="vf-mk" viewBox="0 0 16 16" aria-hidden="true">${{ pass: '<path d="M4 8.5l2.6 2.5L12 5.5"/>', refused: '<path d="M8 2.5l4.5 1.8v3c0 2.8-1.9 4.9-4.5 6.2C5.4 12.2 3.5 10.1 3.5 7.3v-3z"/><path d="M6 8l1.4 1.4L10.2 6.6"/>', fail: '<path d="M8 4.5v4.5M8 11.5v.01"/>', warn: '<path d="M8 4.5v4.5M8 11.5v.01"/>', held: '<path d="M6 5v6M10 5v6"/>', sample: '<circle cx="8" cy="8" r="1.4"/>', skip: '<path d="M5 8h6"/>' }[state] ?? ""}</svg>`;

  function stepRow(id, s) {
    const li = document.createElement("li");
    li.dataset.id = id;
    paintRow(li, s);
    // A row fades in once, when it is first added (not when its state changes or a class comes off).
    if (!reduced() && li.animate) li.animate([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 300, easing: "ease-out" });
    return li;
  }
  function paintRow(li, s) {
    li.className = `vf-step is-${s.state || "wait"}`;
    const fix = s.fix ? `<div class="vf-fix"><code>${esc(s.fix)}</code><button type="button" class="vf-copy" data-copy="${esc(s.fix)}">Copy</button></div>` : "";
    const link = s.link ? `<a class="vf-link" href="${esc(s.link.href)}"${/^https?:/.test(s.link.href) ? ' target="_blank" rel="noopener"' : ""}${s.link.go ? ` data-go="${esc(s.link.go)}"` : ""}>${esc(s.link.text)}</a>` : "";
    li.innerHTML = `<span class="vf-dot">${mark(s.state)}</span><div class="vf-body"><p class="vf-t"><b>${esc(s.title)}</b>${s.state && s.state !== "wait" && (s.state !== "run" || s.word) && (s.word ?? STATE_WORD[s.state]) ? `<span class="vf-word">${esc(s.word ?? STATE_WORD[s.state] ?? "")}</span>` : ""}${s.ms != null ? `<span class="vf-ms">${s.ms < 1 ? "&lt;1" : Math.round(s.ms)} ms</span>` : ""}</p>${s.detail || link ? `<p class="vf-d">${esc(s.detail).replace(/`([^`]+)`/g, '<code class="vf-code">$1</code>')}${link ? ` ${link}` : ""}</p>` : ""}${fix}</div>`;
    li.querySelector(".vf-copy")?.addEventListener("click", (e) => {
      const b = e.currentTarget;
      navigator.clipboard?.writeText(b.dataset.copy).then(() => { b.textContent = "Copied"; setTimeout(() => { b.textContent = "Copy"; }, 1600); }, () => { b.textContent = "Select and copy"; });
    });
  }

  function mount(el, spec) {
    const nodes = new Map(), edges = new Map(), rows = new Map();
    let frozen = false;
    el.classList.add("vf");
    el.innerHTML = `<div class="vf-map" role="group" aria-label="${esc(spec.label || "System map")}"><svg class="vf-wires" aria-hidden="true"></svg></div>${spec.legend === false ? "" : `<p class="vf-legend" aria-hidden="true"></p>`}<ol class="vf-log" aria-live="polite"></ol>`;
    const map = el.querySelector(".vf-map"), svg = el.querySelector(".vf-wires"), log = el.querySelector(".vf-log");
    const cols = Math.max(...spec.nodes.map((n) => n.at[0])), phoneCols = Math.max(...spec.nodes.map((n) => (n.atPhone ?? n.at)[0]));
    map.style.setProperty("--vf-cols", cols);
    map.style.setProperty("--vf-pcols", phoneCols);

    for (const n of spec.nodes) {
      const tag = n.href ? "a" : "div";
      const d = document.createElement(tag);
      if (n.href) { d.href = n.href; if (n.go) d.dataset.go = n.go; }
      d.className = "vf-node";
      d.style.setProperty("--c", n.at[0]); d.style.setProperty("--r", n.at[1]);
      d.style.setProperty("--pc", (n.atPhone ?? n.at)[0]); d.style.setProperty("--pr", (n.atPhone ?? n.at)[1]);
      map.appendChild(d);
      nodes.set(n.id, { el: d, spec: { ...n } });
      paintNode(n.id);
    }
    paintLegend();
    for (const e of spec.edges) {
      const p = document.createElementNS(NS, "path");
      p.setAttribute("class", `vf-wire${e.dashed ? " dashed" : ""}`);
      svg.appendChild(p);
      const lab = e.label ? Object.assign(document.createElement("span"), { className: "vf-elab", textContent: e.label }) : null;
      if (lab) map.appendChild(lab);
      edges.set(e.id, { spec: e, path: p, lab });
    }

    // The legend lists only the states the map shows right now.
    function paintLegend() {
      const lg = el.querySelector(".vf-legend");
      if (!lg || frozen) return;
      const seen = new Set([...nodes.values()].map((n) => n.spec.state || "idle"));
      lg.innerHTML = [["on", "", "Active"], ["idle", "idle", "Ready"], ["warn", "warn", "Needs attention"], ["off", "off", "Not set up"]]
        .filter(([k]) => seen.has(k)).map(([, c, t]) => `<span><i${c ? ` class="${c}"` : ""}></i>${t}</span>`).join("");
    }
    function paintNode(id) {
      const { el: d, spec: n } = nodes.get(id);
      d.dataset.state = n.state || "idle";
      d.setAttribute("aria-label", `${n.label ?? n.title}. ${n.sub ?? ""}${n.state === "off" ? " Not set up." : n.state === "warn" ? " Needs a look." : ""}`);
      d.innerHTML = `${n.avatars?.length ? `<span class="vf-icw vf-avs" aria-hidden="true">${badges(n.avatars)}</span>` : `<span class="vf-icw">${icon(n.icon)}</span>`}<span class="vf-nt"><small>${esc(n.label ?? "")}</small><b>${esc(n.title)}</b>${n.sub ? `<em${n.cta ? ' class="vf-cta"' : ""}>${esc(n.sub)}</em>` : ""}</span><i class="vf-st" aria-hidden="true"></i>`;
    }

    // Wires join box edges: side to side when the boxes sit in a row, top to bottom otherwise.
    function layout() {
      const box = map.getBoundingClientRect();
      if (!box.width) return;
      svg.setAttribute("viewBox", `0 0 ${box.width} ${box.height}`);
      svg.setAttribute("width", box.width); svg.setAttribute("height", box.height);
      const narrow = box.width < 620;
      for (const [, e] of edges) {
        // A wire to a part that is not set up is drawn dashed, like the part itself.
        const off = [e.spec.from, e.spec.to].some((id) => nodes.get(id)?.spec.state === "off");
        e.path.classList.toggle("dashed", Boolean(e.spec.dashed || off));
        e.hidden = narrow && e.spec.wide;
        e.path.style.display = e.hidden ? "none" : "";
        if (e.lab) e.lab.style.display = e.hidden ? "none" : "";
        if (e.hidden) continue;
        const a = nodes.get(e.spec.from)?.el.getBoundingClientRect(), b = nodes.get(e.spec.to)?.el.getBoundingClientRect();
        if (!a || !b) continue;
        const ax = a.left - box.left, ay = a.top - box.top, bx = b.left - box.left, by = b.top - box.top;
        const acx = ax + a.width / 2, acy = ay + a.height / 2, bcx = bx + b.width / 2, bcy = by + b.height / 2;
        const sameRow = Math.abs(acy - bcy) < Math.min(a.height, b.height) / 2, sameCol = Math.abs(acx - bcx) < Math.min(a.width, b.width) / 2;
        // On a narrow map diagonals bend through the gap between rows, so they never cross a card.
        let d, mid;
        if (sameRow || (!narrow && !sameCol && Math.abs(bcx - acx) > Math.abs(bcy - acy) * 1.6)) {
          const right = bcx > acx, x1 = right ? ax + a.width : ax, x2 = right ? bx : bx + b.width, k = (x2 - x1) / 2;
          const y = sameRow ? (acy + bcy) / 2 : null;
          // A bent wire leaves its card below or above the middle, so its start is never under a straight wire's label.
          const sy = acy + (bcy > acy ? 1 : -1) * a.height * 0.26;
          d = y != null ? `M${x1} ${y}L${x2} ${y}` : `M${x1} ${sy}C${x1 + k} ${sy} ${x2 - k} ${bcy} ${x2} ${bcy}`; mid = [(x1 + x2) / 2, y ?? (sy + bcy) / 2];
        } else {
          const down = bcy > acy, y1 = down ? ay + a.height : ay, y2 = down ? by : by + b.height, k = (y2 - y1) / 2;
          const x = sameCol ? (acx + bcx) / 2 : null;
          // A bent wire leaves its card off center, so it never starts under another wire's label.
          const sx = x != null || !narrow ? acx : acx + (bcx > acx ? 1 : -1) * a.width * 0.28;
          d = x != null ? `M${x} ${y1}L${x} ${y2}` : `M${sx} ${y1}C${sx} ${y1 + k} ${bcx} ${y2 - k} ${bcx} ${y2}`; mid = [x ?? (sx + bcx) / 2, (y1 + y2) / 2];
        }
        e.path.setAttribute("d", d);
        // Labels sit on their wire as a small chip. A narrow side to side gap has no room for one.
        // A narrow side to side gap shows the edge's short label when it has one.
        if (e.lab) { e.lab.style.left = `${mid[0]}px`; e.lab.style.top = `${mid[1]}px`; const tight = narrow && sameRow && e.spec.short; e.lab.textContent = tight ? e.spec.short : e.spec.label; e.lab.classList.toggle("vf-short", Boolean(tight)); }
      }
    }
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => layout()) : null;
    ro?.observe(map);
    requestAnimationFrame(layout);
    document.fonts?.ready?.then(layout);

    // Outlines one card in a tone (sign, bad, hold) until point(null); a refused card also shows a small chip.
    let pointed = 0;
    function point(id, tone = "sign", deny = "") {
      pointed++;
      for (const [, n] of nodes) { n.el.classList.remove("vf-to"); delete n.el.dataset.tone; delete n.el.dataset.deny; }
      const d = id && nodes.get(id)?.el;
      if (!d) return pointed;
      d.dataset.tone = tone; d.classList.add("vf-to");
      if (deny) d.dataset.deny = deny;
      return pointed;
    }
    const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
    // A dot rides one wire; its tag sits still at the wire's middle, clear of the cards.
    // refuse: the dot stops short, the card shows `refuse` as a chip and the dot falls back.
    // ghost: a faint copy of the earlier good message reaches the card first (a replay).
    // land: called as the dot reaches the card, so a card update shows while it is outlined.
    function travel(id, { tag = "", tone = "sign", reverse = false, ms = 900, refuse = "", ghost = false, land = null } = {}) {
      const e = edges.get(id);
      if (!e) return Promise.resolve();
      layout();
      const to = reverse ? e.spec.from : e.spec.to;
      // Each hop starts clean: the last hop's outline was held, then let go, before this one began.
      point(null);
      for (const [, n] of nodes) n.el.classList.remove("vf-ring", "vf-sign", "vf-bad", "vf-hold");
      // The card lights when the dot arrives and stays outlined for a beat; the hop ends when it lets go.
      const arrive = async () => { land?.(); const k = point(to, tone, refuse); if (!refuse) flash(to, tone); await sleep(refuse ? 750 : 380); if (k === pointed) point(null); };
      const finish = () => e.path.classList.remove("vf-lit", "vf-sign", "vf-bad", "vf-hold");
      e.path.classList.add("vf-lit", `vf-${tone}`);
      if (e.hidden || !e.path.getTotalLength) { finish(); return arrive(); }
      const len = e.path.getTotalLength(), edge = Math.min(9, len / 4);
      // Short wires get short hops, so a dot never crawls.
      ms = Math.min(ms, Math.max(420, len * 7));
      const at = (k) => e.path.getPointAtLength(edge + (len - 2 * edge) * (reverse ? 1 - k : k));
      const p0 = at(0), p1 = at(1), mid = e.path.getPointAtLength(len / 2), upright = Math.abs(p1.y - p0.y) > Math.abs(p1.x - p0.x);
      // A replay first shows the earlier good copy, then its own tag.
      const label = tag ? Object.assign(document.createElement("span"), { className: `vf-tag vf-${ghost ? "sign" : tone}${upright ? " vf-v" : ""}`, textContent: ghost ? "copy" : tag }) : null;
      if (label) { label.setAttribute("aria-hidden", "true"); label.style.left = `${mid.x}px`; label.style.top = `${mid.y}px`; map.appendChild(label); }
      const cleanup = () => { finish(); label?.remove(); };
      // Reduced motion: no moving dot, but the wire, its tag and the card it reaches stay lit long enough to read.
      if (reduced()) { if (label && ghost) { label.textContent = tag; label.className = `vf-tag vf-${tone}${upright ? " vf-v" : ""}`; } land?.(); const k = point(to, tone, refuse); return sleep(refuse ? 1100 : 800).then(() => { cleanup(); if (k === pointed) point(null); }); }
      const dot = (cls) => {
        const d = Object.assign(document.createElement("span"), { className: `vf-pkt ${cls}` });
        d.setAttribute("aria-hidden", "true");
        // Placed on its wire before it shows, so it never flashes in the corner.
        d.style.transform = `translate(${p0.x}px,${p0.y}px) translate(-50%,-50%)`;
        map.appendChild(d);
        return d;
      };
      const ease = (k) => k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      const run = (d, from, until, dur) => new Promise((ok) => {
        const t0 = performance.now();
        const frame = (t) => {
          const k = Math.min(1, (t - t0) / dur), p = at(from + (until - from) * ease(k));
          d.style.transform = `translate(${p.x}px,${p.y}px) translate(-50%,-50%)`;
          if (k < 1) requestAnimationFrame(frame); else ok();
        };
        requestAnimationFrame(frame);
      });
      const pkt = dot(`vf-${tone}`);
      if (!refuse) { pkt.remove(); const p = dot(`vf-${tone}`); return run(p, 0, 1, ms).then(() => { p.remove(); cleanup(); return arrive(); }); }
      pkt.remove();
      // Replay: the earlier good copy arrives and the card holds a green outline, then the tag turns red for the replay.
      const first = ghost ? (async () => {
        e.path.classList.replace("vf-bad", "vf-sign");
        const g = dot("vf-sign"); await run(g, 0, 1, ms * 0.75); g.remove();
        const k = point(to, "sign"); flash(to, "sign"); await sleep(400); if (k === pointed) point(null);
        if (label) { label.textContent = tag; label.className = `vf-tag vf-${tone}${upright ? " vf-v" : ""}`; }
        e.path.classList.replace("vf-sign", `vf-${tone}`);
      })() : Promise.resolve();
      // The refused dot stops well short, pauses so the gap reads, then falls back and fades.
      return first.then(() => { const p = dot(`vf-${tone}`); return run(p, 0, 0.75, ms * 0.75).then(() => p); })
        .then((p) => { const done = arrive(); return sleep(260).then(() => { p.classList.add("vf-drop"); return Promise.all([done, run(p, 0.75, 0.35, 420)]); }).then(() => p.remove()); })
        .then(() => cleanup());
    }
    function flash(id, tone = "sign") {
      const n = nodes.get(id);
      if (!n || reduced()) return;
      n.el.classList.remove("vf-ring", "vf-sign", "vf-bad", "vf-hold");
      void n.el.offsetWidth;
      n.el.classList.add("vf-ring", `vf-${tone}`);
      n.el.addEventListener("animationend", (ev) => { if (ev.target === n.el) n.el.classList.remove("vf-ring", "vf-sign", "vf-bad", "vf-hold"); });
    }
    function node(id, patch) { const n = nodes.get(id); if (!n) return; Object.assign(n.spec, patch); paintNode(id); paintLegend(); requestAnimationFrame(layout); }
    function step(id, s) {
      const prev = rows.get(id);
      const next = { ...(prev?.s ?? {}), ...s };
      if (prev) paintRow(prev.li, next);
      else { const li = stepRow(id, next); log.appendChild(li); rows.set(id, { li, s: next }); return; }
      prev.s = next;
    }
    // While a run plays the map stays in view (sticky, compact on phones) and the legend holds still.
    // While a run plays the map stays in view (sticky, compact on phones, eased by CSS) and the legend holds still.
    function live(on) { frozen = Boolean(on); el.classList.toggle("vf-live", frozen); if (!frozen) paintLegend(); requestAnimationFrame(layout); }
    function clear() { log.innerHTML = ""; rows.clear(); for (const [, n] of nodes) n.el.classList.remove("vf-ring"); }
    function destroy() { ro?.disconnect(); el.innerHTML = ""; el.classList.remove("vf"); }
    return { node, travel, flash, point, step, clear, destroy, layout, live, el };
  }

  // A gateway doctor check ({ id, title, status, detail, fix: { text, command, env, docs } }) as a step row.
  function fromCheck(c) {
    const f = c.fix && typeof c.fix === "object" ? c.fix : null;
    const env = f?.env ? Object.entries(f.env).map(([k, v]) => `${k}=${v}`).join(" ") : "";
    return { id: c.id, title: c.title, state: c.state ?? c.status, detail: [c.detail, f?.text].filter(Boolean).join(" "),
      fix: f ? f.command || env || null : c.fix || null, link: f?.docs ? { href: f.docs, text: "Read the docs" } : c.link };
  }
  // The step rows on their own, for a list of checks (pass, fail, warn, skip) with fixes.
  // Takes step rows or gateway doctor checks (status + fix object) as they come from `doctor --json`.
  function checklist(el, input, { title = "", onRerun = null, rerunLabel = "Run again" } = {}) {
    const list = (Array.isArray(input) ? input : input?.checks ?? []).map(fromCheck);
    el.classList.add("vf", "vf-only");
    const passed = list.filter((r) => r.state === "pass").length, failed = list.filter((r) => r.state === "fail").length;
    el.innerHTML = `${title ? `<div class="vf-head"><h3>${esc(title)}</h3><span class="vf-sum${failed ? " bad" : ""}">${failed ? `${failed} to fix` : "All clear"}, ${passed} of ${list.length} passed</span>${onRerun ? `<button type="button" class="btn ghost small vf-rerun">${esc(rerunLabel)}</button>` : ""}</div>` : ""}<ol class="vf-log"></ol>`;
    const log = el.querySelector(".vf-log");
    list.forEach((r, i) => log.appendChild(stepRow(r.id ?? String(i), r)));
    if (onRerun) el.querySelector(".vf-rerun").addEventListener("click", onRerun);
  }

  // Plays a scripted run (for simulated demos on the sites). Each item: { id, title, travel: [edgeId | { id, tag, tone, reverse }], node: { id, ...patch }, state, detail }.
  // Nothing here signs or checks anything: the script says what happened, so it must only show real features.
  async function play(f, script, { pause = 380 } = {}) {
    for (const s of script) {
      f.step(s.id, { state: "run", title: s.title });
      for (const e of s.travel ?? []) await f.travel(typeof e === "string" ? e : e.id, typeof e === "string" ? {} : e);
      if (s.node) f.node(s.node.id, s.node);
      f.step(s.id, { state: s.state ?? "pass", detail: s.detail, link: s.link, fix: s.fix });
      if (!reduced()) await new Promise((r) => setTimeout(r, pause));
    }
  }

  window.VernotFlow = { mount, checklist, fromCheck, play, ICON };
})();
