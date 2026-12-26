{
  // Pricing calculator. Rates live in data attributes so the copy and the maths share one source.
  const calc = document.getElementById("calc");
  if (calc) {
    const r = calc.dataset;
    const FREE = +r.free, BASE = +r.base, TIER = +r.tier, BULK = +r.bulk, TIER2 = +r.tier2, BULK2 = +r.bulk2, TIER3 = +r.tier3 || Infinity, BULK3 = +r.bulk3, TIER4 = +r.tier4 || Infinity, BULK4 = +r.bulk4, SCORE = +r.score;
    const slider = document.getElementById("calc-volume");
    const scoring = document.getElementById("calc-scoring");
    const founding = document.getElementById("calc-founding");
    const outVol = document.getElementById("calc-vol");
    const outCost = document.getElementById("calc-cost");
    const outSum = document.getElementById("calc-sum");
    const fmtN = n => n.toLocaleString("en-US");
    const fmt$ = n => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    // Slider runs 0..100 on a log scale from 1,000 to 100,000,000 receipts.
    const toVol = v => Math.round(10 ** (3 + v * 5 / 100) / 1000) * 1000;
    const toPos = n => (Math.log10(n) - 3) * 100 / 5;
    function cost(n) {
      const paid = Math.max(0, n - FREE);
      const atBase = Math.min(paid, Math.max(0, TIER - FREE));
      const atBulk = Math.max(0, Math.min(n, TIER2) - TIER);
      const atTop = Math.max(0, Math.min(n, TIER3) - TIER2);
      const atTier3 = Math.max(0, Math.min(n, TIER4) - TIER3);
      const atTier4 = Math.max(0, n - TIER4);
      let c = atBase / 1000 * BASE + atBulk / 1000 * BULK + atTop / 1000 * BULK2 + atTier3 / 1000 * BULK3 + atTier4 / 1000 * BULK4;
      const s = scoring && scoring.checked ? paid / 1000 * SCORE : 0;
      return { atBase, atBulk, atTop, atTier3, atTier4, verify: c, score: s };
    }
    function render() {
      const n = toVol(+slider.value);
      const k = cost(n);
      const half = founding && founding.checked ? 0.5 : 1;
      const total = (k.verify + k.score) * half;
      outVol.textContent = fmtN(n) + " receipts a month";
      outCost.textContent = fmt$(total);
      const parts = ["First " + fmtN(Math.min(n, FREE)) + " free"];
      if (k.atBase) parts.push(fmtN(k.atBase) + " at $" + BASE.toFixed(2) + " per 1,000");
      if (k.atBulk) parts.push(fmtN(k.atBulk) + " at $" + BULK.toFixed(2) + " per 1,000");
      if (k.atTop) parts.push(fmtN(k.atTop) + " at $" + BULK2.toFixed(2) + " per 1,000");
      if (k.atTier3) parts.push(fmtN(k.atTier3) + " at $" + BULK3.toFixed(2) + " per 1,000");
      if (k.atTier4) parts.push(fmtN(k.atTier4) + " at $" + BULK4.toFixed(2) + " per 1,000");
      if (k.score) parts.push("scoring " + fmt$(k.score));
      if (half < 1) parts.push("founding price, 50% off");
      outSum.textContent = parts.join(" + ");
      slider.setAttribute("aria-valuetext", fmtN(n) + " receipts, " + fmt$(total) + " a month");
    }
    slider.addEventListener("input", render);
    scoring && scoring.addEventListener("change", render);
    founding && founding.addEventListener("change", render);
    calc.querySelectorAll("[data-preset]").forEach(b => b.addEventListener("click", () => {
      slider.value = toPos(+b.dataset.preset); render();
    }));
    render();
  }
}

// Docs menu starts closed on narrow screens.
if (matchMedia("(max-width:900px)").matches) document.querySelector(".side details")?.removeAttribute("open");

