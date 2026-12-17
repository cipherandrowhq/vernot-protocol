// vernot.dev home ("Blocks", picked by Louis 16 Dec 2026).
// The hero V is 9 logo blocks, each a 4x4 cluster of cells on a 20x20 grid. Every cell is one byte of a real
// message signed in this tab with VernotChecker (checker.js, ML-DSA-44); its shade is the byte's value.
// "Change one character" edits the signed copy the way an attacker would and checks it again: refused.
// Also: the byte ruler under the hero, and the "unsigned since you opened this page" counter.
(() => {
  const C = window.VernotChecker, root = document.querySelector("[data-bkv]");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const enc = new TextEncoder();
  const fmt = v => v.toLocaleString("en-US");

  if (root && C) {
    const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
    const find = (h, n) => { outer: for (let i = 0; i + n.length <= h.length; i++) { for (let j = 0; j < n.length; j++) if (h[i + j] !== n[j]) continue outer; return i; } return -1; };
    const ready = C.makeDemo();
    const check = async bytes => {
      const d = await ready, t = performance.now();
      const r = await C.check(C.bytesToB64(bytes), "", { keys: d.keys, receiptTrust: d.receiptTrust, seen: C.newSeenList() });
      return { ok: r.verdict === "valid", ms: Math.max(1, Math.round(r.ms ?? performance.now() - t)) };
    };

    const LOGO = [[0, 0, "k"], [0, 4, "k"], [1, 0, "k"], [1, 4, "k"], [2, 1, "g"], [2, 3, "g"], [3, 1, "g"], [3, 3, "g"], [4, 2, "g"]];
    const q = s => root.querySelector(s);
    const grid = q("[data-grid]"), out = q("[data-out]"), txt = q("[data-text]"), size = q("[data-size]"), bE = q("[data-edit]"), bR = q("[data-reset]"), sr = q(".sr");
    const sign0 = out.textContent;
    const TEXT = txt.textContent.trim(), FROM = "$48.20", TO = "$98.20";
    const map = new Map();
    for (let r = 0; r < 20; r++) for (let c = 0; c < 20; c++) {
      const L = LOGO.findIndex(([lr, lc]) => lr === (r >> 2) && lc === (c >> 2));
      if (L >= 0) map.set(r * 20 + c, [0, LOGO[L][2], L]);
    }
    let order = 0;
    [...map.keys()].sort((a, b) => a - b).forEach(k => { map.get(k)[0] = order++; });
    const cells = [];
    const frag = document.createDocumentFragment();
    for (let i = 0; i < 400; i++) { const e = document.createElement("i"); if (!map.has(i)) e.className = "e"; frag.append(e); cells.push(e); }
    grid.append(frag);

    let s, from = 0;
    const say = t => { out.textContent = t; sr.textContent = t; };
    // Result lines come from the page, so translated homes say them in their own language.
    const line = (k, ms, en) => (root.querySelector(`[data-say="${k}"]`)?.textContent || en).replace("{ms}", ms);
    const paint = (bytes, changed) => map.forEach(([o, col], idx) => {
      const e = cells[idx];
      e.className = changed.has(from + o) ? "x" : col === "g" ? "g" : "";
      e.style.setProperty("--o", (0.35 + (bytes[from + o] & 255) / 255 * 0.65).toFixed(2));
      e.style.setProperty("--d", reduce.matches ? "0ms" : `${(idx / 20 | 0) * 18 + (idx % 20) * 6}ms`);
      e.style.removeProperty("--tx"); e.style.removeProperty("--ty");
    });
    const ruler = (total, at, len) => {
      const head = total - len - 2420;
      const set = (k, v) => { const el = document.querySelector(`[data-l="${k}"]`); if (el) el.textContent = `${fmt(v)} B`; };
      set("h", head); set("m", len);
      const sp = document.querySelectorAll("[data-bar] span");
      if (sp.length === 3) { sp[0].style.flexGrow = head; sp[1].style.flexGrow = Math.max(len, 160); sp[2].style.flexGrow = 2420; }
    };
    async function sign() {
      root.dataset.state = "busy"; say(sign0); txt.textContent = TEXT; bR.hidden = true; bE.hidden = false; bE.disabled = true;
      const d = await ready;
      const ex = await d.example(TEXT, { from: "refund-agent", to: "payments-agent", type: "task_request" });
      const wire = b64(ex.wire);
      s = { wire, at: find(wire, enc.encode(TEXT)) };
      from = Math.max(0, Math.min(wire.length - 144, s.at - 40));
      size.textContent = `${fmt(wire.length)} B`;
      grid.classList.remove("in", "no"); paint(wire, new Set()); void grid.offsetWidth; grid.classList.add("in");
      ruler(wire.length, s.at, enc.encode(TEXT).length);
      const r = await check(wire);
      root.dataset.state = r.ok ? "ok" : "bad";
      say(r.ok ? line("ok", r.ms, "Each block is one signed byte. Checked in {ms} ms.") : line("fail", 0, "The demo signature did not check."));
      bE.disabled = !r.ok;
    }
    bE.addEventListener("click", async () => {
      bE.disabled = true;
      const b = s.wire.slice(), changed = new Set();
      enc.encode(TEXT.replace(FROM, TO)).forEach((v, i) => { if (b[s.at + i] !== v) changed.add(s.at + i); b[s.at + i] = v; });
      const mark = document.createElement("mark"); mark.textContent = TO;
      const [a, z] = TEXT.split(FROM); txt.replaceChildren(a, mark, z);
      grid.classList.remove("in"); paint(b, changed);
      // The V stays in line: the edited byte turns red, the rest of the V greys out and the grid shakes once.
      grid.classList.remove("no"); void grid.offsetWidth;
      const r = await check(b);
      root.dataset.state = r.ok ? "ok" : "bad";
      if (!r.ok && !reduce.matches) grid.classList.add("no");
      say(r.ok ? "Unexpected: the edited copy passed." : line("bad", r.ms, "One byte changed. Refused in {ms} ms."));
      bE.hidden = true; bR.hidden = false; bR.focus();
    });
    bR.addEventListener("click", () => sign().catch(fail));
    const fail = () => { root.dataset.state = "bad"; say(line("fail", 0, "This browser blocked the in-page signing, so the V can't be drawn here.")); };
    ready.then(sign).catch(fail);
  } else if (root) {
    root.dataset.state = "bad";
    const o = root.querySelector("[data-out]"); if (o) o.textContent = "The signing code did not load.";
  }

  // Long tables on the home start closed at every width; the headline and the open/close control stay.
  // (Open in the HTML, so readers without JavaScript still see them.)
  document.querySelectorAll(".bk-levels details.fold,.bk-grow details.fold").forEach(d => { d.dataset.shut = ""; d.open = false; });

  // The reader picks a rate; the page counts from when it opened.
  const cnt = document.querySelector("[data-count]");
  if (cnt) {
    const t0 = performance.now(); let rate = 100000;
    const btns = document.querySelectorAll("[data-r]");
    btns.forEach(b => b.addEventListener("click", () => { rate = +b.dataset.r; btns.forEach(x => x.setAttribute("aria-pressed", String(x === b))); tick(); }));
    const tick = () => { cnt.textContent = fmt(Math.floor((performance.now() - t0) / 1000 * rate / 86400)); };
    tick(); setInterval(tick, reduce.matches ? 1000 : 100);
  }

  // Block towers grow in when they reach the screen.
  const io = "IntersectionObserver" in window ? new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { threshold: 0, rootMargin: "0px 0px -10% 0px" }) : null;
  document.querySelectorAll(".bk-stacks,.bk-chain").forEach(el => io ? io.observe(el) : el.classList.add("in"));
})();
