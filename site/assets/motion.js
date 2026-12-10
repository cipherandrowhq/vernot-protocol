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
})();