// Early access list. Posts JSON to the Pages Function; without it (static preview) it offers email instead.
{
  const form = document.getElementById("signup");
  if (form) {
    const status = document.getElementById("signup-status");
    const want = new URLSearchParams(location.search).get("want");
    if (want) form.querySelectorAll('input[name="want"]').forEach(b => { if (b.value === want) b.checked = true; });
    if (new URLSearchParams(location.search).get("ok") === "1") { status.textContent = "You're on the list. Thanks."; status.className = "small ok"; }
    const v = k => form.elements.namedItem(k).value; // form.name would read the form's own name
    const mail = () => {
      const a = document.createElement("a");
      a.href = "mailto:" + form.dataset.contact + "?subject=VERNOT%20early%20access&body=" + encodeURIComponent(v("email"));
      a.textContent = form.dataset.contact;
      return a;
    };
    form.addEventListener("submit", async e => {
      e.preventDefault();
      if (!form.reportValidity()) return;
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true; status.className = "small"; status.textContent = "Sending...";
      const data = {
        email: v("email").trim(), name: v("name").trim(), company: v("company").trim(),
        building: v("building").trim(), website: v("website"),
        want: [...form.querySelectorAll('input[name="want"]:checked')].map(b => b.value),
      };
      try {
        const r = await fetch(form.getAttribute("action"), { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(data) });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.ok) { if (window.vstat) window.vstat("waitlist_signup", { want: data.want }); form.reset(); status.textContent = "You're on the list. Thanks."; status.className = "small ok"; return; }
        if (j.error === "bad_email") { status.textContent = "That email doesn't look right."; return; }
        if (j.error === "rate_limited") { status.textContent = "Too many tries. Please wait a bit."; return; }
        throw new Error(j.error || r.status);
      } catch {
        status.textContent = "The list isn't open here yet. Email us instead: ";
        status.append(mail());
      } finally { btn.disabled = false; }
    });
  }
}
{
  // Copy buttons (press kit boilerplate): data-copy holds a selector for the text to copy.
  for (const b of document.querySelectorAll("[data-copy]")) {
    b.addEventListener("click", async () => {
      const el = document.querySelector(b.dataset.copy);
      if (!el) return;
      try { await navigator.clipboard.writeText(el.innerText.trim()); b.textContent = "Copied"; }
      catch { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); b.textContent = "Selected, press Ctrl+C"; }
      setTimeout(() => { b.textContent = "Copy text"; }, 2500);
    });
  }
}

// Tabs (home install block): click or arrow keys switch panels. Lists with the same data-sync switch together, and the
// one you used stays where it was on screen.
const tabSync = {};
document.querySelectorAll('[role="tablist"]').forEach(list => {
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  const pick = t => tabs.forEach(x => {
    const on = x === t;
    x.setAttribute("aria-selected", String(on));
    x.tabIndex = on ? 0 : -1;
    const p = document.getElementById(x.getAttribute("aria-controls"));
    if (p) p.hidden = !on;
  });
  const group = list.dataset.sync && (tabSync[list.dataset.sync] ??= []);
  if (group) group.push(key => { const t = tabs.find(x => x.dataset.key === key); if (t) pick(t); });
  const choose = t => {
    if (!group) return pick(t);
    const top = t.getBoundingClientRect().top;
    group.forEach(f => f(t.dataset.key));
    dispatchEvent(new Event("resize")); // code just shown measures its scroll edge
    scrollBy({ top: t.getBoundingClientRect().top - top, behavior: "instant" });
  };
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => choose(t));
    t.addEventListener("keydown", e => {
      const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!d) return;
      const n = tabs[(i + d + tabs.length) % tabs.length];
      choose(n); n.focus(); e.preventDefault();
    });
  });
});

// A link to an id inside a hidden tab panel (agent-setup.html#cursor) opens that tab.
(() => {
  const open = () => {
    const id = decodeURIComponent(location.hash.slice(1));
    const el = id && document.getElementById(id);
    const panel = el && el.closest('[role="tabpanel"]');
    const tab = panel && document.querySelector(`[role="tab"][aria-controls="${panel.id}"]`);
    if (tab) { tab.click(); el.scrollIntoView(); }
  };
  open(); addEventListener("hashchange", open);
})();

// Phone menu: the button opens the nav as a panel; Escape or a link click closes it.
(() => {
  const btn = document.querySelector(".menu-btn"), nav = document.getElementById("site-nav");
  if (!btn || !nav) return;
  const set = open => { btn.setAttribute("aria-expanded", String(open)); nav.classList.toggle("open", open); };
  btn.addEventListener("click", () => set(btn.getAttribute("aria-expanded") !== "true"));
  nav.addEventListener("click", e => { if (e.target.closest("a")) set(false); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && nav.classList.contains("open")) { set(false); btn.focus(); } });
  matchMedia("(min-width:1101px)").addEventListener("change", e => { if (e.matches) set(false); });
})();

