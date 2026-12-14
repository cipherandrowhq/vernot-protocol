// Help center search (help.html): loads help-index.json once and ranks page sections and posts
// as you type. Every word must match somewhere; titles and headings count most. ?q= is kept in the URL.
{
  const input = document.getElementById("help-q");
  if (input) {
    const base = new URL(document.querySelector(".brand").getAttribute("href").replace(/index\.html$/, ""), location.href);
    const list = document.querySelector(".help-results"), status = document.querySelector(".help-status");
    const topics = document.querySelector(".help-topics"), filter = document.querySelector(".help-filter");
    const esc = s => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    const norm = s => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
    let index = null, loading = null, kind = "";

    const load = () => loading ??= fetch(new URL("help-index.json", base)).then(r => {
      if (!r.ok) throw new Error(r.status);
      return r.json();
    }).then(d => { index = d.map(e => ({ ...e, nt: norm(e.t), ns: norm(e.s || ""), nx: norm(e.x) })); });

    const score = (e, words) => {
      let s = 0;
      for (const w of words) {
        if (e.nt.includes(w)) s += 8;
        else if (e.ns.includes(w)) s += 6;
        else if (e.nx.includes(w)) s += 1 + Math.min(3, e.nx.split(w).length - 2);
        else return 0;
      }
      if (words.length > 1 && (e.nt + " " + e.ns + " " + e.nx).includes(words.join(" "))) s += 6;
      return s + (e.k === "doc" ? 2 : 0);
    };
    // A short piece of the text around the first matching word, with the words marked.
    const snippet = (e, words) => {
      const i = Math.max(0, Math.min(...words.map(w => { const j = e.nx.indexOf(w); return j < 0 ? Infinity : j; })));
      const from = i === Infinity || i < 60 ? 0 : e.x.lastIndexOf(" ", i - 50) + 1;
      let t = e.x.slice(from, from + 190);
      if (from + 190 < e.x.length) t = t.replace(/\s+\S*$/, "") + "…";
      if (from > 0) t = "…" + t;
      const ws = words.filter(w => w.length > 1).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      if (!ws.length) return esc(t);
      // Split on the words first, then escape each part, so marks never land inside an entity.
      return t.split(new RegExp(`(${ws.join("|")})`, "gi")).map((part, i) => i % 2 ? `<mark>${esc(part)}</mark>` : esc(part)).join("");
    };

    const tocs = [...document.querySelectorAll(".toc-side, .toc-m")], toc = tocs.length ? { set hidden(v) { tocs.forEach(t => { t.hidden = v; }); } } : null, suggest = document.querySelector(".help-suggest");
    const chips = [...filter.querySelectorAll("button")];
    const label = { "": "All", doc: "Docs", blog: "Blog" };
    let sel = -1;
    const mark = i => {
      const a = [...list.querySelectorAll("a")];
      a.forEach((x, j) => x.classList.toggle("on", j === i));
      sel = i;
      if (a[i]) a[i].scrollIntoView({ block: "nearest" });
    };
    const render = () => {
      const q = input.value.trim();
      const words = norm(q).split(/\s+/).filter(Boolean);
      const url = new URL(location.href);
      q ? url.searchParams.set("q", q) : url.searchParams.delete("q");
      kind && q ? url.searchParams.set("type", kind) : url.searchParams.delete("type");
      history.replaceState(null, "", url);
      if (!words.length) {
        list.hidden = true; filter.hidden = true; suggest.hidden = true; topics.hidden = false; status.textContent = "";
        if (toc) toc.hidden = false;
        return;
      }
      if (!index) { status.textContent = "Loading…"; return; }
      const all = index.map(e => [score(e, words), e]).filter(([s]) => s).sort((a, b) => b[0] - a[0]);
      const count = { "": all.length, doc: 0, blog: 0 };
      for (const [, e] of all) count[e.k]++;
      for (const c of chips) { c.textContent = `${label[c.dataset.k]} ${count[c.dataset.k]}`; c.disabled = !count[c.dataset.k] && c.dataset.k !== kind; }
      const hits = all.filter(([, e]) => !kind || e.k === kind);
      // At most 3 sections from one page.
      const per = {}, shown = [];
      for (const [, e] of hits) {
        if ((per[e.p] = (per[e.p] || 0) + 1) > 3) continue;
        shown.push(e);
        if (shown.length === 25) break;
      }
      const none = !all.length;
      filter.hidden = none; suggest.hidden = !none; topics.hidden = !none; list.hidden = !shown.length;
      if (toc) toc.hidden = !none;
      if (none) status.innerHTML = `Nothing matches “${esc(q)}”. Try fewer words or a topic below.`;
      else if (!shown.length) status.innerHTML = `No ${label[kind].toLowerCase()} results. <button type="button" class="linkish" data-k="">Show all ${all.length}</button>`;
      else status.textContent = `${shown.length < hits.length ? `Top ${shown.length} of ${hits.length}` : shown.length} result${shown.length === 1 ? "" : "s"} for “${q}”`;
      list.innerHTML = shown.map(e => {
        const href = new URL(e.p + (e.a ? "#" + e.a : ""), base).href;
        const where = e.k === "blog" ? "Blog" : "Docs";
        return `<li><a href="${href}"><span class="where">${e.k === "blog" ? where : `${where} · ${esc(e.t)}`}</span><b>${esc(e.s && e.s !== "Questions" ? e.s : e.s ? e.t + ", questions" : e.t)}</b><span class="x">${snippet(e, words)}</span></a></li>`;
      }).join("");
      sel = -1;
    };
    const pick = k => {
      kind = k;
      for (const x of chips) x.setAttribute("aria-pressed", String(x.dataset.k === k));
      render();
    };
    let timer;
    const go = () => { clearTimeout(timer); timer = setTimeout(render, 80); };
    input.addEventListener("input", () => { if (!index) load().then(render, fail); go(); });
    input.addEventListener("focus", () => { load().catch(fail); }, { once: true });
    input.form.addEventListener("submit", e => { e.preventDefault(); const a = list.querySelectorAll("a")[Math.max(0, sel)]; if (a) location.href = a.href; });
    input.addEventListener("keydown", e => {
      const n = list.querySelectorAll("a").length;
      if (!n || list.hidden) return;
      if (e.key === "ArrowDown") { e.preventDefault(); mark((sel + 1) % n); }
      else if (e.key === "ArrowUp") { e.preventDefault(); mark((sel - 1 + n) % n); }
    });
    filter.addEventListener("click", e => { const b = e.target.closest("button"); if (b) pick(b.dataset.k); });
    status.addEventListener("click", e => { const b = e.target.closest("button[data-k]"); if (b) pick(b.dataset.k); });
    suggest.addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; input.value = b.textContent; load().then(render, fail); render(); input.focus(); });
    // On this page the header search shortcut focuses the page's own box.
    window.addEventListener("keydown", e => {
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !/input|textarea|select/i.test(document.activeElement.tagName))) {
        e.preventDefault(); e.stopImmediatePropagation(); input.focus(); input.select();
      }
    }, true);
    document.querySelector(".search-btn")?.addEventListener("click", e => { e.stopImmediatePropagation(); input.focus(); input.scrollIntoView({ block: "center" }); }, true);
    function fail() { status.textContent = "Search could not load. Use the topics below."; topics.hidden = false; list.hidden = true; filter.hidden = true; if (toc) toc.hidden = false; }

    const params = new URL(location.href).searchParams, q = params.get("q");
    if (["doc", "blog"].includes(params.get("type"))) pick(params.get("type"));
    if (q) { input.value = q; load().then(render, fail); render(); }
  }
}
