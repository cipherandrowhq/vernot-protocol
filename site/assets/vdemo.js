// Live demo: pick a scenario, the sender signs it with ML-DSA-44 in the browser and the log stamps it.
// Tamper a field in transit and verification runs again. VernotChecker (checker.js) does all the crypto.
(() => {
  const C = window.VernotChecker, root = document.querySelector("[data-vdemo]");
  if (!root || !C) return;
  const S = [
    { id: "finance", tab: "Finance", type: "approval_granted", from: ["finance-agent", "Example Bank"], to: ["payments-agent", "Example Bank"],
      text: "Pay invoice INV-2291 to Acme Supply: $48,200.00 to account ending 4417.",
      fields: [["Invoice", "INV-2291"], ["Payee", "Acme Supply"], ["Amount", "$48,200.00"], ["Account", "4417"]],
      tamper: [["Amount", "$48,200.00", "$84,200.00"], ["Account", "4417", "9921"], ["Payee", "Acme Supply", "Acme Suppiy"]] },
    { id: "trading", tab: "Trading", type: "task_request", from: ["trading-agent", "Example Capital"], to: ["execution-agent", "Example Broker"],
      text: "Buy 500 shares of EXMP at a limit of $41.20, day order.",
      fields: [["Side", "Buy"], ["Size", "500"], ["Ticker", "EXMP"], ["Limit", "$41.20"]],
      tamper: [["Size", "500", "900"], ["Limit", "$41.20", "$47.20"], ["Ticker", "EXMP", "EXMQ"]] },
    { id: "commerce", tab: "Commerce", type: "task_request", from: ["shopping-agent", "Example Shopper"], to: ["checkout-agent", "Example Store"],
      text: "Check out cart 8812: 2 x Desk Lamp, total $96.40, ship to 12 Elm St.",
      fields: [["Cart", "8812"], ["Items", "2 x Desk Lamp"], ["Total", "$96.40"], ["Ship to", "12 Elm St"]],
      tamper: [["Items", "2 x", "9 x"], ["Total", "$96.40", "$99.40"], ["Ship to", "12 Elm St", "99 Oak Rd"]] },
    { id: "robotics", tab: "Robotics", type: "task_request", from: ["fleet-operator", "Example Robotics"], to: ["arm-7", "Example Robotics"],
      text: "Move arm 7 to bay 3 at 0.25 m/s, then pause for inspection.",
      fields: [["Robot", "arm 7"], ["Target", "bay 3"], ["Speed", "0.25 m/s"], ["Then", "pause"]],
      tamper: [["Speed", "0.25", "2.50"], ["Target", "bay 3", "bay 8"], ["Then", "pause", "lunge"]] },
    { id: "tool", tab: "Tool call", type: "tool_call", from: ["support-agent", "Example Co"], to: ["orders-mcp", "Example Co"],
      text: "refund_order(order=7781, amount=$120.00, reason=damaged)",
      fields: [["Tool", "refund_order"], ["Order", "7781"], ["Amount", "$120.00"], ["Reason", "damaged"]],
      tamper: [["Amount", "$120.00", "$920.00"], ["Order", "7781", "7718"], ["Reason", "damaged", "unhappy"]] },
  ];
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const wait = ms => new Promise(r => setTimeout(r, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : ms));
  const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const find = (h, n) => { outer: for (let i = 0; i + n.length <= h.length; i++) { for (let j = 0; j < n.length; j++) if (h[i + j] !== n[j]) continue outer; return i; } return -1; };
  const initials = id => id.split("-").map(w => w[0]).join("").slice(0, 2).toUpperCase();
  const enc = new TextEncoder();

  root.innerHTML = `
<div class="vd-head"><span class="vd-live"><i></i>Live demo</span><span class="vd-local">Signs and verifies in your browser</span></div>
<div class="vd-tabs" role="tablist" aria-label="Pick an example"></div>
<div class="vd-stage" data-state="wait">
  <div class="vd-party vd-from"><span class="vd-av"></span><span><b></b><small></small></span></div>
  <div class="vd-wire" aria-hidden="true"><span class="vd-line"></span><span class="vd-packet"><svg viewBox="0 0 16 16"><path d="M8 1l6 2.5v4C14 11 11.5 13.7 8 15 4.5 13.7 2 11 2 7.5v-4z"/></svg></span><span class="vd-mitm">Changed in transit</span></div>
  <div class="vd-party vd-to"><span class="vd-av"></span><span><b></b><small></small></span></div>
</div>
<div class="vd-doc">
  <div class="vd-doc-h"><span class="vd-type"></span><span class="vd-alg">ML-DSA-44 · quantum safe</span></div>
  <dl class="vd-fields"></dl>
  <p class="vd-raw" aria-hidden="true"></p>
</div>
<div class="vd-tamper" role="group" aria-label="Change it in transit"><span>Tamper in transit</span><span class="vd-chips"></span><button type="button" class="vd-reset">Reset</button></div>
<ol class="vd-steps">
  <li data-s="sign"><span class="vd-st"></span><span><b>Signed</b><small></small></span></li>
  <li data-s="send"><span class="vd-st"></span><span><b>Sent</b><small></small></span></li>
  <li data-s="verify"><span class="vd-st"></span><span><b>Verified</b><small></small></span></li>
  <li data-s="stamp"><span class="vd-st"></span><span><b>Stamped</b><small></small></span></li>
</ol>
<div class="vd-verdict" data-state="wait"><span class="vd-icon" aria-hidden="true"></span><span><b class="vd-vh">Signing</b><span class="vd-vs">One moment.</span></span></div>
<div class="vd-receipt" hidden><div class="vd-receipt-h"><span>Receipt</span><span class="vd-rlog"></span></div><dl></dl></div>
<div class="sr" role="status" aria-live="polite"></div>`;
  const q = s => root.querySelector(s);
  const stage = q(".vd-stage"), verdict = q(".vd-verdict"), live = q("[role=status]"), receiptBox = q(".vd-receipt");
  let demo, cur, wire, receipt, at = -1, signedAt = 0, text = "", run = 0, rest;

  // A tab change eases the example in (220 ms, off for reduced motion) instead of swapping it in a frame.
  const ease = () => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const n of root.querySelectorAll(".vd-stage, .vd-doc, .vd-tamper")) n.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: "cubic-bezier(.2,.7,.2,1)" });
  };

  S.forEach((s, i) => {
    const b = el("button", "vd-tab", s.tab);
    b.type = "button"; b.setAttribute("role", "tab"); b.dataset.i = i;
    b.addEventListener("click", () => { if (cur !== S[i]) { pick(i); ease(); } });
    q(".vd-tabs").append(b);
  });
  q(".vd-tabs").addEventListener("keydown", e => {
    if (!/Arrow(Left|Right)/.test(e.key)) return;
    const i = (S.indexOf(cur) + (e.key === "ArrowRight" ? 1 : S.length - 1)) % S.length;
    pick(i); ease(); q(`.vd-tab[data-i="${i}"]`).focus();
  });
  q(".vd-reset").addEventListener("click", () => { text = cur.text; signedAt = 0; play(); });

  const step = (s, state, small) => { const li = q(`[data-s="${s}"]`); li.dataset.state = state; if (small != null) li.querySelector("small").textContent = small; };
  const party = (sel, [id, org]) => { const p = q(sel); p.querySelector(".vd-av").textContent = initials(id); p.querySelector("b").textContent = id; p.querySelector("small").textContent = org; };
  const say = (state, head, sub) => { verdict.dataset.state = state; q(".vd-vh").textContent = head; q(".vd-vs").textContent = sub; };

  function paintDoc() {
    const dl = q(".vd-fields"); dl.textContent = "";
    for (const [label, val] of cur.fields) {
      const i = cur.text.indexOf(val), now = text.slice(i, i + val.length);
      const dt = el("dt", null, label), dd = el("dd");
      if (now !== val) { const m = el("mark", null, now.trimEnd()); dd.append(m); dd.className = "chg"; } else dd.textContent = val;
      dl.append(dt, dd);
    }
    const raw = q(".vd-raw"); raw.textContent = "";
    for (let i = 0; i < text.length; i++) { if (text[i] !== cur.text[i]) raw.append(el("mark", null, text[i])); else raw.append(text[i]); }
  }

  function pick(i) {
    cur = S[i]; text = cur.text; signedAt = 0;
    root.querySelectorAll(".vd-tab").forEach(b => { const on = b.dataset.i == i; b.setAttribute("aria-selected", on); b.tabIndex = on ? 0 : -1; });
    party(".vd-from", cur.from); party(".vd-to", cur.to);
    q(".vd-type").textContent = cur.type;
    const chips = q(".vd-chips"); chips.textContent = "";
    for (const [label, from, to] of cur.tamper) {
      const b = el("button", "vd-chip"); b.type = "button"; b.setAttribute("aria-pressed", "false");
      b.append(el("span", null, label), el("b", null, to.trim()));
      b.addEventListener("click", () => { text = b.getAttribute("aria-pressed") === "true" ? cur.text : cur.text.replace(from, to); play(); });
      chips.append(b);
    }
    root.dataset.scenario = cur.id;
    play();
  }

  async function sign(r) {
    step("sign", "run", `by ${cur.from[0]}`);
    const ex = await demo.example(cur.text, { from: cur.from[0], to: cur.to[0], type: cur.type });
    if (r !== run) return false;
    wire = b64(ex.wire); receipt = ex.receipt; at = find(wire, enc.encode(cur.text)); signedAt = Date.now();
    return true;
  }

  async function play() {
    const r = ++run;
    clearTimeout(rest);
    const changed = text !== cur.text;
    root.querySelectorAll(".vd-chip").forEach((b, i) => b.setAttribute("aria-pressed", String(changed && text === cur.text.replace(cur.tamper[i][1], cur.tamper[i][2]))));
    for (const s of ["sign", "send", "verify", "stamp"]) step(s, "wait", "");
    receiptBox.hidden = true;
    paintDoc();
    stage.dataset.state = "sign"; stage.dataset.tamper = changed ? "1" : "0";
    say("run", "Signing", `${cur.from[0]} signs with its own key. The key never leaves it.`);
    if (Date.now() - signedAt > 4 * 60_000 || !wire) { if (!(await sign(r))) return; }
    await wait(380); if (r !== run) return;
    step("sign", "ok", `by ${cur.from[0]}`);
    const bytes = new Uint8Array(enc.encode(cur.text).length).fill(32); bytes.set(enc.encode(text).subarray(0, bytes.length));
    const patched = wire.slice(); if (at >= 0) patched.set(bytes, at);
    stage.dataset.state = "send"; step("send", "run", `${wire.length.toLocaleString("en-US")} bytes`);
    say("run", "Sending", changed ? "Someone changes it on the way." : `On its way to ${cur.to[0]}.`);
    await wait(900); if (r !== run) return;
    step("send", changed ? "warn" : "ok", changed ? "changed in transit" : `${wire.length.toLocaleString("en-US")} bytes`);
    stage.dataset.state = "verify"; step("verify", "run", "checking");
    say("run", "Verifying", `${cur.to[0]} checks the signature, the key and freshness.`);
    const res = await C.check(C.bytesToB64(patched), changed ? "" : receipt, { keys: demo.keys, receiptTrust: demo.receiptTrust, seen: C.newSeenList() });
    await wait(420); if (r !== run) return;
    const ok = res.verdict === "valid";
    stage.dataset.state = ok ? "ok" : "bad";
    if (!ok) {
      const which = cur.fields.filter(([, v]) => { const i = cur.text.indexOf(v); return text.slice(i, i + v.length) !== v; }).map(([l]) => l.toLowerCase());
      step("verify", "bad", "signature does not match"); step("stamp", "off", "not stamped");
      q('[data-s="verify"] b').textContent = "Rejected";
      say("bad", "Rejected", `The ${which.join(" and ") || "message"} changed after ${cur.from[0]} signed it. ${cur.to[0]} refuses it and nothing gets stamped.`);
      live.textContent = `Rejected. The ${which.join(" and ")} changed after it was signed.`;
      return;
    }
    q('[data-s="verify"] b').textContent = "Verified";
    step("verify", "ok", `in ${Math.max(1, Math.round(res.ms))} ms`);
    step("stamp", "run", "logging"); await wait(380); if (r !== run) return;
    const rc = res.receipt, t = rc ? new Date(rc.trustedTime || rc.attestedAt) : new Date();
    step("stamp", "ok", rc ? `log entry #${rc.logIndex}` : "logged");
    say("ok", "Verified", `Exactly what ${cur.from[0]} signed, from a registered key, just now. Safe to act on.`);
    live.textContent = `Verified. The ${cur.tab.toLowerCase()} message is unchanged since ${cur.from[0]} signed it.`;
    const dl = receiptBox.querySelector("dl"); dl.textContent = "";
    const row = (k, v) => dl.append(el("dt", null, k), el("dd", null, v));
    row("Signer", `${res.signer?.agentId ?? cur.from[0]}, ${res.signer?.owner ?? cur.from[1]}`);
    row("Stamped at", t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
    if (rc) row("Log position", `${rc.logIndex} of ${rc.treeSize}`);
    row("Message hash", (res.wire?.sha256 || "").slice(0, 20) + "…");
    q(".vd-rlog").textContent = "checks offline, kept 7 years";
    receiptBox.hidden = false;
  }

  for (const s of ["sign", "send", "verify", "stamp"]) step(s, "wait", "");
  cur = S[0]; party(".vd-from", cur.from); party(".vd-to", cur.to); text = cur.text; paintDoc();
  C.makeDemo().then(d => { demo = d; pick(0); })
    .catch(() => say("bad", "Demo blocked", "Your browser blocked the in page crypto. Try another browser."));
})();
