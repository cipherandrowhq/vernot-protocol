// Blog index: show one topic at a time. The choice stays in the address, so a filtered list can be shared.
(() => {
  const bar = document.querySelector(".post-topics"), rows = [...document.querySelectorAll(".post-row[data-t]")];
  if (!bar || !rows.length) return;
  const buttons = [...bar.querySelectorAll("button")], calm = matchMedia("(prefers-reduced-motion: reduce)");
  const show = t => {
    const hit = buttons.some(b => b.dataset.t === t) ? t : "";
    buttons.forEach(b => b.setAttribute("aria-pressed", String(b.dataset.t === hit)));
    rows.forEach(r => { r.hidden = !!hit && r.dataset.t !== hit; });
    return hit;
  };
  bar.hidden = false;
  show(new URLSearchParams(location.search).get("topic") || "");
  bar.addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    const go = () => { const t = show(b.dataset.t); history.replaceState(null, "", t ? `?topic=${encodeURIComponent(t)}` : location.pathname); };
    if (document.startViewTransition && !calm.matches) document.startViewTransition(go); else go();
  });
})();
