/*
 * VernotJump: a Cmd+K (Ctrl+K) search that jumps to any page or action, shared by the
 * customer dashboard and the staff console.
 *
 *   VernotJump.mount({
 *     items: () => [{ id, label, group, keywords, hint, icon, current, run }],  // read on every open
 *     search: async (q) => [...items],      // optional, e.g. agents or customers
 *     searchGroup: "Customers",              // group for search hits and the "Searching" row
 *     searchFirst: true,                     // put search hits above pages
 *     empty: (q) => [...items],              // optional rows when nothing matches
 *     placeholder: "Search pages and actions",
 *     store: "portal",                       // key for recent picks (localStorage)
 *   });
 *
 * Opens on Cmd+K, Ctrl+K or "/" (outside text fields). Arrow keys move, Enter opens, Esc closes.
 */
(() => {
  if (window.VernotJump) return;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const KEY = isMac ? "⌘K" : "Ctrl K";
  let cfg = null, dlg = null, list = [], active = 0, from = null, seq = 0, timer = 0, slowTimer = 0, lastQ = "", moved = false, pending = false, pickWhenDone = false;
  const OTHER = "Other options";

  const CSS = `
.vj{position:fixed;inset:0;margin:0;padding:0;border:0;background:transparent;max-width:none;max-height:none;width:100%;height:100%;overflow:hidden}
.vj::backdrop{background:color-mix(in srgb,#0d0d0c 32%,transparent)}
.vj[open]{display:flex;align-items:flex-start;justify-content:center}
.vj-box{margin-top:14vh;width:min(600px,calc(100% - 32px));background:var(--card,Canvas);color:var(--ink,CanvasText);border:1px solid var(--rule,#e5e3de);border-radius:12px;box-shadow:0 24px 64px -16px rgba(0,0,0,.28),0 2px 6px rgba(0,0,0,.06);overflow:hidden;display:flex;flex-direction:column;max-height:min(486px,72vh)}
.vj-in{display:flex;align-items:center;gap:10px;padding:0 12px 0 16px;border-bottom:1px solid var(--rule,#e5e3de)}
.vj-in svg{flex:none;color:var(--soft,#6f6d68)}
.vj-in input{flex:1;min-width:0;border:0;outline:0;background:transparent;color:inherit;font:inherit;font-size:16px;height:54px;padding:0;box-shadow:none}
.vj kbd,.vj-btn kbd{display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:22px;box-sizing:border-box;font:500 11px/1 inherit;font-family:inherit;color:var(--soft,#6f6d68);border:1px solid var(--rule,#e5e3de);border-bottom-width:2px;border-radius:5px;padding:0 5px;background:transparent}
.vj-esc{border:0;background:transparent;padding:0;cursor:pointer;display:inline-flex}
.vj-esc:hover kbd{color:var(--ink,#191918)}
.vj-list{overflow-y:auto;overscroll-behavior:contain;padding:6px 6px 18px;-webkit-mask-image:linear-gradient(#000 calc(100% - 22px),transparent);mask-image:linear-gradient(#000 calc(100% - 22px),transparent)}
.vj-g{font-size:12px;font-weight:500;color:var(--soft,#6f6d68);padding:10px 10px 4px}
.vj-i{display:flex;align-items:center;gap:10px;padding:0 10px;min-height:40px;border-radius:8px;cursor:pointer;font-size:14px}
.vj-ic{flex:none;width:16px;height:16px;display:inline-flex;color:var(--soft,#6f6d68)}
.vj-ic svg{width:16px;height:16px}
.vj-noic .vj-ic{display:none}
.vj-noic .vj-wait .vj-ic{display:inline-flex}
.vj-t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vj-t mark{background:none;color:inherit;font-weight:600}
.vj-i em{font-style:normal;font-size:12px;color:var(--soft,#6f6d68);flex:none;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vj-i[aria-selected="true"]{background:color-mix(in srgb,var(--ink,#191918) 6%,transparent)}
.vj-i[aria-selected="true"] .vj-ic{color:var(--ink,#191918)}
.vj-wait{color:var(--soft,#6f6d68);cursor:default}
.vj-wait .vj-ic::before{content:"";width:12px;height:12px;margin:2px;border:1.5px solid currentColor;border-right-color:transparent;border-radius:50%;animation:vj-spin .8s linear infinite}
@keyframes vj-spin{to{transform:rotate(360deg)}}
.vj-retry{color:var(--soft,#6f6d68)}
.vj-none{margin:0;padding:24px 16px 4px;text-align:center;color:var(--soft,#6f6d68);font-size:14px}
.vj-none:empty{display:none}
.vj-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;margin:0}
.vj-foot{display:flex;gap:16px;padding:10px 16px;border-top:1px solid var(--rule,#e5e3de);font-size:12px;color:var(--soft,#6f6d68)}
.vj-foot span{display:inline-flex;align-items:center;gap:4px}
.vj-foot span:last-child{margin-left:auto}
.vj-btn{display:inline-flex;align-items:center;gap:8px;height:34px;padding:0 6px 0 12px;border:1px solid var(--rule,#e5e3de);border-radius:8px;background:transparent;color:var(--soft,#6f6d68);font:inherit;font-size:13px;cursor:pointer;min-width:200px;justify-content:space-between;transition:border-color .15s,color .15s}
@media (hover:hover){.vj-btn:hover{border-color:color-mix(in srgb,var(--ink,#191918) 30%,transparent);color:var(--ink,#191918)}}
.vj-btn .vj-l{display:inline-flex;align-items:center;gap:8px}
.vj-x{display:none;align-items:center;border:0;background:transparent;color:var(--soft,#6f6d68);font:inherit;font-size:14px;min-height:44px;padding:0 4px;cursor:pointer}
@media (max-width:640px),(pointer:coarse){
  .vj-box{margin-top:0;width:100%;max-height:100%;height:100%;border-radius:0;border:0}
  .vj-in input{height:56px}
  .vj-i{min-height:48px;font-size:15px}
  .vj-foot,.vj-esc{display:none}
  .vj-x{display:inline-flex}
  .vj-btn{min-width:0;width:40px;height:40px;padding:0;justify-content:center;border:0;border-radius:50%}
  .vj:not(.vj-kb) .vj-i[aria-selected="true"]{background:none}
  .vj-btn .vj-bt,.vj-btn kbd{display:none}
}
@media (prefers-reduced-motion:no-preference){.vj[open] .vj-box{animation:vj-in .14s ease-out}@keyframes vj-in{from{opacity:0;transform:translateY(-6px) scale(.99)}}}
`;
  const ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`;
  const idOf = (it) => it.id || (it.group || "") + ":" + it.label;

  // Score one item against the query words. -1 means no match. Only the label and keywords are searched.
  function score(item, words) {
    const label = item.label.toLowerCase(), hay = label + " " + String(item.keywords || "").toLowerCase();
    let s = 0;
    for (const w of words) {
      // One letter only matches the start of a word in the label, so "a" is not everything.
      if (w.length === 1) { if (!(" " + label).includes(" " + w)) return -1; s += label.startsWith(w) ? 30 : 20; continue; }
      if (hay.includes(w)) { s += label.startsWith(w) ? 30 : label.includes(" " + w) ? 20 : label.includes(w) ? 12 : 4; continue; }
      if (w.length >= 4 && typo(label.replace(/\s+/g, ""), w)) { s += 1; continue; }
      return -1;
    }
    return s;
  }
  // One typo: two letters swapped, one extra letter or one missing letter ("secuirty", "biling", "apikey").
  function typo(text, w) {
    if (text.includes(w)) return true;
    for (let k = 0; k < w.length - 1; k++) if (text.includes(w.slice(0, k) + w[k + 1] + w[k] + w.slice(k + 2))) return true;
    for (let k = 0; k < w.length; k++) if (text.includes(w.slice(0, k) + w.slice(k + 1))) return true;
    for (let k = 0; k < text.length; k++) if ((text.slice(0, k) + text.slice(k + 1)).includes(w)) return true;
    return false;
  }
  function hl(label, words) {
    const low = label.toLowerCase(), on = new Array(label.length).fill(false);
    for (const w of words) {
      if (w.length < 2 && !low.startsWith(w) && !low.includes(" " + w)) continue;
      const i = w.length < 2 ? (low.startsWith(w) ? 0 : low.indexOf(" " + w) + 1) : low.indexOf(w);
      if (i >= 0) for (let k = i; k < i + w.length; k++) on[k] = true;
    }
    let out = "", open = false;
    for (let k = 0; k < label.length; k++) { if (on[k] !== open) { out += on[k] ? "<mark>" : "</mark>"; open = on[k]; } out += esc(label[k]); }
    return out + (open ? "</mark>" : "");
  }
  const recentKey = () => "vj-recent:" + (cfg.store || "app");
  // Recent picks keep their label and hint, so an agent or customer found by search can come back.
  function recents() { try { return JSON.parse(localStorage.getItem(recentKey()) || "[]").filter((x) => x && x.id); } catch { return []; } }
  function remember(it) {
    if (it.noRecent) return;
    const e = { id: idOf(it), label: it.label, hint: it.hint || "", icon: it.icon || "" };
    try { localStorage.setItem(recentKey(), JSON.stringify([e, ...recents().filter((x) => x.id !== e.id)].slice(0, 3))); } catch {}
  }

  function build() {
    if (!document.getElementById("vj-css")) document.head.insertAdjacentHTML("beforeend", `<style id="vj-css">${CSS}</style>`);
    const narrow = matchMedia("(max-width:640px)").matches;
    const ph = esc(narrow ? cfg.placeholderShort || "Search" : cfg.placeholder || "Search pages and actions");
    document.body.insertAdjacentHTML("beforeend", `<dialog class="vj" id="vj" aria-label="Search">
      <div class="vj-box"><div class="vj-in">${ICON}<input id="vj-q" type="text" role="combobox" aria-label="${ph}" aria-expanded="false" aria-controls="vj-list" aria-autocomplete="list" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go" placeholder="${ph}"><button class="vj-esc" type="button" data-vj-close aria-label="Close search"><kbd>Esc</kbd></button><button class="vj-x" type="button" data-vj-close>Cancel</button></div>
      <p class="vj-none" id="vj-none"></p>
      <div class="vj-list" id="vj-list" role="listbox" aria-label="Results"></div>
      <p class="vj-sr" id="vj-live" aria-live="polite"></p>
      <div class="vj-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span>Open anywhere with <kbd>${KEY}</kbd></span></div></div></dialog>`);
    dlg = document.getElementById("vj");
    const q = document.getElementById("vj-q"), ul = document.getElementById("vj-list");
    q.addEventListener("input", () => refresh(q.value));
    q.addEventListener("keydown", (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); move(e.key === "ArrowDown" ? 1 : -1); }
      else if (e.key === "Enter") { e.preventDefault(); pick(active); }
      else if (e.key === "Tab") e.preventDefault();
    });
    ul.addEventListener("mousemove", (e) => { const li = e.target.closest("[data-i]"); if (li && Number(li.dataset.i) !== active) mark(Number(li.dataset.i), false); });
    ul.addEventListener("click", (e) => { const li = e.target.closest("[data-i]"); if (li) pick(Number(li.dataset.i), true); });
    dlg.addEventListener("click", (e) => { if (e.target === dlg || e.target.closest("[data-vj-close]")) close(); });
    dlg.addEventListener("close", () => { clearTimeout(timer); seq++; if (from && document.contains(from)) from.focus({ preventScroll: true }); });
  }

  // Draw the list. keep: the id of the item to keep selected (late search results arriving).
  function render(items, q, words, keep) {
    list = items.filter((it) => !it.wait);
    const ul = document.getElementById("vj-list"), input = document.getElementById("vj-q");
    document.getElementById("vj-none").textContent = q && !pending && !items.some((it) => it.group !== OTHER && !it.wait) ? `Nothing matches “${q}”.` : "";
    let html = "", i = 0, n = 0;
    const keyOf = (x) => x.wait ? "\u0000wait" : x.group;
    for (const g of [...new Set(items.map(keyOf))]) {
      const rows = items.filter((x) => keyOf(x) === g);
      if (g === "\u0000wait") { for (const it of rows) html += `<div class="vj-i vj-wait" aria-hidden="true"><span class="vj-ic"></span><span class="vj-t">${esc(it.label)}</span></div>`; continue; }
      const gid = "vj-g" + n++;
      html += `<div role="group" aria-labelledby="${gid}"><div class="vj-g" id="${gid}">${esc(g || "Results")}</div>`;
      for (const it of rows) {
        const hint = it.current ? "You are here" : it.hint || "";
        html += `<div class="vj-i${it.retry ? " vj-retry" : ""}" role="option" id="vj-o${i}" data-i="${i}" aria-selected="false"><span class="vj-ic">${it.icon || ""}</span><span class="vj-t">${it.retry ? esc(it.label) : hl(it.label, words)}</span>${hint ? `<em>${esc(hint)}</em>` : ""}</div>`;
        i++;
      }
      html += `</div>`;
    }
    ul.innerHTML = html;
    ul.classList.toggle("vj-noic", !items.some((x) => x.icon));
    input.setAttribute("aria-expanded", String(list.length > 0));
    document.getElementById("vj-live").textContent = q && !pending ? (list.length ? `${list.length} ${list.length === 1 ? "result" : "results"}` : "No results") : "";
    let at = keep ? list.findIndex((it) => idOf(it) === keep) : -1;
    if (at < 0) { ul.scrollTop = 0; at = q ? 0 : Math.max(0, list.findIndex((it) => !it.current)); }
    if (list.length) mark(at, !!keep); else input.removeAttribute("aria-activedescendant");
  }
  function mark(i, scroll) {
    const ul = document.getElementById("vj-list");
    ul.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
    const li = document.getElementById("vj-o" + i);
    if (!li) return;
    active = i; li.setAttribute("aria-selected", "true");
    document.getElementById("vj-q").setAttribute("aria-activedescendant", li.id);
    if (scroll) li.scrollIntoView({ block: "nearest" });
  }
  function move(d) { moved = true; dlg.classList.add("vj-kb"); if (list.length) mark((active + d + list.length) % list.length, true); }
  function pick(i, now) {
    // Enter while a search is still out: act once it lands, on whatever is then selected.
    if (pending && !now) { pickWhenDone = true; return; }
    const it = list[i]; if (!it) return;
    if (it.retry) { refresh(lastQ, true); return; }
    remember(it); from = null; dlg.close(); setTimeout(() => it.run(), 0);
  }

  // Group, then rank: groups by their best match, rows by score, ties in the caller's order.
  function rank(items, words) {
    const scored = items.map((it, i) => ({ it, i, s: score(it, words) })).filter((x) => x.s >= 0);
    const groups = [...new Set(items.map((x) => x.group))];
    const best = (g) => Math.max(...scored.filter((x) => x.it.group === g).map((x) => x.s), -1);
    const order = [...groups].sort((a, b) => best(b) - best(a) || groups.indexOf(a) - groups.indexOf(b));
    return order.flatMap((g) => scored.filter((x) => x.it.group === g).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.it));
  }

  function refresh(raw, force) {
    const q = raw.trim(), words = q.toLowerCase().split(/\s+/).filter(Boolean), mine = ++seq;
    const all = (cfg.items() || []).filter(Boolean);
    if (q !== lastQ) { moved = false; pickWhenDone = false; }
    const keep = q === lastQ && list[active] ? idOf(list[active]) : null;
    lastQ = q;
    clearTimeout(timer); clearTimeout(slowTimer);
    if (!words.length) {
      // Empty box: recent picks first, then everything in the caller's order.
      const byId = new Map(all.map((it) => [idOf(it), it]));
      const rec = recents().map((e) => byId.get(e.id) || (cfg.revive && cfg.revive(e))).filter((it) => it && !it.current)
        .map((it) => ({ ...it, id: idOf(it), group: "Recent" }));
      const seen = new Set(rec.map(idOf));
      pending = false;
      render([...rec, ...all.filter((it) => !seen.has(idOf(it)))], q, words, keep);
      return;
    }
    const local = rank(all, words);
    const g = cfg.searchGroup || "More", asks = cfg.search && q.length >= (cfg.minSearch || 2);
    const withEmpty = (rows) => rows.some((r) => !r.wait) || !cfg.empty ? rows : [...rows, ...cfg.empty(q).map((it) => ({ ...it, group: OTHER, noRecent: true }))];
    pending = !!asks;
    render(asks ? local : withEmpty(local), q, words, keep);
    if (!asks) return;
    const waitRow = { wait: true, label: "Searching" };
    // Only a slow answer shows the "Searching" row, so a fast one does not make the list jump.
    slowTimer = setTimeout(() => { if (mine === seq && pending && dlg.open) render(cfg.searchFirst ? [waitRow, ...local] : [...local, waitRow], q, words, list[active] ? idOf(list[active]) : null); }, 350);
    timer = setTimeout(async () => {
      let more, failed = false;
      try { more = ((await cfg.search(q)) || []).map((it) => ({ ...it, group: it.group || g })); } catch { more = []; failed = true; }
      if (mine !== seq || !dlg.open) return;
      clearTimeout(slowTimer); pending = false;
      // One letter only keeps hits where a label word starts with it, like the local rule.
      const hits = more.filter((x) => score(x, words) >= 0 || q.length > 1);
      const cur = list[active];
      let rows = rank([...all, ...hits.map((h) => ({ ...h, keywords: (h.keywords || "") + " " + q.toLowerCase() }))], words);
      if (failed) rows = [...rows, { retry: true, noRecent: true, group: "Search", label: "Search failed. Try again." }];
      rows = withEmpty(rows);
      render(rows, q, words, moved && cur ? idOf(cur) : null);
      if (pickWhenDone) { pickWhenDone = false; pick(active); }
    }, force ? 0 : 120);
  }

  function open() {
    if (!cfg) return;
    if (!dlg) build();
    if (dlg.open) return;
    // Another dialog (checkout sheet, feedback) owns the screen; leave it alone.
    if ([...document.querySelectorAll("dialog[open]")].some((d) => d !== dlg)) return;
    from = document.activeElement;
    const q = document.getElementById("vj-q");
    q.value = ""; lastQ = ""; pending = false; pickWhenDone = false; dlg.classList.remove("vj-kb");
    refresh("");
    dlg.showModal();
    q.focus();
  }
  function close() { if (dlg?.open) dlg.close(); }

  document.addEventListener("keydown", (e) => {
    if (!cfg || e.isComposing) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (dlg?.open) close(); else open();
    } else if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !document.querySelector("dialog[open]")) { e.preventDefault(); open(); }
  });

  /** A header button that opens the search: "Search ⌘K" on desktop, an icon on phones. */
  function button() {
    const b = document.createElement("button");
    b.type = "button"; b.className = "vj-btn"; b.setAttribute("aria-label", `Search (${KEY})`); b.setAttribute("aria-keyshortcuts", isMac ? "Meta+K" : "Control+K");
    b.innerHTML = `<span class="vj-l">${ICON}<span class="vj-bt">Search</span></span><kbd>${KEY}</kbd>`;
    b.addEventListener("click", open);
    if (!document.getElementById("vj-css")) document.head.insertAdjacentHTML("beforeend", `<style id="vj-css">${CSS}</style>`);
    return b;
  }

  window.VernotJump = { mount(c) { cfg = c; }, open, close, button, key: KEY };
})();
