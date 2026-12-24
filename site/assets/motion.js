// Small motion helpers, shared by vernot.dev and cipherandrow.com (same file in both sites' assets).
// Everything here is off when the visitor asks for reduced motion; without script the page reads the same.
(() => {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");

  // Rolling numbers: digits of a changing figure roll to their new value instead of jumping.
  // The real value stays in a visually hidden span, so textContent, copy and screen readers see plain text.
  // Writing el.textContent keeps working: the setter below updates the rolling digits in place,
  // so a fast slider drag retargets each digit mid-roll instead of restarting it.
  const roll = el => {
    const real = document.createElement("span"); real.className = "roll-sr";
    const face = document.createElement("span"); face.className = "roll"; face.setAttribute("aria-hidden", "true");
    let cells = [];
    const cell = ch => {
      const c = document.createElement("span");
      if (/\d/.test(ch)) { c.className = "rd"; c.style.setProperty("--d", 0); } else { c.className = "rc"; c.dataset.c = ch; }
      return c;
    };
    const set = (text, animate) => {
      real.textContent = text;
      const chars = [...text], next = [], fresh = [];
      // Line digits up from the right so units stay units when the figure grows or shrinks.
      for (let i = 1; i <= chars.length; i++) {
        const ch = chars[chars.length - i], old = cells[cells.length - i];
        const digit = /\d/.test(ch);
        if (old && (digit ? old.className === "rd" : old.dataset.c === ch)) { next.unshift(old); if (digit) fresh.push([old, ch]); continue; }
        const c = cell(ch); next.unshift(c); if (digit) fresh.push([c, ch]);
      }
      cells.forEach(c => { if (!next.includes(c)) c.remove(); });
      next.forEach((c, i) => { if (face.children[i] !== c) face.insertBefore(c, face.children[i] || null); });
      cells = next;
      if (animate && !reduce.matches) face.offsetWidth; // let new digits start at 0, then roll
      fresh.forEach(([c, ch]) => c.style.setProperty("--d", ch));
    };
    const start = el.textContent.trim();
    el.replaceChildren(real, face);
    set(start, false);
    Object.defineProperty(el, "textContent", { configurable: true, get: () => real.textContent, set: v => set(String(v), true) });
    el.classList.add("rolling");
  };
  document.querySelectorAll("[data-roll], #calc-cost").forEach(roll);

  // Magnetic buttons: a main button leans up to 6px toward the pointer, desktop mice only.
  const fine = matchMedia("(hover: hover) and (pointer: fine)");
  const MAX = 6;
  document.querySelectorAll(".btn:not(.ghost), [data-magnet]").forEach(b => {
    if (b.closest(".nav, .top, .side, form") && !b.hasAttribute("data-magnet")) return; // menus and forms stay still
    let raf = 0;
    b.addEventListener("pointermove", e => {
      if (!fine.matches || reduce.matches || e.pointerType !== "mouse") return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = b.getBoundingClientRect();
        const dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2), dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
        b.style.setProperty("--mx", (Math.max(-1, Math.min(1, dx)) * MAX).toFixed(1) + "px");
        b.style.setProperty("--my", (Math.max(-1, Math.min(1, dy)) * MAX * 0.5).toFixed(1) + "px");
        b.classList.add("magnet");
      });
    });
    b.addEventListener("pointerleave", () => { cancelAnimationFrame(raf); b.style.removeProperty("--mx"); b.style.removeProperty("--my"); });
  });

  // Tabs and segmented switches: the highlight slides from the old tab to the new one and the new panel eases in.
  // Works from the aria-selected / aria-pressed change itself, so every switcher on the site gets it without its own code.
  // The first change on a list builds the glide from the tab's own computed look; reduced motion changes nothing.
  const SW = '[role="tablist"], .bk-rate, .mx-seg';
  const tabState = el => el.getAttribute("aria-selected") ?? el.getAttribute("aria-pressed");
  const clear = c => !c || c === "transparent" || /^rgba?\(.*[ ,]0\)$/.test(c) || /^rgb\(.*\/ ?0\)$/.test(c);
  const glides = new WeakMap();
  const place = (g, tab, snap) => {
    if (!tab.offsetParent) return;
    if (snap) g.el.style.transition = "none";
    const h = g.line ? g.line : tab.offsetHeight;
    g.el.style.left = tab.offsetLeft + "px";
    g.el.style.width = tab.offsetWidth + "px";
    g.el.style.height = h + "px";
    g.el.style.top = (g.line ? tab.offsetTop + tab.offsetHeight - h : tab.offsetTop) + "px";
    if (snap) { g.el.offsetWidth; g.el.style.transition = ""; }
  };
  const look = (g, tab) => {
    // Read the tab's own selected look: its transitions off, so a half-faded colour is never copied, and .tg-on off,
    // because that rule clears the very background being read (the highlight then stayed on the second tab picked).
    const on = g.list.classList.contains("tg-on");
    g.list.classList.add("tg-measure"); g.list.classList.remove("tg-on");
    const cs = getComputedStyle(tab), s = g.el.style;
    const bg = cs.backgroundColor, line = parseFloat(cs.borderBottomWidth) || 0, lc = cs.borderBottomColor;
    let ok = true;
    if (!clear(bg)) {
      g.line = 0; s.background = bg; s.borderRadius = cs.borderRadius; s.boxShadow = cs.boxShadow;
      s.border = (parseFloat(cs.borderTopWidth) ? `${cs.borderTopWidth} solid ${cs.borderTopColor}` : "0");
    } else if (line && !clear(lc)) {
      g.line = line; s.background = lc; s.borderRadius = "0"; s.boxShadow = "none"; s.border = "0";
    } else ok = false;
    g.list.classList.toggle("tg-on", on); getComputedStyle(tab).backgroundColor; // settle before the transitions come back
    g.list.classList.remove("tg-measure");
    return ok;
  };
  const glide = (list, from, to) => {
    let g = glides.get(list);
    if (g === false) return;
    if (!g) {
      g = { list, line: 0, el: document.createElement("span") };
      g.el.className = "tab-glide"; g.el.setAttribute("aria-hidden", "true");
      if (getComputedStyle(list).position === "static") list.style.position = "relative";
      list.prepend(g.el);
      glides.set(list, g);
      new ResizeObserver(() => { const t = list.querySelector('[aria-selected="true"],[aria-pressed="true"]'); if (t && list.classList.contains("tg-on")) place(g, t, true); }).observe(list);
      if (!look(g, to)) { g.el.remove(); glides.set(list, false); return; }
      place(g, from, true);
    } else if (!look(g, to)) { g.el.remove(); list.classList.remove("tg-on"); glides.set(list, false); return; }
    list.classList.add("tg-on");
    g.el.offsetWidth;
    place(g, to);
  };
  // The keyboard outline is for the keyboard: a tab picked with a mouse or finger does not get it from a later key press.
  addEventListener("pointerdown", e => e.target.closest?.(`:is(${SW}) button`)?.classList.add("tg-hand"));
  const byKeys = () => document.querySelectorAll(".tg-hand").forEach(t => t.classList.remove("tg-hand"));
  addEventListener("focusout", byKeys);
  addEventListener("keydown", e => { if (/^(Tab|Enter| |Arrow.*|Home|End)$/.test(e.key)) byKeys(); }, true);
  const panelIn = tab => {
    const p = tab.getAttribute("aria-controls") && document.getElementById(tab.getAttribute("aria-controls"));
    if (!p || p.hidden) return;
    p.classList.remove("tp-in"); p.offsetWidth; p.classList.add("tp-in");
    p.addEventListener("animationend", () => p.classList.remove("tp-in"), { once: true });
  };
  new MutationObserver(recs => {
    if (reduce.matches) return;
    const by = new Map();
    for (const r of recs) {
      const el = r.target, list = el.closest(SW);
      if (!list) continue;
      const now = tabState(el), was = r.oldValue;
      const rec = by.get(list) || {}; by.set(list, rec);
      if (now === "true" && was !== "true") rec.to = el;
      if (now === "false" && was === "true") rec.from = el;
    }
    for (const [list, { from, to }] of by) {
      if (!to || !from || !list.offsetParent) continue;
      glide(list, from, to);
      panelIn(to);
    }
  }).observe(document.body, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ["aria-selected", "aria-pressed"] });
})();

// While one page fades into the next, the browser gives every click to <html>. Pass it on to what was under the pointer.
addEventListener("click", e => {
  if (e.target !== document.documentElement || !e.isTrusted) return;
  const { clientX: x, clientY: y, ctrlKey, metaKey, shiftKey, altKey } = e, end = performance.now() + 600;
  const pass = () => {
    const el = document.elementFromPoint(x, y);
    if (el && el !== document.documentElement) {
      const to = el.closest("a[href],button,summary,label,input,select,textarea");
      if (to) { to.focus({ preventScroll: true }); el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, view: window, detail: 1, clientX: x, clientY: y, ctrlKey, metaKey, shiftKey, altKey })); }
    } else if (performance.now() < end) requestAnimationFrame(pass);
  };
  pass();
});
