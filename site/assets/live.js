// Home live code panel (content/live.mjs): changes the code on screen, runs the open SDK on it, and shows what it returned.
(() => {
  const root = document.querySelector("[data-live]"); if (!root) return;
  const q = s => root.querySelector(s), qa = s => [...root.querySelectorAll(s)], usd = n => "$" + n.toLocaleString("en-US");
  const tabs = [...document.querySelectorAll("#live [role=tab]")], ids = tabs.map(t => t.id.slice(4));
  const st = { first: 50000, second: 10000, amount: 12400, revoked: false, tamper: "", decision: "approved" };
  let lab, booting;
  const tick = el => { el.classList.remove("hit"); void el.offsetWidth; el.classList.add("hit"); };

  const show = (id, ok, text) => {
    const o = q(`[data-out=${id}]`), code = o.querySelector("code");
    o.dataset.ok = ok; if (code.textContent !== text) { code.textContent = text; tick(o); }
  };
  const json = (r, extra = "") => `{ ok: ${r.ok}${extra} }`, ms = r => `  // ${Math.max(1, Math.round(r.ms))} ms`;
  const problems = r => (r.problems.length ? `{ ok: false, problems: [\n${r.problems.slice(0, 2).map(p => `  "${p}",`).join("\n")}\n] }` : "{ ok: true, problems: [] }") + ms(r);

  // One run at a time per tab, always ending on the latest values.
  const busy = {}, again = {};
  const go = async id => {
    if (!lab) return; if (busy[id]) { again[id] = true; return; }
    busy[id] = true; try { await RUN[id](); } finally { busy[id] = false; } if (again[id]) { again[id] = false; go(id); }
  };
  const say = (id, k, a, b) => { const v = q(`[data-verdict=${id}]`), t = v.dataset[k].replace("{a}", usd(a || 0)).replace("{b}", usd(b || 0)); if (v.textContent !== t) v.textContent = t; v.dataset.good = k === "ok"; };
  const RUN = {
    async delegation() {
      const r = await lab.delegation(st.first, st.second, st.amount, st.revoked);
      const bad = r.ok ? "" : r.reason === "delegation_untrusted" ? "second" : "amount";
      for (const k of ["first", "second", "amount"]) q(`[data-lim=${k}]`).classList.toggle("bad", k === bad);
      say("delegation", r.ok ? "ok" : st.revoked ? "off" : st.second > st.first ? "wide" : "over", st.amount, Math.min(st.first, st.second));
      show("delegation", r.ok, json(r, r.ok ? "" : `,\n  reason: "${r.reason}",\n  detail: "${r.detail}"`) + ms(r));
    },
    async handoffs() {
      const h = st.tamper, r = await lab.checkRun(h), rows = qa("[data-recs=handoffs] li");
      rows.forEach((li, i) => { li.classList.toggle("gone", (h === "remove" && i === 1) || (h === "cut" && i === 3)); li.classList.toggle("bad", !r.ok && ((h === "remove" && i === 2) || (h === "swap" && (i === 1 || i === 2)) || (h === "edit" && i === 1))); });
      (h === "swap" ? [0, 2, 1, 3] : [0, 1, 2, 3]).forEach((o, i) => (rows[i].style.order = o));
      say("handoffs", r.ok ? "ok" : "bad");
      show("handoffs", r.ok, problems(r));
    },
    async approvals() {
      const r = await lab.approval(st.decision), rows = qa("[data-recs=approvals] li"), no = st.decision;
      rows[1].classList.toggle("gone", no === "none"); rows[1].classList.toggle("bad", no === "denied"); rows[2].classList.toggle("bad", !r.ok);
      const h = [r.hashes[0], no === "none" ? "" : r.hashes[1], r.hashes.at(-1)]; rows.forEach((li, i) => (li.querySelector("[data-hash]").textContent = h[i].slice(0, 8)));
      say("approvals", r.ok ? "ok" : no === "none" ? "none" : "denied");
      show("approvals", r.ok, problems(r));
    },
  };

  // ---- the code and the picture follow the controls at once; the check follows a moment later
  const paint = () => {
    for (const k of ["first", "second", "amount"]) {
      const b = q(`[data-v=${k}]`), li = q(`[data-lim=${k}]`); if (b.textContent !== String(st[k])) { b.textContent = st[k]; tick(b); }
      li.querySelector("[data-amt]").textContent = usd(st[k]); li.style.setProperty("--w", Math.min(1, st[k] / 60000));
    }
    q("[data-lim=second]").classList.toggle("off", st.revoked);
    for (const i of qa("[data-r]")) { i.style.setProperty("--k", (i.value - i.min) / (i.max - i.min)); i.setAttribute("aria-valuetext", usd(+i.value)); i.nextElementSibling.textContent = usd(+i.value); }
  };
  for (const i of qa("[data-r]")) {
    i.addEventListener("input", () => { st[i.dataset.r] = +i.value; paint(); go("delegation"); });
    i.addEventListener("pointerdown", () => i.classList.add("by-hand")); i.addEventListener("keydown", () => i.classList.remove("by-hand"));
  }
  const rv = q("[data-revoke]"); rv.addEventListener("click", () => { st.revoked = !st.revoked; rv.setAttribute("aria-pressed", st.revoked); rv.textContent = st.revoked ? rv.dataset.on : rv.dataset.off; paint(); go("delegation"); });
  const NOTE = { "": "// the copy is untouched", edit: 'records[1].rate = "$1.41";', remove: "records.splice(1, 1);", swap: "swap(records, 1, 2);", cut: "records.pop();" };
  const pick = (attr, fn) => { const all = qa(`[data-${attr}]`).filter(b => b.tagName === "BUTTON"); for (const b of all) b.addEventListener("click", () => { all.forEach(x => x.setAttribute("aria-pressed", x === b)); fn(b.dataset[attr]); }); };
  pick("tamper", v => { st.tamper = v; const n = q("span[data-tamper]"); n.textContent = NOTE[v]; n.className = v ? "bad" : "c"; tick(n); q("[data-rate]").textContent = v === "edit" ? "$1.41" : "$2.41"; go("handoffs"); });
  pick("decision", v => { st.decision = v; const b = q("[data-v=decision]"); q("[data-ask]").classList.toggle("gone", v === "none"); if (v !== "none") { b.textContent = `"${v}"`; tick(b); } q("[data-dec]").textContent = v === "none" ? "no decision on record" : `${v} by jane@acme`; go("approvals"); });

  // ---- tabs (click, arrows, Home, End, and the page's old #delegation and #handoffs links)
  const open = (i, focus) => {
    tabs.forEach((t, j) => { t.setAttribute("aria-selected", i === j); t.tabIndex = i === j ? 0 : -1; });
    qa(".lc-p").forEach((p, j) => { p.classList.toggle("on", i === j); p.classList.toggle("past", j < i); p.inert = i !== j; });
    if (focus) tabs[i].focus(); go(ids[i]);
  };
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => open(i));
    t.addEventListener("keydown", e => { const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key]; if (j === undefined) return; e.preventDefault(); open((j + tabs.length) % tabs.length, true); });
  });
  const hash = () => { const i = { "#delegation": 0, "#handoffs": 1, "#controls": 2 }[location.hash]; if (i !== undefined) open(i); }; addEventListener("hashchange", hash); hash(); paint();

  const boot = () => booting ??= new Promise((ok, no) => { const s = document.createElement("script"); s.src = root.dataset.lab; s.onload = ok; s.onerror = no; document.head.append(s); }).then(async () => {
    lab = await window.LiveLab.createLab(); const h = await lab.handoffs();
    qa("[data-recs=handoffs] li").forEach((li, i) => (li.querySelector("[data-hash]").textContent = h[i].hash.slice(0, 8)));
    root.classList.add("ready"); for (const id of ids) go(id);
  }).catch(() => { for (const id of ids) show(id, "", "// This browser blocked the check. The code above runs in Node, Deno and Workers too."); });
  const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { io.disconnect(); boot(); } }, { rootMargin: "600px" }); io.observe(root);
})();
