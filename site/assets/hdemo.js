// Home page demo: one signed purchase order travels from the buyer agent to the supplier agent. Send it, tamper with it
// in flight, or replay an old copy. The story is staged; the checks are real: VernotChecker (checker.js) signs with demo
// keys and checks in the browser, and Tamper patches the changed words into the signed bytes.
(() => {
  const C = window.VernotChecker, root = document.querySelector("[data-hdemo]");
  if (!root || !C) return;
  const FROM = "buyer-agent", TO = "supplier-agent";
  const TEXT = "Order 40 pallets of SKU 1182 for Dock 7 on Friday.";
  const SWAPS = [["40", "90"], ["1182", "4182"], ["Dock 7", "Dock 2"]];
  const enc = new TextEncoder();
  const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const find = (h, n) => { outer: for (let i = 0; i + n.length <= h.length; i++) { for (let j = 0; j < n.length; j++) if (h[i + j] !== n[j]) continue outer; return i; } return -1; };
  const q = s => root.querySelector(s);
  const lane = q("[data-lane]"), pkt = q("[data-pkt]"), thief = q("[data-thief]"), from = q("[data-from]"), to = q("[data-to]"), line = q(".hd-line");
  const vh = q("[data-vh]"), vs = q("[data-vs]"), ul = q("[data-checks]"), live = q("[role=status]"), msg = q("[data-msg]");
  const bSend = q("[data-send]"), bTamper = q("[data-tamper]"), bReplay = q("[data-replay]"), bsig = q("[data-bsig]");
  const btns = [bSend, bTamper, bReplay];
  const rm = matchMedia("(prefers-reduced-motion: reduce)");
  let demo, signed, run = 0;

  // A run that was replaced stops at its next wait or animation: those never resolve for it.
  const hold = new Promise(() => {}), moving = new Set();
  const wait = ms => { const r = run; return new Promise(f => setTimeout(f, rm.matches ? 0 : ms)).then(() => (r === run ? undefined : hold)); };
  const anim = (el, kf, ms, ease = "cubic-bezier(.2,.7,.2,1)") => {
    const r = run, end = () => { if (r !== run) return hold; Object.assign(el.style, kf[kf.length - 1]); };
    if (rm.matches || !el.animate) return Promise.resolve().then(end);
    const a = el.animate(kf, { duration: ms, easing: ease, fill: "forwards" });
    moving.add(a);
    return a.finished.then(() => { moving.delete(a); const h = end(); a.cancel(); return h; }, () => { moving.delete(a); return hold; });
  };
  const T = ([x, y]) => `translate(${x}px,${y}px)`;
  // Where the message card sits for a node: above it on wide screens, below it when the lane is a column.
  const spot = node => {
    const L = lane.getBoundingClientRect(), d = node.querySelector(".hd-dot").getBoundingClientRect(), w = pkt.offsetWidth, h = pkt.offsetHeight;
    if (getComputedStyle(lane).gridTemplateColumns.split(" ").length < 2) return [0, d.bottom - L.top + 12];
    return [Math.max(0, Math.min(L.width - w, d.left - L.left + d.width / 2 - w / 2)), Math.max(0, d.top - L.top - h - 20)];
  };

  // Paint the message, with the words that change marked so the eye goes straight to them.
  function paint(tampered) {
    msg.textContent = "";
    let rest = TEXT;
    const parts = [];
    for (const [a, b] of SWAPS) { const i = rest.indexOf(a); parts.push([rest.slice(0, i), false], [tampered ? b : a, true]); rest = rest.slice(i + a.length); }
    parts.push([rest, false]);
    for (const [t, m] of parts) { if (!t) continue; if (m) { const k = document.createElement("span"); k.className = "hd-val"; k.textContent = t; msg.append(k); } else msg.append(t); }
  }
  // The three values roll from the real digits to the changed ones.
  async function morph(ms) {
    const vals = [...msg.querySelectorAll(".hd-val")], to2 = SWAPS.map(s => s[1]), from2 = SWAPS.map(s => s[0]);
    if (rm.matches) { vals.forEach((v, i) => { v.textContent = to2[i]; v.classList.add("x"); }); return; }
    const n = 12;
    for (let s = 1; s <= n; s++) {
      vals.forEach((v, i) => { v.classList.add("x"); const b = to2[i]; v.textContent = [...b].map((c, k) => (k / b.length < s / n ? c : /\d/.test(c) ? String((Math.random() * 10) | 0) : from2[i][k] ?? c)).join(""); });
      await wait(ms / n);
    }
    vals.forEach((v, i) => { v.textContent = to2[i]; });
  }

  async function sign() {
    if (signed && Date.now() - signed.t < 4 * 60_000) return signed; // inside the 5 minute freshness window
    const ex = await demo.example(TEXT, { from: FROM, to: TO, type: "task_request" });
    const wire = b64(ex.wire);
    q(".hd-bytes").textContent = `${wire.length.toLocaleString("en-US")} bytes, signed with ML-DSA-44`;
    return (signed = { wire, receipt: ex.receipt, at: find(wire, enc.encode(TEXT)), t: Date.now() });
  }
  const check = (bytes, seen) => C.check(C.bytesToB64(bytes), "", { keys: demo.keys, receiptTrust: demo.receiptTrust, seen: seen || C.newSeenList() });
  const tamperedBytes = g => { let text = TEXT; for (const [a, b] of SWAPS) text = text.replace(a, b); const b = g.wire.slice(); if (g.at >= 0) b.set(enc.encode(text), g.at); return b; };

  function load() {
    run++;
    for (const a of moving) a.cancel();
    paint(false); q("[data-pid]").textContent = "";
    pkt.classList.remove("bad", "old"); thief.style.opacity = 0; bsig.classList.remove("on");
    from.classList.remove("ok", "no"); to.classList.remove("ok", "no"); line.classList.remove("flow");
    root.dataset.state = "idle"; ul.textContent = "";
    vh.textContent = "Press a button to send the order.";
    vs.textContent = `${TO} checks the signature, the key and freshness before it acts.`;
    btns.forEach(b => { b.disabled = false; });
    lane.style.setProperty("--pad", pkt.offsetHeight + 34 + "px"); // room for the message card above the nodes
    pkt.style.opacity = 1; pkt.style.transform = T(spot(from));
  }

  // kind: "send" | "tamper" | "replay"
  async function go(kind) {
    load();
    const my = run;
    btns.forEach(b => { b.disabled = true; });
    root.dataset.state = "run";
    vh.textContent = "Signing on the sender's own machine…"; live.textContent = "Sending.";
    try { await ready; } catch { vh.textContent = "Demo blocked"; vs.textContent = "Your browser blocked the in page crypto. Try another browser."; return; }
    const g = await sign();
    // A replay is the same signed bytes arriving a second time: the first copy was accepted earlier.
    const seen = C.newSeenList();
    if (kind === "replay") await check(g.wire, seen);
    if (my !== run) return;
    const p1 = spot(from), p2 = spot(to);
    q("[data-pid]").textContent = "";
    if (kind === "replay") { pkt.classList.add("old"); vh.textContent = "A copy of an order the supplier already accepted."; vs.textContent = "Someone records it and sends the same signed bytes again."; }
    await anim(pkt, [{ transform: T(p1) }, { transform: T(p1) + " scale(1.04)" }, { transform: T(p1) }], 300);
    bsig.classList.add("on");
    if (kind !== "replay") { vh.textContent = "Signed with ML-DSA-44. On its way."; vs.textContent = "The key never leaves the sender."; }
    await wait(450);
    line.classList.add("flow");
    if (kind === "tamper") {
      const mid = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
      await anim(pkt, [{ transform: T(p1) }, { transform: T(mid) }], 800);
      if (my !== run) return;
      const L = lane.getBoundingClientRect(), P = pkt.getBoundingClientRect();
      thief.style.left = Math.max(0, Math.min(L.width - thief.offsetWidth, P.left - L.left + P.width / 2 - thief.offsetWidth / 2)) + "px";
      thief.style.top = P.bottom - L.top + 10 + "px";
      await anim(thief, [{ opacity: 0, transform: "translateY(14px)" }, { opacity: 1, transform: "none" }], 260);
      vh.textContent = "Someone changes the quantity, item and dock on the way."; vs.textContent = ""; live.textContent = vh.textContent;
      await morph(700);
      if (my !== run) return;
      pkt.classList.add("bad"); await wait(350);
      anim(thief, [{ opacity: 1 }, { opacity: 0 }], 250);
      await anim(pkt, [{ transform: T(mid) }, { transform: T(p2) }], 800);
    } else await anim(pkt, [{ transform: T(p1) }, { transform: T(p2) }], 1300);
    line.classList.remove("flow");
    if (my !== run) return;
    vh.textContent = `${TO} checks it…`;
    const res = await check(kind === "tamper" ? tamperedBytes(g) : g.wire, seen);
    if (my !== run) return;
    const good = res.verdict === "valid", ms = Math.max(1, Math.round(res.ms));
    to.classList.add(good ? "ok" : "no"); root.dataset.state = good ? "ok" : "bad";
    if (good) { vh.textContent = "Verified. Exactly as sent."; vs.textContent = `Right sender, nothing changed, not a replay. Checked in ${ms} ms.`; }
    else if (kind === "replay") { vh.textContent = "Refused. Already seen."; vs.textContent = `${TO} keeps a list of what it has accepted and refuses a second copy, so the order is not placed twice.`; }
    else { vh.textContent = "Refused. Nothing ordered."; vs.textContent = `The signature no longer matches the message, so ${TO} never acts on it. Checked in ${ms} ms.`; }
    live.textContent = `${vh.textContent} ${vs.textContent}`;
    ul.textContent = "";
    for (const c of res.checks.filter(c => ["signature", "key", "fresh", "repeat"].includes(c.id))) {
      const li = document.createElement("li"), pass = c.state === "pass", i = document.createElement("i"), t = document.createElement("span");
      i.textContent = pass ? "✓" : "✕"; t.textContent = pass ? c.label : `${c.label}: ${c.detail.split(".")[0]}.`; if (!pass) t.className = "f";
      li.append(i, t); ul.append(li);
      await anim(li, [{ opacity: 0 }, { opacity: 1 }], 200);
    }
    if (my === run) btns.forEach(b => { b.disabled = false; });
  }

  bSend.addEventListener("click", () => go("send"));
  bTamper.addEventListener("click", () => go("tamper"));
  bReplay.addEventListener("click", () => go("replay"));
  // Keep the card on its node when the layout changes (rotation, resize), unless it is moving.
  let rz; addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { if (bSend.disabled) return; lane.style.setProperty("--pad", pkt.offsetHeight + 34 + "px"); pkt.style.transform = T(spot(to.classList.contains("ok") || to.classList.contains("no") ? to : from)); }, 120); });
  load();
  const ready = C.makeDemo().then(d => { demo = d; return sign(); });
  ready.catch(() => { vh.textContent = "Demo blocked"; vs.textContent = "Your browser blocked the in page crypto. Try another browser."; });
})();
