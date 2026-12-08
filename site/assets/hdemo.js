// Home page demo, three panels: the sender signs a purchase order, it travels, the receiver checks it.
// "Tamper with it" changes quantity, item and dock in the signed bytes and the real check runs again.
// VernotChecker (checker.js) does all the crypto, in the browser. Same calls as vdemo.js, simpler screen.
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
  const btnT = q("[data-tamper]"), btnR = q("[data-reset]"), live = q("[role=status]");
  let demo, wire, receipt, at = -1, signedAt = 0, run = 0;

  // Paint the message with changed words marked, so the eye goes straight to what moved.
  const paint = (el, tampered) => {
    el.textContent = "";
    let rest = TEXT;
    const parts = [];
    for (const [a, b] of SWAPS) { const i = rest.indexOf(a); parts.push([rest.slice(0, i), false], [tampered ? b : a, tampered]); rest = rest.slice(i + a.length); }
    parts.push([rest, false]);
    for (const [t, m] of parts) { if (!t) continue; if (m) { const k = document.createElement("mark"); k.textContent = t; el.append(k); } else el.append(t); }
  };
  const verdict = (state, head, sub) => { root.dataset.state = state; q(".hd-vh").textContent = head; q(".hd-vs").textContent = sub; };

  async function sign() {
    const ex = await demo.example(TEXT, { from: FROM, to: TO, type: "task_request" });
    wire = b64(ex.wire); receipt = ex.receipt; at = find(wire, enc.encode(TEXT)); signedAt = Date.now();
    q(".hd-bytes").textContent = `${wire.length.toLocaleString("en-US")} bytes, signed with ML-DSA-44`;
  }

  async function play(tampered) {
    const r = ++run;
    btnT.disabled = tampered; btnR.disabled = !tampered;
    root.dataset.tampered = tampered ? "1" : "0";
    paint(q(".hd-transit"), tampered);
    q(".hd-tnote").textContent = tampered ? "Changed in transit: quantity, item and dock." : "Untouched on the way.";
    verdict("run", "Checking", `${TO} checks the signature, the key and freshness.`);
    if (!wire || Date.now() - signedAt > 4 * 60_000) await sign();
    if (r !== run) return;
    let text = TEXT; for (const [a, b] of SWAPS) if (tampered) text = text.replace(a, b);
    const patched = wire.slice(); if (at >= 0) patched.set(enc.encode(text), at);
    const res = await C.check(C.bytesToB64(patched), tampered ? "" : receipt, { keys: demo.keys, receiptTrust: demo.receiptTrust, seen: C.newSeenList() });
    if (r !== run) return;
    if (res.verdict === "valid") {
      verdict("ok", "Verified. Exactly as sent.", `Right sender, nothing changed, not a replay. Checked in ${Math.max(1, Math.round(res.ms))} ms.`);
      live.textContent = "Verified. The purchase order is exactly what buyer-agent signed.";
    } else {
      verdict("bad", "Refused. Nothing ordered.", `The signature no longer matches the message, so ${TO} never acts on it.`);
      live.textContent = "Refused. The purchase order changed after it was signed.";
    }
  }

  btnT.addEventListener("click", () => play(true));
  btnR.addEventListener("click", () => play(false));
  paint(q(".hd-sent"), false); paint(q(".hd-transit"), false);
  C.makeDemo().then(d => { demo = d; return play(false); })
    .catch(() => verdict("bad", "Demo blocked", "Your browser blocked the in page crypto. Try another browser."));
})();
