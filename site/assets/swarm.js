// Robots page: a live warehouse fleet. fleet-control signs every order with ML-DSA-44 in the browser and
// each robot runs VernotChecker (checker.js) on what reaches it. The visitor plays the attacker on the radio.
(() => {
  const SIG = 2420, KID = 32; // ML-DSA-44 signature and key ID sizes at the end of an NQ2 message
  const ROBOTS = ["amr-1", "amr-2", "amr-3", "amr-4"];
  const ATTACKS = [
    { id: "edit", label: "Change the order", via: "tower", tag: "edited",
      tries: "Catch fleet-control's next order on the radio and change its destination to the people zone.",
      gap: "Plain messages can be edited by any relay, broker or log in between. TLS only covers one hop." },
    { id: "replay", label: "Replay an order", via: "rogue", tag: "replay",
      tries: "Record the last order this robot ran and send it again.",
      gap: "A copied valid order looks new every time. Nothing in it says it was already used." },
    { id: "spoof", label: "Pose as fleet-control", via: "rogue", tag: "spoofed",
      tries: "Sign your own order and put fleet-control's key ID on it as the sender.",
      gap: "A \"from\" field is only text. Anyone can type the operator's name." },
    { id: "ownkey", label: "Use your own key", via: "rogue", tag: "own key",
      tries: "Sign the order properly, with a key you just made.",
      gap: "On an open ROS 2 topic, anyone on the network can publish." },
    { id: "otherfleet", label: "Use another fleet's key", via: "rogue", tag: "other fleet",
      tries: "Sign with a real, registered key from Other Fleet Co.",
      gap: "With one shared credential, every operator can drive every robot." },
    { id: "stolen", label: "Use a stolen key", via: "rogue", tag: "stolen key",
      tries: "Sign with the old laptop key of fleet-control's operator. It was reported stolen and revoked yesterday.",
      gap: "A leaked password or key keeps working until every robot is updated." },
    { id: "recorded", label: "Play yesterday's order", via: "rogue", tag: "yesterday",
      tries: "Send a real order fleet-control signed yesterday.",
      gap: "A recorded order from yesterday looks the same as one sent now." },
    { id: "backdate", label: "Change the time", via: "rogue", tag: "re-dated",
      tries: "Take yesterday's order and rewrite its time to now.",
      gap: "If the time is not signed, anyone can make an old order look fresh." },
    { id: "redirect", label: "Send to the wrong robot", via: "tower", tag: "redirected",
      tries: "Take an order signed for another robot and steer it to this one.",
      gap: "An order for one robot could be pointed at another." },
    { id: "strip", label: "Strip the signature", via: "rogue", tag: "unsigned",
      tries: "Remove the signature and send the bare order.",
      gap: "Systems where signing is optional accept the unsigned copy." },
    { id: "forge", label: "Forge the signature", via: "rogue", tag: "forged",
      tries: "Put fleet-control's key ID on your order and fill the signature with guessed bytes.",
      gap: "Guessing an ML-DSA-44 signature is not feasible, even with a quantum computer." },
  ];
  const WHY = {
    bad_signature: "The signature does not match these bytes and this key.",
    replay: "This exact order already ran here. A robot acts on each one once.",
    key_unknown: "No key with this ID is registered. It could be anyone.",
    sender_not_allowed: "The key is real, but it is not on this robot's allow list.",
    key_revoked: "The key was revoked, so its signatures no longer count.",
    stale: "Signed outside the 5 minute window. Fine as a record, too old to act on.",
    not_for_this_robot: "The order is signed for a different robot.",
    unsigned: "There is no signature, so nothing proves who wrote it.",
    unreadable: "The robot could not read this message.",
  };

  const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const find = (h, n) => { outer: for (let i = 0; i + n.length <= h.length; i++) { for (let j = 0; j < n.length; j++) if (h[i + j] !== n[j]) continue outer; return i; } return -1; };
  const hexBytes = h => Uint8Array.from(h.match(/../g), x => parseInt(x, 16));

  async function create(C) {
    const demo = await C.makeDemo(), ids = demo.robotIds, enc = new TextEncoder();
    const seen = Object.fromEntries(ROBOTS.map(r => [r, C.newSeenList()])), last = {};
    const order = (robot, text, opt = {}) => demo.robot(text, { by: "operator", to: robot, ...opt });
    const edit = (w, fn) => { const b = b64(w); fn(b); return C.bytesToB64(b); };
    const setKid = (b, id) => b.set(hexBytes(id), b.length - SIG - KID);
    const setTime = (b, text, ms) => { // the uint64 BE time sits 10 bytes before the content
      const at = find(b, enc.encode(text)) - 10, v = new DataView(b.buffer, b.byteOffset);
      v.setUint32(at, Math.floor(ms / 2 ** 32)); v.setUint32(at + 4, ms >>> 0);
    };
    const DAY = 26 * 3600_000;

    async function deliver(robot, wire) {
      const res = await C.check(wire, undefined, { keys: demo.keys, seen: seen[robot] });
      const rows = res.checks.filter(c => c.id !== "receipt").map(c => ({ label: c.label, state: c.state, detail: c.detail }));
      const out = (ok, reason, detail) => { if (ok) last[robot] = wire; return { ok, reason, detail: detail ?? WHY[reason] ?? "", res, rows }; };
      if (res.verdict === "unsigned") return out(false, "unsigned");
      if (res.verdict === "unreadable") return out(false, "unreadable", res.summary);
      const bad = res.checks.find(c => c.state === "fail") ?? res.checks.find(c => c.state === "warn");
      if (bad) {
        const reason = { key: "key_unknown", signature: "bad_signature", status: "key_revoked", fresh: "stale", repeat: "replay", recipient: "not_for_this_robot" }[bad.id] ?? "unreadable";
        return out(false, reason, reason === "replay" ? WHY.replay : bad.detail);
      }
      const mine = res.wire?.recipient === ids[robot], allowed = res.signer?.keyId === ids.operator;
      rows.push({ label: "Addressed to this robot", state: mine ? "pass" : "fail", detail: mine ? `Only ${robot}.` : WHY.not_for_this_robot });
      if (mine) rows.push({ label: "Sender on allow list", state: allowed ? "pass" : "fail", detail: allowed ? "fleet-control is the only key this robot obeys." : `${res.signer?.agentId} (${res.signer?.owner}) is not on it.` });
      if (!mine) return out(false, "not_for_this_robot");
      if (!allowed) return out(false, "sender_not_allowed", `Signed by ${res.signer?.agentId} (${res.signer?.owner}). This robot obeys only fleet-control.`);
      return out(true, "ok", "Signed by fleet-control for this robot, unchanged, fresh and first seen.");
    }

    async function attack(id, robot, T = "goto B3", X = "goto W1") {
      const other = ROBOTS[(ROBOTS.indexOf(robot) + 1) % ROBOTS.length];
      switch (id) {
        case "edit": { const w = await order(robot, T); return { wire: edit(w, b => b.set(enc.encode(X), find(b, enc.encode(T)))), text: X }; }
        case "replay": {
          if (last[robot]) return { wire: last[robot], text: null };
          const w = await order(robot, T); // nothing recorded yet: fleet-control sends one first
          return { wire: w, text: T, primed: await deliver(robot, w) };
        }
        case "spoof": return { wire: edit(await demo.robot(X, { by: "stranger", to: robot }), b => setKid(b, ids.operator)), text: X };
        case "ownkey": return { wire: await demo.robot(X, { by: "stranger", to: robot }), text: X };
        case "otherfleet": return { wire: await demo.robot(X, { by: "fleet-b", to: robot }), text: X };
        case "stolen": return { wire: await demo.robot(X, { by: "operator-laptop", to: robot }), text: X };
        case "recorded": return { wire: await order(robot, T, { ageMs: DAY }), text: T };
        case "backdate": return { wire: edit(await order(robot, T, { ageMs: DAY }), b => setTime(b, T, Date.now() - 500)), text: T };
        case "redirect": return { wire: await order(other, T), text: T, other };
        case "strip": return { wire: await order(robot, X, { unsigned: true }), text: X };
        case "forge": return { wire: edit(await demo.robot(X, { by: "stranger", to: robot }), b => { setKid(b, ids.operator); crypto.getRandomValues(b.subarray(b.length - SIG)); }), text: X };
      }
      throw new Error("unknown attack " + id);
    }
    return { deliver, attack, order, ids };
  }

  window.VernotFleet = { ROBOTS, ATTACKS, WHY, create };
  if (typeof document === "undefined") return;

  // ---------- page ----------
  const root = document.querySelector("[data-fleet]"), C = window.VernotChecker;
  if (!root || !C) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const COL = { ok: "#3ddc84", bad: "#ff5a6e", acc: "#ff6a1f", warn: "#f5c542", ink: "#e9ebf0", soft: "#7d8594", dim: "#3a404c" };
  const RL = "ABCDEFG";
  const short = h => h ? h.slice(0, 6) + "…" : "none";

  root.innerHTML = `
<div class="fl-top">
  <span class="fl-live"><i></i>Live fleet</span>
  <span class="fl-stats"><span><b data-k="ok">0</b> orders verified</span><span><b data-k="bad">0</b> attacks refused</span><span><b data-k="tried">0</b>/${ATTACKS.length} attacks tried</span></span>
  <span class="fl-hint">Tap a robot to target it, or the floor to send it there.</span>
  <button type="button" class="fl-pause" aria-pressed="false">Pause</button>
</div>
<div class="fl-stage"><canvas role="img" aria-label="Top view of a warehouse: fleet-control sends signed orders to four robots, amr-1 to amr-4. A rogue radio sends your attacks."></canvas></div>
<div class="fl-story">
  <div class="fl-verdict" data-state="wait"><b class="fl-vh">Watching amr-2</b><span class="fl-vs">Pick an attack. The robot's answer appears here.</span></div>
  <dl class="fl-why" hidden></dl>
</div>
<div class="fl-panel">
  <section class="fl-attack" aria-label="Attacks">
    <div class="fl-h"><span>You are the attacker</span><span class="fl-tgt" role="radiogroup" aria-label="Target robot"></span></div>
    <div class="fl-atks"></div>
  </section>
  <section class="fl-inspect" aria-label="Robot inspector">
    <div class="fl-h"><span>Inspector · <b class="fl-iname">amr-2</b></span><span class="fl-ikey"></span></div>
    <ul class="fl-checks"><li class="s-skip"><span class="fl-ic">–</span><b>No message yet</b><span></span></li></ul>
  </section>
</div>
<ol class="fl-feed" aria-label="Fleet log"></ol>
<div class="sr" role="status" aria-live="polite"></div>`;
  const q = s => root.querySelector(s);
  const canvas = q("canvas"), ctx = canvas.getContext("2d"), live = q("[role=status]");
  let fleet, L, robots = [], packets = [], floats = [], ghosts = [], rings = [], selected = "amr-2", paused = false, visible = true, t0 = performance.now(), nextOrder = 1500;
  const counts = { ok: 0, bad: 0 }, tried = new Set();

  // World layout: wide on desktop, tall on phones. Every grid line is an aisle; racks fill the cells.
  function layout(wide) {
    const W = wide ? 960 : 480, H = wide ? 500 : 560;
    const cols = wide ? [210, 352, 494, 636, 778, 920] : [48, 176, 304, 432];
    const rows = wide ? [58, 188, 318, 448] : [170, 340, 510];
    const tower = wide ? { x: 82, y: 150 } : { x: 100, y: 58 }, rogue = wide ? { x: 82, y: 370 } : { x: 380, y: 58 };
    const zone = wide ? { c: 3, r: 1 } : { c: 1, r: 0 };
    const racks = [];
    for (let c = 0; c + 1 < cols.length; c++) for (let r = 0; r + 1 < rows.length; r++) if (c !== zone.c || r !== zone.r) racks.push({ x: cols[c] + 20, y: rows[r] + 20, w: cols[c + 1] - cols[c] - 40, h: rows[r + 1] - rows[r] - 40 });
    const zr = { x: cols[zone.c] + 16, y: rows[zone.r] + 16, w: cols[zone.c + 1] - cols[zone.c] - 32, h: rows[zone.r + 1] - rows[zone.r] - 32 };
    return { W, H, cols, rows, tower, rogue, racks, zone: zr, zcell: zone, wide };
  }
  const node = (c, r) => ({ c, r, x: L.cols[c], y: L.rows[r], name: RL[r] + (c + 1) });
  const nodeByName = n => { const r = RL.indexOf(n[0]), c = +n.slice(1) - 1; return r >= 0 && c >= 0 && c < L.cols.length && r < L.rows.length ? node(c, r) : null; };
  const route = (from, to) => [{ x: to.x, y: from.y }, { x: to.x, y: to.y }];
  const zoneCenter = () => ({ x: L.zone.x + L.zone.w / 2, y: L.zone.y + L.zone.h / 2 });
  // Where an order would send a robot: a floor node, or the people zone for W1.
  function wanted(bot, text) {
    const m = /^goto (\w\d)$/.exec(text || ""); if (!m) return null;
    if (m[1] === "W1") { const n = node(L.zcell.c, L.zcell.r); return [...route(bot, n), zoneCenter()]; }
    const n = nodeByName(m[1]); return n ? route(bot, n) : null;
  }

  function place() {
    const wide = canvas.clientWidth >= 560;
    if (L && L.wide === wide) return;
    L = layout(wide);
    robots = ROBOTS.map((name, i) => { const n = wide ? node(0, i) : node(i, 0); return { name, x: n.x, y: n.y, a: wide ? 0 : Math.PI / 2, path: [], wait: 0, at: n.name, goal: null, hit: 0, okf: 0, rows: null, msg: null }; });
    packets = []; ghosts = []; floats = [];
  }
  function size() {
    place();
    const dpr = Math.min(2, devicePixelRatio || 1), w = canvas.clientWidth;
    canvas.style.height = (w * L.H / L.W) + "px";
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(w * L.H / L.W * dpr);
  }
  const bot = name => robots.find(r => r.name === name);
  const busy = r => r.path.length || r.wait > 0 || r.goal;
  const taken = () => new Set(robots.map(r => r.goal ?? r.at));

  // ---------- packets ----------
  function send({ from, to, color, tag, wire, text, primed, onSwitch }) {
    return new Promise(done => {
      const p = { from: { ...from }, to, t: 0, color, tag, trail: [], done, switchAt: onSwitch ? .5 : null, onSwitch };
      const tb = bot(to); p.dur = reduce ? 150 : Math.min(1500, 520 + Math.hypot(tb.x - from.x, tb.y - from.y) * 1.1);
      p.bend = (Math.random() < .5 ? -1 : 1) * (40 + Math.random() * 30);
      packets.push(p); start();
    });
  }
  function packetPos(p) {
    const tb = bot(p.to), k = p.t < .5 ? 2 * p.t * p.t : 1 - (-2 * p.t + 2) ** 2 / 2;
    const mx = (p.from.x + tb.x) / 2, my = (p.from.y + tb.y) / 2, dx = tb.x - p.from.x, dy = tb.y - p.from.y, d = Math.hypot(dx, dy) || 1;
    const cx = mx - dy / d * p.bend, cy = my + dx / d * p.bend;
    return { x: (1 - k) ** 2 * p.from.x + 2 * (1 - k) * k * cx + k * k * tb.x, y: (1 - k) ** 2 * p.from.y + 2 * (1 - k) * k * cy + k * k * tb.y };
  }

  // ---------- results ----------
  const fmtTime = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  function feed(ok, robot, text, extra) {
    const li = el("li", ok ? "ok" : "bad");
    li.append(el("span", "fl-t", fmtTime()), el("span", "fl-r", robot), el("b", null, ok ? "RAN" : "REFUSED"), el("span", "fl-m", text), el("span", "fl-x", extra));
    const f = q(".fl-feed"); f.prepend(li); while (f.children.length > 7) f.lastChild.remove();
  }
  function inspect() {
    const r = bot(selected);
    q(".fl-iname").textContent = r.name;
    q(".fl-ikey").textContent = "key " + short(fleet?.ids[r.name]);
    root.querySelectorAll(".fl-tgt button").forEach(b => b.setAttribute("aria-checked", String(b.textContent === r.name)));
    const v = q(".fl-verdict"), ul = q(".fl-checks"), why = q(".fl-why");
    ul.textContent = ""; why.textContent = ""; why.hidden = true;
    if (!r.msg) { v.dataset.state = "wait"; q(".fl-vh").textContent = `Watching ${r.name}`; q(".fl-vs").textContent = "Pick an attack. The robot's answer appears here."; const li = el("li", "s-skip"); li.append(el("span", "fl-ic", "–"), el("b", null, "No message yet"), el("span")); ul.append(li); return; }
    const m = r.msg;
    v.dataset.state = m.ok ? "ok" : "bad";
    q(".fl-vh").textContent = m.ok ? `${r.name} ran: ${m.text}` : `${r.name} refused: ${m.reason}`;
    q(".fl-vs").textContent = `Checked in ${m.ms} ms. ${m.detail}`;
    for (const c of m.rows) {
      const li = el("li", "s-" + c.state); li.append(el("span", "fl-ic", { pass: "✓", fail: "✕", warn: "!", skip: "–" }[c.state]), el("b", null, c.label), el("span", null, c.detail));
      ul.append(li);
    }
    if (m.attack) {
      why.hidden = false;
      for (const [k, val] of [["You tried", m.attack.tries], ["Without a signature", m.attack.gap]]) why.append(el("dt", null, k), el("dd", null, val));
    }
  }
  function result(r, res, text, ms, attack) {
    r.msg = { ok: res.ok, reason: res.reason, detail: res.detail, rows: res.rows, text, ms, attack };
    const tag = res.ok ? `✓ ${ms} ms` : `✕ ${res.reason}`;
    floats.push({ x: r.x, y: r.y - 26, text: tag, color: res.ok ? COL.ok : COL.bad, life: 1 });
    if (res.ok) {
      r.okf = 1; r.lastText = text; counts.ok++;
      const n = nodeByName(/^goto (\w\d)$/.exec(text)[1]);
      r.path = route(r, n); r.goal = n.name;
      feed(true, r.name, text, `${ms} ms`);
    } else {
      r.hit = 1; rings.push({ x: r.x, y: r.y, life: 1 });
      const g = wanted(r, text); if (g) ghosts.push({ from: { x: r.x, y: r.y }, pts: g, life: 1 });
      if (attack) counts.bad++;
      feed(false, r.name, text || r.lastText || "an order", res.reason);
      live.textContent = `${r.name} refused it: ${res.reason}. ${res.detail}`;
    }
    q('[data-k="ok"]').textContent = counts.ok; q('[data-k="bad"]').textContent = counts.bad;
    if (r.name === selected) inspect();
  }
  async function arrive(r, wire, text, attack, pre) {
    const s = performance.now(), res = pre ?? await fleet.deliver(r.name, wire);
    result(r, res, text, Math.max(1, Math.round(performance.now() - s)), attack);
    return res;
  }

  // ---------- fleet-control and the attacker ----------
  async function dispatch(r, n) {
    r.goal = n.name;
    const text = "goto " + n.name, wire = await fleet.order(r.name, text);
    rings.push({ x: L.tower.x, y: L.tower.y, life: 1, color: COL.acc });
    await send({ from: L.tower, to: r.name, color: COL.acc });
    r.goal = null;
    await arrive(r, wire, text);
  }
  function autoOrder() {
    const idle = robots.filter(r => !busy(r) && !(r.name === selected && (attacking || performance.now() < quietUntil))); if (!idle.length) return;
    const r = idle[Math.floor(Math.random() * idle.length)], used = taken(), free = [];
    for (let c = 0; c < L.cols.length; c++) for (let rr = 0; rr < L.rows.length; rr++) { const n = node(c, rr); if (!used.has(n.name) && Math.hypot(n.x - r.x, n.y - r.y) > 150) free.push(n); }
    if (free.length) dispatch(r, free[Math.floor(Math.random() * free.length)]);
  }
  let attacking = false, quietUntil = 0; // fleet-control leaves the target alone while you read the result
  async function attack(a, b) {
    if (attacking) return; attacking = true;
    root.querySelectorAll(".fl-a").forEach(x => { x.disabled = true; });
    const r = bot(selected);
    const st = q(".fl-stage").getBoundingClientRect();
    if (Math.min(st.bottom, innerHeight) - Math.max(st.top, 0) < st.height * .6) q(".fl-stage").scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
    start();
    try {
      const used = taken(), cand = [];
      for (let c = 0; c < L.cols.length; c++) for (let rr = 0; rr < L.rows.length; rr++) { const n = node(c, rr); if (!used.has(n.name)) cand.push(n.name); }
      const T = "goto " + (cand[Math.floor(Math.random() * cand.length)] ?? "B3");
      const x = await fleet.attack(a.id, r.name, T);
      if (x.primed) { await send({ from: L.tower, to: r.name, color: COL.acc }); await arrive(r, null, x.text, null, x.primed); await new Promise(z => setTimeout(z, reduce ? 50 : 500)); }
      const text = x.text ?? r.lastText;
      if (a.via === "tower") {
        rings.push({ x: L.tower.x, y: L.tower.y, life: 1, color: COL.acc });
        if (a.id === "redirect") {
          await send({ from: L.tower, to: x.other, color: COL.acc, onSwitch: p => { p.from = packetPos(p); p.to = r.name; p.t = 0; p.color = COL.bad; p.tag = a.tag; p.dur *= .8; } });
        } else {
          await send({ from: L.tower, to: r.name, color: COL.acc, onSwitch: p => { p.color = COL.bad; p.tag = a.tag; floats.push({ ...packetPos(p), text: "intercepted", color: COL.bad, life: 1 }); } });
        }
      } else {
        rings.push({ x: L.rogue.x, y: L.rogue.y, life: 1, color: COL.bad });
        await send({ from: L.rogue, to: r.name, color: COL.bad, tag: a.tag });
      }
      await arrive(r, x.wire, text, a);
      tried.add(a.id); b.classList.add("done"); quietUntil = performance.now() + 8000;
      q('[data-k="tried"]').textContent = tried.size;
    } finally {
      attacking = false; root.querySelectorAll(".fl-a").forEach(x => { x.disabled = false; });
    }
  }

  // ---------- drawing ----------
  const rr = (x, y, w, h, r) => { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); };
  function draw(now, dt) {
    const s = canvas.width / L.W;
    ctx.setTransform(s, 0, 0, s, 0, 0);
    const g = ctx.createLinearGradient(0, 0, 0, L.H); g.addColorStop(0, "#0d1016"); g.addColorStop(1, "#0a0c11");
    ctx.fillStyle = g; ctx.fillRect(0, 0, L.W, L.H);
    ctx.fillStyle = "#171b23";
    for (let x = 10; x < L.W; x += 24) for (let y = 10; y < L.H; y += 24) ctx.fillRect(x, y, 1.4, 1.4);
    // aisles
    ctx.strokeStyle = "#1e232d"; ctx.lineWidth = 2; ctx.setLineDash([6, 8]);
    for (const x of L.cols) { ctx.beginPath(); ctx.moveTo(x, L.rows[0]); ctx.lineTo(x, L.rows.at(-1)); ctx.stroke(); }
    for (const y of L.rows) { ctx.beginPath(); ctx.moveTo(L.cols[0], y); ctx.lineTo(L.cols.at(-1), y); ctx.stroke(); }
    ctx.setLineDash([]);
    // racks
    for (const k of L.racks) {
      rr(k.x, k.y, k.w, k.h, 8); ctx.fillStyle = "#151920"; ctx.fill(); ctx.strokeStyle = "#252b36"; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = "#1d222c";
      const bw = (k.w - 24) / 4;
      for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) { rr(k.x + 12 + i * bw + 2, k.y + 14 + j * (k.h - 28) / 2 + 2, bw - 6, (k.h - 28) / 2 - 6, 3); ctx.fill(); }
    }
    // people zone
    const z = L.zone;
    ctx.save(); rr(z.x, z.y, z.w, z.h, 10); ctx.clip();
    ctx.fillStyle = "rgba(245,197,66,.06)"; ctx.fillRect(z.x, z.y, z.w, z.h);
    ctx.strokeStyle = "rgba(245,197,66,.16)"; ctx.lineWidth = 8;
    for (let i = -z.h; i < z.w; i += 22) { ctx.beginPath(); ctx.moveTo(z.x + i, z.y + z.h); ctx.lineTo(z.x + i + z.h, z.y); ctx.stroke(); }
    ctx.restore();
    rr(z.x, z.y, z.w, z.h, 10); ctx.setLineDash([5, 5]); ctx.strokeStyle = "rgba(245,197,66,.55)"; ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]);
    const zc = zoneCenter();
    for (const [dx, ph] of [[-16, 0], [4, 1.7], [20, 3.1]]) { const bob = reduce ? 0 : Math.sin(now / 500 + ph) * 1.5; ctx.fillStyle = COL.warn; ctx.beginPath(); ctx.arc(zc.x + dx, zc.y - 14 + bob, 4.5, 0, 7); ctx.fill(); rr(zc.x + dx - 4.5, zc.y - 7 + bob, 9, 13, 4); ctx.fill(); }
    ctx.font = "600 11px 'Geist Mono', ui-monospace, monospace"; ctx.textAlign = "center"; ctx.fillStyle = COL.warn; ctx.fillText("PEOPLE · W1", zc.x, zc.y + 26);
    // node labels
    ctx.font = "500 10px 'Geist Mono', ui-monospace, monospace"; ctx.fillStyle = "#3b4250"; ctx.textAlign = "left";
    for (let c = 0; c < L.cols.length; c++) for (let r = 0; r < L.rows.length; r++) ctx.fillText(RL[r] + (c + 1), L.cols[c] + 6, L.rows[r] - 6);
    // tower and rogue radio
    station(L.tower, COL.acc, "fleet-control", "signs every order", now);
    station(L.rogue, COL.bad, "rogue radio", "your attacks", now);
    // ghosts: where an attacker wanted the robot to go
    for (const gh of ghosts) {
      ctx.globalAlpha = Math.min(1, gh.life * 1.6); ctx.strokeStyle = COL.bad; ctx.lineWidth = 2.5; ctx.setLineDash([7, 6]); ctx.lineDashOffset = -now / 40;
      ctx.beginPath(); ctx.moveTo(gh.from.x, gh.from.y); for (const p of gh.pts) ctx.lineTo(p.x, p.y); ctx.stroke(); ctx.setLineDash([]);
      const e = gh.pts.at(-1); ctx.beginPath(); ctx.arc(e.x, e.y, 9, 0, 7); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(e.x - 5, e.y - 5); ctx.lineTo(e.x + 5, e.y + 5); ctx.moveTo(e.x + 5, e.y - 5); ctx.lineTo(e.x - 5, e.y + 5); ctx.stroke();
      ctx.globalAlpha = 1; gh.life -= dt / 2600;
    }
    ghosts = ghosts.filter(g2 => g2.life > 0);
    // robots
    for (const r of robots) robot(r, now, dt);
    // packets
    for (const p of packets) {
      p.t = Math.min(1, p.t + dt / p.dur);
      if (p.switchAt != null && p.t >= p.switchAt) { const f = p.onSwitch; p.switchAt = null; f(p); }
      const pos = packetPos(p);
      if (!reduce) { p.trail.push(pos); if (p.trail.length > 14) p.trail.shift(); }
      for (let i = 0; i < p.trail.length; i++) { const tp = p.trail[i]; ctx.globalAlpha = i / p.trail.length * .5; ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(tp.x, tp.y, 1.5 + i / p.trail.length * 3, 0, 7); ctx.fill(); }
      ctx.globalAlpha = 1; ctx.shadowColor = p.color; ctx.shadowBlur = 16; ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(pos.x, pos.y, 6, 0, 7); ctx.fill(); ctx.shadowBlur = 0;
      ctx.fillStyle = "#0b0d12"; ctx.beginPath(); ctx.moveTo(pos.x, pos.y - 3.2); ctx.lineTo(pos.x + 2.8, pos.y - 1.8); ctx.lineTo(pos.x + 2.6, pos.y + 1); ctx.lineTo(pos.x, pos.y + 3.2); ctx.lineTo(pos.x - 2.6, pos.y + 1); ctx.lineTo(pos.x - 2.8, pos.y - 1.8); ctx.fill();
      if (p.tag) pill(pos.x, pos.y - 16, p.tag, p.color);
      if (p.t >= 1) p.finished = true;
    }
    for (const p of packets.filter(p2 => p2.finished)) p.done();
    packets = packets.filter(p => !p.finished);
    // rings and floating results
    for (const g2 of rings) { ctx.globalAlpha = g2.life; ctx.strokeStyle = g2.color ?? COL.bad; ctx.lineWidth = 3 * g2.life; ctx.beginPath(); ctx.arc(g2.x, g2.y, 18 + (1 - g2.life) * 34, 0, 7); ctx.stroke(); ctx.globalAlpha = 1; g2.life -= dt / 800; }
    rings = rings.filter(g2 => g2.life > 0);
    for (const f of floats) { ctx.globalAlpha = Math.min(1, f.life * 2); pill(f.x, f.y - (1 - f.life) * 26, f.text, f.color); ctx.globalAlpha = 1; f.life -= dt / 1900; }
    floats = floats.filter(f => f.life > 0);
  }
  function pill(x, y, text, color) {
    ctx.font = "600 11px 'Geist Mono', ui-monospace, monospace"; ctx.textAlign = "center";
    const w = ctx.measureText(text).width + 14;
    x = Math.max(w / 2 + 4, Math.min(L.W - w / 2 - 4, x)); y = Math.max(14, y);
    rr(x - w / 2, y - 10, w, 19, 9.5); ctx.fillStyle = "rgba(10,12,17,.88)"; ctx.fill(); ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = color; ctx.fillText(text, x, y + 4);
  }
  function station(p, color, name, sub, now) {
    const pulse = reduce ? 0 : (now / 1600) % 1;
    ctx.globalAlpha = (1 - pulse) * .35; ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(p.x, p.y, 26 + pulse * 22, 0, 7); ctx.stroke(); ctx.globalAlpha = 1;
    ctx.fillStyle = "#12161d"; ctx.beginPath(); ctx.arc(p.x, p.y, 25, 0, 7); ctx.fill(); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();
    ctx.strokeStyle = color; ctx.lineWidth = 2.2; ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(p.x, p.y + 9); ctx.lineTo(p.x, p.y - 4); ctx.stroke();
    ctx.beginPath(); ctx.arc(p.x, p.y - 4, 6, Math.PI * 1.2, Math.PI * 1.8); ctx.stroke();
    ctx.beginPath(); ctx.arc(p.x, p.y - 4, 11, Math.PI * 1.22, Math.PI * 1.78); ctx.stroke();
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(p.x, p.y - 4, 2.4, 0, 7); ctx.fill(); ctx.lineCap = "butt";
    ctx.textAlign = "center"; ctx.font = "600 12px 'Geist Mono', ui-monospace, monospace"; ctx.fillStyle = COL.ink; ctx.fillText(name, p.x, p.y + 44);
    ctx.font = "500 10.5px Geist, ui-sans-serif, system-ui, sans-serif"; ctx.fillStyle = COL.soft; ctx.fillText(sub, p.x, p.y + 59);
  }
  function robot(r, now, dt) {
    const sp = reduce ? 4000 : .16 * dt;
    if (r.path.length) {
      const tgt = r.path[0], dx = tgt.x - r.x, dy = tgt.y - r.y, d = Math.hypot(dx, dy);
      if (d > .5) {
        const want = Math.atan2(dy, dx); let da = ((want - r.a + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
        r.a += Math.abs(da) < .02 || reduce ? da : da * Math.min(1, dt / 120);
        if (Math.abs(da) < .35 || reduce) { const m = Math.min(d, sp); r.x += dx / d * m; r.y += dy / d * m; }
      }
      if (Math.hypot(tgt.x - r.x, tgt.y - r.y) < .6) { r.x = tgt.x; r.y = tgt.y; r.path.shift(); if (!r.path.length) { r.at = r.goal; r.goal = null; r.wait = 700; } }
    } else if (r.wait > 0) r.wait -= dt;
    const sel = r.name === selected;
    ctx.save(); ctx.translate(r.x, r.y);
    if (sel) { ctx.strokeStyle = COL.acc; ctx.lineWidth = 1.5; ctx.setLineDash([4, 5]); ctx.lineDashOffset = -now / 60; ctx.beginPath(); ctx.arc(0, 0, 27, 0, 7); ctx.stroke(); ctx.setLineDash([]); }
    if (r.okf > 0) { ctx.globalAlpha = r.okf; ctx.strokeStyle = COL.ok; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(0, 0, 22, 0, 7); ctx.stroke(); ctx.globalAlpha = 1; r.okf -= dt / 700; }
    const shake = r.hit > 0 && !reduce ? Math.sin(now / 18) * 2.5 * r.hit : 0;
    ctx.rotate(r.a); ctx.translate(shake, 0);
    ctx.shadowColor = "rgba(0,0,0,.6)"; ctx.shadowBlur = 12; ctx.shadowOffsetY = 4;
    rr(-17, -13, 34, 26, 7); ctx.fillStyle = "#d9dde5"; ctx.fill(); ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
    rr(-12, -9, 20, 18, 4); ctx.fillStyle = "#2a2f39"; ctx.fill();
    ctx.fillStyle = "#9aa1ad"; for (const yy of [-12, 10]) { rr(-12, yy, 22, 2, 1); ctx.fill(); }
    const led = r.hit > 0 ? COL.bad : r.path.length ? COL.ok : r.wait > 0 ? COL.warn : COL.acc;
    ctx.shadowColor = led; ctx.shadowBlur = 10; ctx.fillStyle = led; ctx.beginPath(); ctx.arc(12, 0, 3.2, 0, 7); ctx.fill(); ctx.shadowBlur = 0;
    ctx.restore();
    if (r.hit > 0) {
      ctx.globalAlpha = r.hit; ctx.strokeStyle = COL.bad; ctx.lineWidth = 2.5;
      ctx.beginPath(); for (let i = 0; i < 6; i++) { const an = i / 6 * Math.PI * 2 + Math.PI / 6; ctx[i ? "lineTo" : "moveTo"](r.x + Math.cos(an) * 24, r.y + Math.sin(an) * 24); } ctx.closePath(); ctx.stroke();
      ctx.fillStyle = "rgba(255,90,110,.08)"; ctx.fill(); ctx.globalAlpha = 1; r.hit -= dt / 1400;
    }
    ctx.textAlign = "center"; ctx.font = "600 11px 'Geist Mono', ui-monospace, monospace";
    const w = ctx.measureText(r.name).width + 12;
    rr(r.x - w / 2, r.y + 21, w, 17, 8.5); ctx.fillStyle = sel ? COL.acc : "rgba(20,24,31,.92)"; ctx.fill();
    ctx.fillStyle = sel ? "#fff" : COL.ink; ctx.fillText(r.name, r.x, r.y + 33);
  }

  // ---------- loop and input ----------
  let lastT = performance.now();
  function frame(now) {
    const dt = Math.min(64, now - lastT); lastT = now;
    if (fleet && !paused) { nextOrder -= dt; if (nextOrder <= 0) { nextOrder = (reduce ? 3800 : 2300) + Math.random() * 900; autoOrder(); } }
    draw(now, paused ? 0 : dt);
    if ((visible && !document.hidden) || packets.length || robots.some(r => r.path.length)) requestAnimationFrame(frame); else running = false;
  }
  let running = false;
  const start = () => { if (running) return; running = true; lastT = performance.now(); requestAnimationFrame(frame); };
  new IntersectionObserver(e => { visible = e[0].isIntersecting; if (visible) start(); }).observe(canvas);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && visible) start(); });
  new ResizeObserver(() => { size(); if (!running) draw(performance.now(), 0); }).observe(canvas);

  canvas.addEventListener("click", e => {
    if (!fleet) return;
    const b = canvas.getBoundingClientRect(), x = (e.clientX - b.left) * L.W / b.width, y = (e.clientY - b.top) * L.H / b.height;
    const hitBot = robots.find(r => Math.hypot(r.x - x, r.y - y) < 30);
    if (hitBot) { selected = hitBot.name; inspect(); return; }
    let best = null, bd = 40;
    for (let c = 0; c < L.cols.length; c++) for (let r = 0; r < L.rows.length; r++) { const n = node(c, r), d = Math.hypot(n.x - x, n.y - y); if (d < bd) { bd = d; best = n; } }
    const r = bot(selected);
    if (best && !busy(r) && !taken().has(best.name)) dispatch(r, best);
  });
  q(".fl-pause").addEventListener("click", e => { paused = !paused; e.currentTarget.textContent = paused ? "Resume" : "Pause"; e.currentTarget.setAttribute("aria-pressed", String(paused)); });
  for (const name of ROBOTS) {
    const b = el("button", null, name); b.type = "button"; b.setAttribute("role", "radio");
    b.addEventListener("click", () => { selected = name; inspect(); });
    q(".fl-tgt").append(b);
  }
  for (const a of ATTACKS) {
    const b = el("button", "fl-a"); b.type = "button"; b.disabled = true; b.title = a.tries;
    b.append(el("span", null, a.label));
    b.addEventListener("click", () => attack(a, b));
    q(".fl-atks").append(b);
  }

  size(); draw(performance.now(), 0); start();
  create(C).then(f => { fleet = f; inspect(); root.querySelectorAll(".fl-a").forEach(x => { x.disabled = false; }); nextOrder = 400; })
    .catch(() => { q(".fl-vh").textContent = "Blocked"; q(".fl-vs").textContent = "Your browser blocked the in-page crypto. Try another browser."; });
})();
