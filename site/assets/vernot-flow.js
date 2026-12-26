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
//   f.ripple(nodeId, tone)                  one drop on the water: a group of fine rings spreads from the card and fades
//   f.toast(nodeId, { text, tone, say })    a small note under a card, one at a time; say: also read it to screen readers
//   await f.trip([edgeId | [edgeId, true]], { tone, land })   one message riding several wires in a row (true: backwards).
//      Trips can overlap, so a burst shows as traffic; land(nodeId) is called at each card.
//   f.quiet()                               stop trips after their current wire and put the note away
//   f.step(id, { state, title, detail, ms, fix, link })   add or update a step row
//      word: overrides the badge text (for example "Paused"); `backticks` in detail show as code
//      state: "wait" | "run" | "pass" | "refused" (refused as it should be) | "held" | "fail" | "warn" | "skip" | "sample"
//   f.clear()  f.destroy()
//   spec.rail: { title }   put the steps in a rail: beside the map when there is room, docked at the foot of the
//      window (current step only) while a run plays on a narrow screen, and a plain list under the map after it
//   await f.morph(change)                   run change() and ease every card to its new place (View Transitions)
//   f.rail(on)   f.say(kind, text)          show or hide the rail; its one line summary ("ok" | "warn" | "bad")
//   f.onClose = fn                          the rail's close button was pressed
//   spec.panel: { el, at: [col,row], span }   an element of the caller's that fills empty cells of the map
//   edge.elbow: true                         a wire between two rows that runs level through the gap, clear of the cards
//   f.view(from, to)                       the part of the map a panel leaves in sight (px); notes stay inside it
//   f.pick(id)   f.names(on)   f.relayout()  mark one card as open; name the cards for a page's own View Transition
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

  // A rail row keeps its parts in place, so opening one and closing another can ease. Only one is open at a time.
  function railRow(id, s, onOpen) {
    const li = document.createElement("li"), key = `vf-more-${id}`;
    li.dataset.id = id;
    li.innerHTML = `<span class="vf-dot"></span><div class="vf-body"><button type="button" class="vf-t" aria-expanded="false" aria-controls="${esc(key)}"><b></b><span class="vf-word" hidden></span><span class="vf-ms"></span></button><div class="vf-more" id="${esc(key)}"><div></div></div></div>`;
    li.querySelector(".vf-t").addEventListener("click", () => onOpen(li.dataset.open === "true" ? null : id));
    paintRail(li, s);
    return li;
  }
  function paintRail(li, s) {
    const state = s.state || "wait", word = state === "wait" || state === "run" ? "" : s.word ?? STATE_WORD[state] ?? "";
    li.className = `vf-step is-${state}`;
    li.querySelector(".vf-dot").innerHTML = mark(s.state);
    li.querySelector(".vf-t b").textContent = s.title ?? "";
    const w = li.querySelector(".vf-word"); w.textContent = word; w.hidden = !word;
    li.querySelector(".vf-ms").textContent = s.ms != null ? `${s.ms < 1 ? "<1" : Math.round(s.ms)} ms` : "";
    // The detail is drawn by the same code as the plain list, without its title line.
    const full = document.createElement("li"); paintRow(full, s); full.querySelector(".vf-t").remove();
    li.querySelector(".vf-more > div").replaceChildren(...full.querySelector(".vf-body").childNodes);
    li.querySelector(".vf-t").disabled = !s.detail;
  }

  // The rail sits beside the map from this width of the whole block.
  const BESIDE = 860;
  let morphs = 0;

  function mount(el, spec) {
    const nodes = new Map(), edges = new Map(), rows = new Map();
    let frozen = false, railOn = false;
    const api = {};
    el.classList.add("vf");
    if (spec.rail) el.classList.add("vf-railed");
    const railHtml = spec.rail ? `<section class="vf-rail" hidden aria-label="${esc(spec.rail.title)}"><div class="vf-rhead"><b>${esc(spec.rail.title)}</b><span class="vf-count" role="status"></span><button type="button" class="vf-x" aria-label="Close the steps">×</button></div><div class="vf-bar" aria-hidden="true"><i></i></div><ol class="vf-log"></ol></section>` : `<ol class="vf-log" aria-live="polite"></ol>`;
    el.innerHTML = `<div class="vf-map" role="group" aria-label="${esc(spec.label || "System map")}"><svg class="vf-wires" aria-hidden="true"></svg></div>${spec.legend === false ? "" : `<p class="vf-legend" aria-hidden="true"></p>`}${railHtml}`;
    const map = el.querySelector(".vf-map"), svg = el.querySelector(".vf-wires"), log = el.querySelector(".vf-log");
    const cols = Math.max(...spec.nodes.map((n) => n.at[0])), phoneCols = Math.max(...spec.nodes.map((n) => (n.atPhone ?? n.at)[0]));
    map.style.setProperty("--vf-cols", cols);
    map.style.setProperty("--vf-pcols", phoneCols);
    const rail = el.querySelector(".vf-rail");
    rail?.querySelector(".vf-x").addEventListener("click", () => api.onClose?.());

    for (const n of spec.nodes) {
      const tag = n.href ? "a" : "div";
      const d = document.createElement(tag);
      if (n.href) { d.href = n.href; if (n.go) d.dataset.go = n.go; }
      d.className = "vf-node";
      d.style.setProperty("--c", n.at[0]); d.style.setProperty("--r", n.at[1]);
      d.style.setProperty("--pc", (n.atPhone ?? n.at)[0]); d.style.setProperty("--pr", (n.atPhone ?? n.at)[1]);
      if (spec.panel?.at[1] === n.at[1]) d.style.alignSelf = "start";
      map.appendChild(d);
      nodes.set(n.id, { el: d, spec: { ...n } });
      paintNode(n.id);
    }
    if (spec.panel) {
      const w = document.createElement("div"); w.className = "vf-slot"; w.append(spec.panel.el);
      w.style.setProperty("--c", `${spec.panel.at[0]} / span ${spec.panel.span ?? 1}`); w.style.setProperty("--r", spec.panel.at[1]);
      map.appendChild(w);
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
      // The phone grid follows the whole block (a container query), so the wires do too.
      const narrow = el.clientWidth <= 620;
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
        const gapY = bcy > acy ? by - (ay + a.height) : ay - (by + b.height);
        if (e.spec.elbow && !narrow && !sameRow && !sameCol && gapY >= 28) {
          // Down (or up) out of the first card, level through the middle of the gap, then into the second off its center.
          const dir = bcy > acy ? 1 : -1, side = bcx > acx ? 1 : -1, r = Math.min(10, gapY / 3);
          const x1 = acx + side * a.width * 0.24, x2 = bcx - side * b.width * 0.24, y1 = dir > 0 ? ay + a.height : ay, y2 = dir > 0 ? by : by + b.height, y = (y1 + y2) / 2;
          d = `M${x1} ${y1}V${y - dir * r}Q${x1} ${y} ${x1 + side * r} ${y}H${x2 - side * r}Q${x2} ${y} ${x2} ${y + dir * r}V${y2}`; mid = [(x1 + x2) / 2, y];
        } else if (sameRow || (!narrow && !sameCol && Math.abs(bcx - acx) > Math.abs(bcy - acy) * 1.6)) {
          const right = bcx > acx, x1 = right ? ax + a.width : ax, x2 = right ? bx : bx + b.width, k = (x2 - x1) / 2;
          const y = sameRow ? (acy + bcy) / 2 : null;
          // A bent wire leaves its card below or above the middle, so its start is never under a straight wire's label.
          const sy = acy + (bcy > acy ? 1 : -1) * a.height * 0.26;
          d = y != null ? `M${x1} ${y}L${x2} ${y}` : `M${x1} ${sy}C${x1 + k} ${sy} ${x2 - k} ${bcy} ${x2} ${bcy}`; mid = [(x1 + x2) / 2, y ?? (sy + bcy) / 2];
        } else if (narrow && !sameCol && bcy > acy && by - ay - a.height > a.height) {
          // More than one row apart: the wire runs down the gap between the columns, and its label sits in the last row gap.
          const right = bcx > acx, gx = right ? (ax + a.width + bx) / 2 : (bx + b.width + ax) / 2;
          const sx = acx + (right ? 1 : -1) * a.width * 0.28, y1 = ay + a.height, r = 24;
          d = `M${sx} ${y1}C${sx} ${y1 + r} ${gx} ${y1} ${gx} ${y1 + r}L${gx} ${by - r}C${gx} ${by} ${bcx} ${by - r} ${bcx} ${by}`; mid = [gx, by - r];
        } else {
          const down = bcy > acy, y1 = down ? ay + a.height : ay, y2 = down ? by : by + b.height, k = (y2 - y1) / 2;
          const x = sameCol ? (acx + bcx) / 2 : null;
          // A bent wire leaves its card off center, so it never starts under another wire's label.
          const sx = x != null || !narrow ? acx : acx + (bcx > acx ? 1 : -1) * a.width * 0.28;
          d = x != null ? `M${x} ${y1}L${x} ${y2}` : `M${sx} ${y1}C${sx} ${y1 + k} ${bcx} ${y2 - k} ${bcx} ${y2}`; mid = [x ?? (sx + bcx) / 2, (y1 + y2) / 2];
        }
        e.path.setAttribute("d", d);
        // Between two close cards a level wire has no room for a chip; the moving tag then rides above the cards.
        e.top = sameRow ? Math.min(ay, by) : null; e.gap = sameRow ? Math.abs(acx - bcx) - (a.width + b.width) / 2 : null;
        if (e.lab && !narrow) e.lab.style.display = sameRow && e.gap < 60 ? "none" : "";
        // Labels sit on their wire as a small chip. A narrow side to side gap has no room for one.
        // A narrow side to side gap shows the edge's short label when it has one.
        if (e.lab) { e.lab.style.left = `${mid[0]}px`; e.lab.style.top = `${mid[1]}px`; const tight = narrow && sameRow && e.spec.short; e.lab.textContent = tight ? e.spec.short : e.spec.label; e.lab.classList.toggle("vf-short", Boolean(tight)); }
      }
    }
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => { arrange(); layout(); }) : null;
    ro?.observe(map); ro?.observe(el);
    // Where the rail goes: beside the map, docked at the foot of the window during a run, or under the map.
    function arrange() {
      if (!rail) return;
      const beside = railOn && el.clientWidth >= BESIDE, dock = railOn && !beside && frozen;
      rail.hidden = !railOn;
      el.classList.toggle("vf-beside", beside);
      if (el.classList.contains("vf-dock") === dock || (dock && !rail.isConnected)) return; // its page may be gone already
      el.classList.toggle("vf-dock", dock);
      // The top layer keeps the dock on the window whatever clips or transforms the page around it.
      if (!rail.showPopover) return;
      if (dock) { rail.setAttribute("popover", "manual"); rail.showPopover(); } else rail.removeAttribute("popover");
    }
    function showRail(on) { railOn = Boolean(on); arrange(); layout(); }
    function names(on) {
      for (const [id, n] of nodes) n.el.style.viewTransitionName = on ? `vf-n-${id}` : "";
      svg.style.viewTransitionName = on ? "vf-wires" : "";
      const slot = map.querySelector(".vf-slot");
      if (slot) slot.style.viewTransitionName = on ? "vf-slot" : "";
      if (rail) rail.style.viewTransitionName = on && railOn ? "vf-rail" : "";
      for (const b of spec.below?.() ?? []) b.style.viewTransitionName = on ? "vf-below" : "";
    }
    // The card whose page is open next to the map.
    function pick(id) { for (const [k, n] of nodes) { n.el.classList.toggle("vf-pick", k === id); if (k === id) n.el.setAttribute("aria-current", "true"); else n.el.removeAttribute("aria-current"); } }
    // A dialog, or a panel that is not beside the map, covers it: moving cards would paint over that, and nobody sees them anyway.
    const covered = () => document.querySelector("dialog[open]") || (document.querySelector(".lv-panel:not([inert])") && !document.documentElement.classList.contains("lv-docked"));
    // One eased change of layout: every card, the rail and what sits below travel from the old place to the new one.
    async function morph(change) {
      const all = () => { change(); arrange(); layout(); };
      if (reduced() || !document.startViewTransition || document.hidden || covered()) { all(); return; }
      const mine = ++morphs, root = document.documentElement;
      root.classList.add("vf-morph");
      names(true);
      try {
        const vt = document.startViewTransition(() => { all(); names(true); });
        vt.ready.catch(() => {});
        await vt.finished;
      } catch { /* a newer transition took over; the change itself is already in */ }
      if (mine === morphs) { names(false); root.classList.remove("vf-morph"); }
    }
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
    const CROSS = 110;
    // Marks a wire as in use. With reduced motion the whole wire lights instead of a signal moving along it.
    function light(e, tone, full = false) {
      const cls = `vf-${tone}`;
      e.riding = (e.riding ?? 0) + 1; e.path.classList.add("vf-lit", cls); if (full) e.path.classList.add("vf-full");
      return () => { if (!--e.riding) e.path.classList.remove("vf-lit", "vf-full", "vf-sign", "vf-bad", "vf-hold"); };
    }
    // One signal on one wire: a dot with light flowing behind it. The light grows out of the first card, follows the dot and
    // runs out into the next one, so a wire never switches on or off all at once. soft: ease away at the start, ease in at the end;
    // a signal that carries on keeps its speed instead. The promise resolves as the dot arrives; the light drains on its own.
    function ride(e, { tone = "sign", reverse = false, from = 0, until = 1, soft = [true, true], keep = false, dot = null, tail = true } = {}) {
      const len = e.path.getTotalLength(), span = Math.abs(until - from) * len, ms = 300 + span * 2.3;
      const a = soft[0] ? 0.4 : 0, b = soft[1] ? 0.4 : 0, v = 1 / (1 - (a + b) / 2);
      const pace = (k) => k < a ? v * k * k / (2 * a) : k > 1 - b ? 1 - v * (1 - k) ** 2 / (2 * b) : v * (k - a / 2);
      const d = dot ?? map.appendChild(Object.assign(document.createElement("span"), { className: `vf-pkt vf-${tone}` }));
      d.setAttribute("aria-hidden", "true");
      // Three strokes of falling length make the tail fade away from the dot.
      const glow = tail ? svg.appendChild(document.createElementNS(NS, "g")) : null, long = Math.min(96, Math.max(34, len * 0.6)), parts = [];
      if (glow) { glow.setAttribute("class", `vf-trail vf-${tone}`); for (const k of [1, 0.6, 0.28]) { const p = glow.appendChild(document.createElementNS(NS, "path")); parts.push([p, k * long]); } }
      const free = light(e, tone), cap = until * len;
      const draw = (head) => {
        const line = e.path.getAttribute("d");
        for (const [p, l] of parts) {
          const lo = Math.max(from * len, head - l), hi = Math.min(cap, head), w = Math.max(0, hi - lo);
          if (p.getAttribute("d") !== line) p.setAttribute("d", line);
          p.style.visibility = w > 0.2 ? "" : "hidden";
          p.style.strokeDasharray = `${w} ${len * 2 + 10}`; p.style.strokeDashoffset = `${-(reverse ? len - hi : lo)}`;
        }
      };
      const put = (x) => {
        const p = e.path.getPointAtLength(reverse ? len - x : x);
        // It swells out of the card it leaves and sinks into the one it reaches.
        const s = dot ? 1 : Math.min(1, 0.25 + x / 14, until === 1 ? 0.25 + (len - x) / 14 : 1);
        d.style.transform = `translate(${p.x}px,${p.y}px) translate(-50%,-50%) scale(${s})`;
      };
      put(from * len); draw(from * len);
      return new Promise((ok) => {
        let last = 0, t = 0, there = false, head = from * len;
        const frame = (now) => {
          // A busy page may drop frames: the signal then runs a little later instead of leaping ahead.
          if (!map.isConnected) { free(); ok(d); return; }
          const dt = last ? Math.min(34, now - last) : 0; last = now; t += dt;
          if (!there) {
            const k = Math.min(1, t / ms); head = (from + (until - from) * pace(k)) * len; put(head); draw(head);
            if (k >= 1) { there = true; if (!keep) d.remove(); if (!glow) { free(); ok(d); return; } ok(d); }
          } else { head += dt * Math.max(0.16, len / ms); draw(head); if (head - long >= cap) { glow.remove(); free(); return; } }
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
    }
    const touch = (id, tone) => { if (!reduced()) nodes.get(id)?.el.animate([{}, { borderColor: `var(--vf-${tone === "bad" ? "bad" : tone === "hold" ? "hold" : "acc"})`, boxShadow: `0 0 0 3px color-mix(in srgb,var(--vf-${tone === "bad" ? "bad" : tone === "hold" ? "hold" : "acc"}) 13%,transparent)`, offset: 0.3 }, {}], { duration: 820, easing: "ease-in-out" }); };
    // A dot rides one wire; its tag sits still at the wire's middle, clear of the cards.
    // moving: it is already under way; through: it carries on to another wire, so it does not stop at the card.
    // refuse: the dot stops short, the card shows `refuse` as a chip and the dot falls back.
    // ghost: a faint copy of the earlier good message reaches the card first (a replay).
    // calm: no quick ring on arrival (the caller ripples the card instead).
    // land: called as the dot reaches the card, so a card update shows while it is outlined.
    function travel(id, { tag = "", tone = "sign", reverse = false, moving = false, through = false, refuse = "", ghost = false, land = null, calm = false } = {}) {
      const e = edges.get(id);
      if (!e) return Promise.resolve();
      layout();
      const to = reverse ? e.spec.from : e.spec.to;
      // Each hop starts clean: the last hop's outline was held, then let go, before this one began.
      point(null);
      for (const [, n] of nodes) n.el.classList.remove("vf-ring", "vf-sign", "vf-bad", "vf-hold");
      // The card lights when the dot arrives and stays outlined for a beat; the hop ends when it lets go.
      const arrive = async () => { land?.(); const k = point(to, tone, refuse); if (!refuse && !calm) flash(to, tone); await sleep(refuse ? 750 : 380); if (k === pointed) point(null); };
      if (e.hidden || !e.path.getTotalLength) return arrive();
      const len = e.path.getTotalLength(), at = (k) => e.path.getPointAtLength(len * (reverse ? 1 - k : k));
      const p0 = at(0), p1 = at(1), mid = e.path.getPointAtLength(len / 2), elbow = e.path.getAttribute("d").includes("Q"), upright = !elbow && Math.abs(p1.y - p0.y) > Math.abs(p1.x - p0.x);
      // A replay first shows the earlier good copy, then its own tag.
      const label = tag ? Object.assign(document.createElement("span"), { className: `vf-tag vf-${ghost ? "sign" : tone}${upright ? " vf-v" : elbow ? " vf-on" : ""}`, textContent: ghost ? "copy" : tag }) : null;
      if (label) { label.setAttribute("aria-hidden", "true"); label.style.left = `${mid.x}px`; map.appendChild(label);
        // It rides above the cards when the gap between them is too narrow to show the signal beside it.
        const tight = e.gap != null && el.clientWidth > 620 && label.offsetWidth + 40 > e.gap;
        label.classList.toggle("vf-on", elbow || (e.gap != null && !tight)); label.style.top = `${tight ? e.top : mid.y}px`; }
      const cleanup = () => { if (!label) return; if (reduced()) label.remove(); else label.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: "ease-in", fill: "forwards" }).onfinish = () => label.remove(); };
      // Reduced motion: no moving dot, but the wire, its tag and the card it reaches stay lit long enough to read.
      if (reduced()) { const lit = light(e, tone, true); if (label && ghost) { label.textContent = tag; label.className = `vf-tag vf-${tone}${upright ? " vf-v" : elbow ? " vf-on" : ""}`; } land?.(); const k = point(to, tone, refuse); return sleep(refuse ? 1100 : 800).then(() => { lit(); cleanup(); if (k === pointed) point(null); }); }
      if (!refuse) return ride(e, { tone, reverse, soft: [!moving, !through] }).then(() => {
        cleanup();
        if (!through) return arrive();
        // On its way further: the card glows as the signal passes, and the next wire picks it up without a stop.
        land?.(); if (!calm) touch(to, tone); return sleep(CROSS);
      });
      // Replay: the earlier good copy arrives and the card holds a green outline, then the tag turns red for the replay.
      const first = ghost ? (async () => {
        await ride(e, { tone: "sign", reverse });
        const k = point(to, "sign"); flash(to, "sign"); await sleep(400); if (k === pointed) point(null);
        if (label) { label.textContent = tag; label.className = `vf-tag vf-${tone}${upright ? " vf-v" : elbow ? " vf-on" : ""}`; }
      })() : Promise.resolve();
      // The refused dot stops well short, pauses so the gap reads, then falls back and fades.
      return first.then(() => ride(e, { tone, reverse, until: 0.75, keep: true, soft: [!moving, true] }))
        .then((p) => { const done = arrive(); return sleep(260).then(() => { p.classList.add("vf-drop"); return Promise.all([done, ride(e, { tone, reverse, from: 0.75, until: 0.35, dot: p, tail: false })]); }); })
        .then(() => cleanup());
    }
    // ── Water ──
    // One drop makes one group of rings, as on a real pond: fine and close together at the front, wider apart
    // behind, each a different weight, leaving calm water in the middle. [gap behind the front, thickness, strength]
    const RINGS = [[0, 0.5, 0.5], [2.8, 0.8, 0.8], [6, 1.4, 1], [11.5, 0.6, 0.65], [20, 1, 0.5]], LIFE = 4000, SPILL = 48;
    let water = null, waves = [], drawing = 0, pool = null;
    function fill() {
      water ??= map.insertBefore(Object.assign(document.createElement("canvas"), { className: "vf-water" }), map.firstChild);
      water.setAttribute("aria-hidden", "true");
      // It reaches a little past the map, but never past the window, so it cannot make the page scroll sideways.
      const m = map.getBoundingClientRect(), wide = document.documentElement.clientWidth, q = Math.min(devicePixelRatio || 1, 2);
      const l = Math.max(0, Math.min(SPILL, m.left)), w = l + m.width + Math.max(0, Math.min(SPILL, wide - m.right)), h = m.height + 2 * SPILL;
      if (pool && pool.l === l && pool.w === w && pool.h === h && pool.q === q) return;
      pool = { l, w, h, q };
      water.style.cssText = `left:${-l}px;top:${-SPILL}px;width:${w}px;height:${h}px`;
      water.width = Math.round(w * q); water.height = Math.round(h * q);
    }
    function ripple(id, tone = "sign") {
      const n = nodes.get(id);
      if (!n || reduced() || document.hidden) return;
      fill();
      water.style.color = `var(--vf-${tone === "bad" ? "bad" : tone === "hold" ? "hold" : "acc"})`;
      const c = getComputedStyle(water).color, small = el.clientWidth <= 620;
      waves.push({ t: performance.now(), n: n.el, at: (o) => /^rgb\(/.test(c) ? c.replace("rgb(", "rgba(").replace(")", `,${o})`) : c, far: small ? 28 : 46, s: small ? 0.62 : 1, j: RINGS.map(() => 0.88 + 0.24 * Math.random()) });
      drawing ||= requestAnimationFrame(draw);
    }
    function draw(t) {
      drawing = 0;
      const cx = water.getContext("2d");
      cx.setTransform(pool.q, 0, 0, pool.q, 0, 0); cx.clearRect(0, 0, pool.w, pool.h);
      waves = waves.filter((w) => t - w.t < LIFE && w.n.isConnected);
      for (const w of waves) {
        const u = Math.max(0, (t - w.t) / LIFE), front = w.far * (1 - (1 - u) ** 1.9), fade = (1 - u) ** 1.25;
        const x = w.n.offsetLeft + pool.l, y = w.n.offsetTop + SPILL, W = w.n.offsetWidth, H = w.n.offsetHeight;
        // Light catches one side of the rings more than the other.
        const g = cx.createLinearGradient(x - front, y - front, x + W + front, y + H + front);
        for (const [p, o] of [[0, 1], [0.45, 0.4], [0.7, 0.75], [1, 0.45]]) g.addColorStop(p, w.at(o));
        cx.strokeStyle = g;
        RINGS.forEach(([gap, thick, strength], i) => {
          const d = front - gap * w.s * w.j[i] * (0.55 + 0.45 * u);
          if (d <= 0) return;
          cx.globalAlpha = 0.5 * strength * fade * Math.min(1, d / 5); cx.lineWidth = thick * (1 - 0.35 * u);
          cx.beginPath(); cx.roundRect(x - d, y - d, W + 2 * d, H + 2 * d, 12 + d); cx.stroke();
        });
      }
      cx.globalAlpha = 1;
      if (waves.length) drawing = requestAnimationFrame(draw);
    }
    // ── The note under a card ──
    const NOTE = { sign: '<path d="M4 8.5l2.6 2.5L12 5.5"/>', hold: '<path d="M6 4.5v7M10 4.5v7"/>', bad: '<path d="M5 5l6 6M11 5l-6 6"/>' };
    let note = null, noteOff = 0;
    const spoken = map.appendChild(Object.assign(document.createElement("span"), { className: "vf-say" }));
    spoken.setAttribute("role", "status");
    // The part of the map in sight while a panel covers the rest; notes stay inside it.
    let seen = [0, Infinity];
    function view(from = 0, to = Infinity) { seen = [from, to]; }
    function toast(id, { text, tone = "sign", say: aloud = false }) {
      const n = nodes.get(id);
      if (!n) return;
      clearTimeout(noteOff); note?.remove();
      note = map.appendChild(Object.assign(document.createElement("p"), { className: `vf-note vf-${tone}`, innerHTML: `<svg viewBox="0 0 16 16">${NOTE[tone] ?? NOTE.sign}</svg><span>${esc(text)}</span>` }));
      note.setAttribute("aria-hidden", "true");
      if (aloud) spoken.textContent = text;
      // Rows sit close together beside an open panel: a smaller note, centred in the gap, so it never covers the next card.
      const c = n.el, foot = c.offsetTop + c.offsetHeight, below = [...map.querySelectorAll(".vf-node")].map((k) => k.offsetTop).filter((y) => y >= foot), gap = Math.min(...below) - foot;
      note.classList.toggle("vf-tight", gap < 40);
      const x = c.offsetLeft + c.offsetWidth / 2 - note.offsetWidth / 2;
      note.style.left = `${Math.max(seen[0], Math.min(x, Math.min(seen[1], map.clientWidth) - note.offsetWidth))}px`;
      note.style.top = `${foot + (gap < 40 ? Math.max(2, (gap - note.offsetHeight) / 2) : 6)}px`;
      if (!reduced()) note.animate([{ opacity: 0, transform: "translateY(-7px) scale(.97)" }, { opacity: 1, transform: "none" }], { duration: 480, delay: 120, easing: "cubic-bezier(.2,.7,.2,1)", fill: "backwards" });
      noteOff = setTimeout(hush, 3600);
    }
    function hush() {
      clearTimeout(noteOff);
      const old = note; note = null;
      if (!old) return;
      if (reduced() || !old.isConnected) { old.remove(); return; }
      old.animate([{ opacity: 1 }, { opacity: 0, transform: "translateY(4px)" }], { duration: 380, easing: "ease-in-out", fill: "forwards" }).onfinish = () => old.remove();
    }
    // ── Trips ──
    let traffic = 0;
    async function trip(route, { tone = "sign", land = null } = {}) {
      const mine = traffic, hops = route.map((hop) => { const [id, back = false] = Array.isArray(hop) ? hop : [hop]; return { e: edges.get(id), back }; }).filter((h) => h.e);
      const seen = (h) => !reduced() && !h.e.hidden && h.e.path.getTotalLength && h.e.path.getAttribute("d"), shown = hops.filter(seen);
      for (const h of hops) {
        const { e, back } = h, to = back ? e.spec.from : e.spec.to;
        if (shown.includes(h)) {
          // One steady run from the first card to the last: it only eases away at the start and in at the end.
          await ride(e, { tone, reverse: back, soft: [h === shown[0], h === shown.at(-1)] });
          if (mine !== traffic) return false;
          touch(to, tone);
        }
        land?.(to);
        if (shown.includes(h) && h !== shown.at(-1)) { await sleep(CROSS); if (mine !== traffic) return false; }
      }
      return true;
    }
    function quiet() { traffic++; hush(); }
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
      const prev = rows.get(id), next = { ...(prev?.s ?? {}), ...s };
      if (prev) (rail ? paintRail : paintRow)(prev.li, next);
      else { const li = rail ? railRow(id, next, open) : stepRow(id, next); log.appendChild(li); rows.set(id, { li, s: next }); }
      if (prev) prev.s = next;
      if (!rail) return;
      if (s.state && s.state !== "wait" && s.state !== "skip") open(id);
      progress();
    }
    // Opens one row and closes the rest; a tall list scrolls inside the rail, never the page.
    function open(id) {
      for (const [k, r] of rows) {
        const on = k === id;
        r.li.dataset.open = on;
        r.li.querySelector(".vf-t").setAttribute("aria-expanded", String(on && Boolean(r.s.detail)));
      }
      const li = rows.get(id)?.li;
      if (!li || !el.classList.contains("vf-beside")) return;
      const want = li.offsetTop - log.offsetTop + 96 - log.clientHeight;
      if (want > log.scrollTop) log.scrollTo({ top: want, behavior: reduced() ? "instant" : "smooth" });
      else if (li.offsetTop - log.offsetTop < log.scrollTop) log.scrollTo({ top: li.offsetTop - log.offsetTop, behavior: reduced() ? "instant" : "smooth" });
    }
    function progress() {
      const list = [...rows.values()], done = list.filter((r) => !["wait", "run", undefined].includes(r.s.state)).length, i = list.findIndex((r) => r.s.state === "run");
      rail.querySelector(".vf-bar i").style.scale = `${list.length ? done / list.length : 0} 1`;
      if (i >= 0) say("", `Step ${i + 1} of ${list.length}`);
    }
    function say(kind, text) {
      if (!rail) return;
      const c = rail.querySelector(".vf-count");
      if (c.textContent !== text) c.textContent = text;
      rail.dataset.end = kind;
    }
    // While a run plays the map takes its compact form on a phone and the legend holds still.
    function live(on) { if (on) quiet(); frozen = Boolean(on); el.classList.toggle("vf-live", frozen); if (!frozen) paintLegend(); arrange(); requestAnimationFrame(layout); }
    function clear() { log.innerHTML = ""; rows.clear(); for (const [, n] of nodes) n.el.classList.remove("vf-ring"); }
    function destroy() { traffic++; clearTimeout(noteOff); ro?.disconnect(); el.innerHTML = ""; el.classList.remove("vf", "vf-railed", "vf-beside", "vf-dock", "vf-live"); }
    return Object.assign(api, { node, travel, trip, ripple, toast, quiet, flash, point, step, clear, destroy, layout, live, morph, rail: showRail, railOn: () => railOn, say, el, names, pick, view, relayout: () => { arrange(); layout(); } });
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