// Say it: plays data-audio if set, else the browser voice reading data-say.
(() => {
  const btns = document.querySelectorAll(".say-btn");
  if (!btns.length) return;
  const synth = window.speechSynthesis;
  const pick = () => { const vs = (synth && synth.getVoices()) || []; const en = vs.filter(v => /^en(-|_|$)/i.test(v.lang)); return en.find(v => /^en.US/i.test(v.lang) && /Samantha|Google US|Aria|Jenny|Ava|Allison/i.test(v.name)) || en.find(v => /^en.US/i.test(v.lang)) || en[0] || null; };
  const speak = text => { if (!synth) return; synth.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = "en-US"; u.rate = 0.85; const v = pick(); if (v) u.voice = v; synth.speak(u); };
  btns.forEach(b => {
    if (!b.dataset.audio && !synth) { b.hidden = true; return; }
    b.addEventListener("click", () => {
      if (b.dataset.audio) { const a = new Audio(b.dataset.audio); a.play().catch(() => speak(b.dataset.say)); }
      else speak(b.dataset.say);
    });
  });
})();

// Docs pages: "Copy page" copies the page as Markdown; the menu opens it as Markdown or in an assistant.
{
  const tools = document.querySelector(".page-tools");
  if (tools) {
    const md = new URL(tools.querySelector(".pt-menu a").getAttribute("href"), location.href).href;
    const status = tools.querySelector(".pt-status");
    const say = t => { status.textContent = t; clearTimeout(say.t); say.t = setTimeout(() => { status.textContent = ""; }, 2500); };
    tools.querySelector(".pt-copy").addEventListener("click", async () => {
      try {
        const text = await (await fetch(md)).text();
        await navigator.clipboard.writeText(text);
        say("Copied as Markdown");
      } catch { say("Could not copy. Use View as Markdown instead."); }
    });
    const more = tools.querySelector(".pt-more"), menu = tools.querySelector(".pt-menu");
    const open = on => { menu.hidden = !on; more.setAttribute("aria-expanded", String(on)); };
    more.addEventListener("click", e => { e.stopPropagation(); open(menu.hidden); if (!menu.hidden) menu.querySelector("a").focus(); });
    document.addEventListener("click", e => { if (!tools.contains(e.target)) open(false); });
    document.addEventListener("keydown", e => { if (e.key === "Escape" && !menu.hidden) { open(false); more.focus(); } });
    const prompt = `Read ${location.href.split("#")[0]} and help me with questions about it.`;
    menu.querySelector('[data-ask="claude"]').href = "https://claude.ai/new?q=" + encodeURIComponent(prompt);
    menu.querySelector('[data-ask="chatgpt"]').href = "https://chatgpt.com/?q=" + encodeURIComponent(prompt);
  }
  // "On this page": mark the section being read, the last heading above a line under the sticky header.
  // Measured from every heading on each scroll frame (an observer only reports the headings that changed, so a
  // short section clicked in the list lost the mark to the next one). A click marks its own link until the scroll ends.
  const links = [...document.querySelectorAll(".toc-side a")];
  if (links.length) {
    const heads = links.map(a => document.getElementById(decodeURIComponent(a.hash.slice(1))));
    const mark = i => links.forEach((a, j) => { a.classList.toggle("on", j === i); if (j === i) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current"); });
    let pinned = -1, raf = 0, unpin = 0;
    const line = () => (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--pp-head")) || 64) + 40;
    const spy = () => {
      raf = 0;
      if (pinned >= 0) return mark(pinned);
      const y = line(); let cur = -1;
      heads.forEach((h, i) => { if (h && h.getClientRects().length && h.getBoundingClientRect().top <= y) cur = i; });
      if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2 && cur >= 0) { const last = heads.findLastIndex(h => h && h.getClientRects().length && h.getBoundingClientRect().top < innerHeight); if (last > cur) cur = last; }
      mark(cur);
    };
    addEventListener("scroll", () => { if (!raf) raf = requestAnimationFrame(spy); clearTimeout(unpin); unpin = setTimeout(() => { pinned = -1; spy(); }, 160); }, { passive: true });
    links.forEach((a, i) => a.addEventListener("click", () => { pinned = i; mark(i); clearTimeout(unpin); unpin = setTimeout(() => { pinned = -1; }, 1200); }));
    spy();
  }
  // A contents link to a heading inside a closed <details> (format comparison's byte-by-byte part) opens it, then jumps.
  document.addEventListener("click", e => {
    const a = e.target.closest(".toc-side a, .toc-m a, .pp-toc a"); if (!a) return;
    const t = document.getElementById(decodeURIComponent(a.hash.slice(1))), d = t && t.closest("details:not([open])");
    if (!d) return;
    e.preventDefault(); d.open = true;
    requestAnimationFrame(() => { t.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); history.pushState(null, "", a.hash); });
  });
  // The phone list closes after a jump.
  document.querySelectorAll(".toc-m a").forEach(a => a.addEventListener("click", () => { a.closest("details").open = false; }));
}

// Header search: loads search.json once and filters titles, headings and text as you type. ⌘K or / opens it.
{
  const btn = document.querySelector(".search-btn");
  if (btn) {
    const base = new URL(document.querySelector(".brand").getAttribute("href").replace(/index\.html$/, ""), location.href);
    let index, dlg, input, list, sel = 0, hits = [];
    const esc = s => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    const score = (d, words) => {
      let s = 0;
      for (const w of words) {
        const t = d.t.toLowerCase(), h = d.h.join(" ").toLowerCase(), x = d.x.toLowerCase();
        if (t.includes(w)) s += 10; else if (h.includes(w)) s += 4; else if (x.includes(w)) s += 1; else return 0;
      }
      return s;
    };
    const render = () => {
      const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      hits = words.length ? index.map(d => [score(d, words), d]).filter(([s]) => s).sort((a, b) => b[0] - a[0]).slice(0, 12).map(([, d]) => d) : index.filter(d => !d.p.startsWith("blog/")).slice(0, 8);
      sel = 0;
      list.innerHTML = hits.length ? hits.map((d, i) => {
        const w = words.find(w => d.h.some(h => h.toLowerCase().includes(w)));
        const sub = w ? d.h.find(h => h.toLowerCase().includes(w)) : d.x.slice(0, 110) + "…";
        return `<li><a href="${new URL(d.p, base).href}" aria-selected="${i === 0}"><b>${esc(d.t)}</b><small>${esc(sub)}</small></a></li>`;
      }).join("") : `<li class="none">No pages match “${esc(input.value)}”. Try the <a href="${new URL("faq.html", base).href}">FAQ</a>.</li>`;
    };
    const move = d => {
      const a = list.querySelectorAll("a"); if (!a.length) return;
      a[sel]?.setAttribute("aria-selected", "false"); sel = (sel + d + a.length) % a.length;
      a[sel].setAttribute("aria-selected", "true"); a[sel].scrollIntoView({ block: "nearest" });
    };
    const open = async () => {
      if (!dlg) {
        dlg = document.createElement("dialog"); dlg.className = "search-dlg"; dlg.setAttribute("aria-label", "Search docs");
        dlg.innerHTML = `<input type="search" placeholder="Search docs and blog" aria-label="Search docs and blog" autocomplete="off"><ul role="listbox"></ul>`;
        document.body.append(dlg);
        input = dlg.querySelector("input"); list = dlg.querySelector("ul");
        input.addEventListener("input", render);
        input.addEventListener("keydown", e => {
          if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
          else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
          else if (e.key === "Enter") { const a = list.querySelectorAll("a")[sel]; if (a) location.href = a.href; }
        });
        dlg.addEventListener("click", e => { if (e.target === dlg) dlg.close(); });
      }
      dlg.showModal(); input.focus();
      if (!index) {
        list.innerHTML = `<li class="none">Loading…</li>`;
        try { index = await (await fetch(new URL("search.json", base))).json(); }
        catch { list.innerHTML = `<li class="none">Search could not load. Use the docs menu instead.</li>`; return; }
      }
      render();
    };
    btn.addEventListener("click", open);
    document.addEventListener("keydown", e => {
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !/input|textarea|select/i.test(document.activeElement.tagName))) { e.preventDefault(); open(); }
    });
  }
}

