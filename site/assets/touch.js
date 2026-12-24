// Touch: small answers to the pointer, one file for vernot.dev and cipherandrow.com. The page works the same without it.
(() => {
  const mouse = matchMedia("(hover: hover) and (pointer: fine)");

  // Rest on a link to another page of this site and that page starts loading, so the click opens it sooner.
  const ready = document.createElement("link").relList?.supports?.("prefetch") && !navigator.connection?.saveData;
  const asked = new Set([location.pathname]);
  let wait = 0;
  const page = a => a && a.origin === location.origin && !a.download && (!a.target || a.target === "_self") && !a.search && /(?:\/|\.html)$/.test(a.pathname) && !/^\/(?:api|account|r)\//.test(a.pathname);
  if (ready) {
    document.addEventListener("pointerover", e => {
      if (e.pointerType !== "mouse") return;
      const a = e.target.closest?.("a[href]");
      clearTimeout(wait);
      if (!page(a) || asked.has(a.pathname)) return;
      wait = setTimeout(() => {
        asked.add(a.pathname);
        const l = document.createElement("link"); l.rel = "prefetch"; l.href = a.pathname; document.head.append(l);
      }, 90);
    }, { passive: true });
  }

  // Docs and posts: a # beside a heading copies the address of that part. For the mouse only; "On this page" lists the same parts for everyone.
  if (mouse.matches) for (const h of document.querySelectorAll(":is(.doc, .pp-art) :is(h2, h3)[id]")) {
    if (h.closest("summary, details, a, button, .card, .cta")) continue;
    const a = document.createElement("a");
    a.className = "h-link"; a.href = "#" + h.id; a.tabIndex = -1; a.setAttribute("aria-hidden", "true"); a.dataset.h = "#";
    a.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(new URL(a.hash, location.href).href); } catch { return; }
      a.classList.add("done"); clearTimeout(a.t); a.t = setTimeout(() => a.classList.remove("done"), 1400);
    });
    h.prepend(a);
  }

  // The search shortcut reads the way this keyboard does.
  if (!/Mac|iP(hone|ad|od)/.test(navigator.userAgentData?.platform || navigator.platform || "")) document.querySelectorAll(".search-btn kbd").forEach(k => { k.textContent = "Ctrl K"; });
})();