// Copy buttons on code blocks in docs and posts, with a "Copied" confirmation.
{
  for (const pre of document.querySelectorAll(".doc pre, article.post pre")) {
    if (pre.closest(".mx, .sx, .fb-card")) continue;
    const b = document.createElement("button");
    b.type = "button"; b.className = "code-copy"; b.textContent = "Copy"; b.setAttribute("aria-label", "Copy code");
    b.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(pre.innerText.replace(/\n$/, "")); b.textContent = "Copied"; b.classList.add("done"); }
      catch { const r = document.createRange(); r.selectNodeContents(pre.querySelector("code") || pre); const s = getSelection(); s.removeAllRanges(); s.addRange(r); b.textContent = "Selected"; }
      setTimeout(() => { b.textContent = "Copy"; b.classList.remove("done"); }, 2000);
    });
    const wrap = document.createElement("div"); wrap.className = "code-wrap";
    pre.replaceWith(wrap); wrap.append(pre, b);
  }
}
{
  // Term explanations (lib/tips.mjs): hover, keyboard focus or tap opens; tap again, Esc or tapping elsewhere closes.
  // The note is placed with fixed coordinates so a scrolling table cannot clip it, and kept on screen.
  // Build each note from its button's data attributes (lib/tips.mjs).
  document.querySelectorAll(".tip-b[data-text]").forEach(b => {
    const c = document.createElement("span"); c.className = "tip-c"; c.id = b.getAttribute("aria-controls"); c.setAttribute("role", "note");
    const t = document.createElement("b"); t.textContent = b.dataset.term; c.append(t, " " + b.dataset.text);
    if (b.dataset.href) { const a = document.createElement("a"); a.href = b.dataset.href; a.textContent = b.dataset.more; c.append(" ", a); }
    b.after(c);
  });
  const place = tip => {
    const c = tip.querySelector(".tip-c"), b = tip.querySelector(".tip-b").getBoundingClientRect();
    c.style.position = "fixed"; c.style.insetInlineStart = "auto"; c.style.left = "0px"; c.style.top = "0px";
    const w = c.offsetWidth, h = c.offsetHeight, vw = document.documentElement.clientWidth;
    const rtl = getComputedStyle(tip).direction === "rtl";
    let x = rtl ? b.right - w + 8 : b.left - 8;
    x = Math.max(12, Math.min(x, vw - w - 12));
    const below = b.bottom + 4, y = below + h > innerHeight - 8 && b.top - h - 4 > 8 ? b.top - h - 4 : below;
    c.style.left = x + "px"; c.style.top = y + "px";
  };
  const set = (tip, open) => {
    tip.classList.toggle("open", open); tip.classList.toggle("shut", !open);
    tip.querySelector(".tip-b").setAttribute("aria-expanded", open);
    if (open) place(tip);
  };
  const closeOthers = keep => document.querySelectorAll(".tip.open").forEach(t => t !== keep && set(t, false));
  document.querySelectorAll(".tip").forEach(tip => {
    const b = tip.querySelector(".tip-b");
    b.addEventListener("click", e => { e.preventDefault(); const open = !tip.classList.contains("open"); closeOthers(tip); set(tip, open); });
    tip.addEventListener("mouseenter", () => { tip.classList.remove("shut"); place(tip); });
    tip.addEventListener("focusin", () => { if (!tip.classList.contains("shut")) { closeOthers(tip); place(tip); } });
    tip.addEventListener("focusout", e => { if (!tip.contains(e.relatedTarget)) { tip.classList.remove("open", "shut"); b.setAttribute("aria-expanded", "false"); } });
    tip.addEventListener("mouseleave", () => { if (!tip.classList.contains("open")) tip.classList.remove("shut"); });
    tip.addEventListener("keydown", e => { if (e.key === "Escape") { set(tip, false); b.focus(); } });
  });
  document.addEventListener("click", e => { if (!e.target.closest(".tip")) closeOthers(null); });
  const again = () => document.querySelectorAll(".tip.open, .tip:hover, .tip:focus-within").forEach(place);
  addEventListener("scroll", again, { passive: true }); addEventListener("resize", again);
}

// Download count: the page is built with a true number. A newer one from /api/downloads replaces it only if it is higher.
{
  const el = document.querySelector("[data-downloads]");
  if (el && window.fetch) fetch("/api/downloads").then(r => r.ok ? r.json() : null).then(d => {
    if (Number.isInteger(d?.shown) && d.shown > +el.textContent.replace(/\D/g, "")) el.textContent = d.shown.toLocaleString("en-US") + "+";
  }).catch(() => {});
}
