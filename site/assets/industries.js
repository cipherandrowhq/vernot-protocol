// Examples by industry: picks one industry at a time and runs its message through the open SDK's checker (checker.js).
// Every verdict here is the checker's own answer to the bytes it was given; nothing is scripted but the change itself.
(() => {
  const root = document.querySelector(".ind-stage"), C = window.VernotChecker; if (!root || !C) return;
  const q = s => root.querySelector(s), { data, say } = JSON.parse(q("[data-cases]").textContent), calm = matchMedia("(prefers-reduced-motion:reduce)").matches;
  const tabs = [...document.querySelectorAll(".ind-jump a")], secs = [...document.querySelectorAll("section.ind")], acts = [...root.querySelectorAll("[data-act]")], enc = new TextEncoder();
  const wait = ms => new Promise(r => setTimeout(r, calm ? 0 : ms));
  let demo, cur = "finance", act = "sent", turn = 0;
  document.querySelector(".ind-pick").parentElement.classList.add("ind-one");

  const write = (el, text, value, bad) => { const [a, b] = text.split(value), m = document.createElement("mark"); m.textContent = value; m.classList.toggle("bad", !!bad); el.replaceChildren(a, m, b); };
  const swap = (wire, was, now) => { const a = enc.encode(was), b = enc.encode(now), w = wire.slice(); for (let i = 0; i + a.length <= w.length; i++) if (a.every((x, j) => w[i + j] === x)) { w.set(b, i); return w; } throw new Error("value not found"); };

  /** Sends the message, does what was asked to it on the way, and shows what the receiver's check says. */
  async function run() {
    const me = ++turn, d = data[cur], [from, to, other, was, now] = d.cast, gone = () => me !== turn;
    root.dataset.state = "wait"; q("[data-from]").textContent = from; q("[data-type]").textContent = d.type; write(q("[data-signed]"), d.content, was);
    const who = act === "other" ? other : to; q("[data-to]").textContent = who; q("[data-count]").textContent = "";
    demo ||= C.makeDemo(); const s = await demo; if (gone()) return;
    const p = await s.play({ type: d.type, content: d.content, metadata: d.metadata, confidence: d.confidence }); if (gone()) return;
    q("[data-sig]").textContent = [...p.wire.slice(-2420, -2412)].map(x => x.toString(16).padStart(2, "0")).join("") + "…";
    root.classList.remove("go"); void root.offsetWidth; root.classList.add("go"); await wait(520); if (gone()) return;
    const seen = C.newSeenList(), look = w => C.check(C.bytesToB64(w), undefined, { keys: s.keys, seen });
    if (act === "twice") { await look(p.wire); q("[data-count]").textContent = "×2"; }
    const r = await look(act === "edit" ? swap(p.wire, was, now) : p.wire); if (gone()) return;
    // The other agent holds a key of its own; the key the message names is part of what was signed.
    const mine = act === "other" ? s.robotIds["amr-2"] : r.wire.recipient, meant = r.wire.recipient === mine, ok = r.verdict === "valid" && meant;
    const failed = r.checks.find(c => c.state === "fail")?.id;
    write(q("[data-got]"), act === "edit" ? d.content.replace(was, now) : d.content, act === "edit" ? now : was, act === "edit");
    q("[data-verdict]").textContent = ok ? say.ok : say.no; q("[data-why]").textContent = ok ? say.okWhy : failed === "signature" ? say.editWhy : !meant ? say.otherWhy : say.twiceWhy;
    q("[data-code]").textContent = ok ? "" : failed === "signature" ? "bad_signature" : !meant ? "recipient_mismatch" : "replay"; root.dataset.state = ok ? "ok" : "bad";
  }
  const fail = () => { root.dataset.state = "off"; };
  const show = (key, keep) => { cur = key; if (!keep) act = "sent"; tabs.forEach(a => a.hash === "#" + key ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current")); secs.forEach(x => x.classList.toggle("on", x.id === key)); press(); };
  const press = () => { acts.forEach(b => b.setAttribute("aria-pressed", b.dataset.act === act)); run().catch(fail); };
  acts.forEach(b => b.addEventListener("click", () => { act = b.dataset.act; press(); }));
  tabs.forEach(a => a.addEventListener("click", e => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); history.replaceState(null, "", a.hash); show(a.hash.slice(1), true); }));
  // Old links go to an industry by name, or to a heading inside one.
  const open = () => { const t = location.hash.length > 1 ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null, s = t?.closest("section.ind"); if (s) { if (s.id !== cur) show(s.id); requestAnimationFrame(() => (t === s ? document.querySelector(".ind-pick") : t).scrollIntoView({ block: "start" })); return true; } };
  document.addEventListener("click", e => { const a = e.target.closest('.pp-toc a[href^="#"]'), s = a && document.getElementById(a.hash.slice(1))?.closest("section.ind"); if (s && s.id !== cur) show(s.id); }, true);
  addEventListener("hashchange", open); if (!open() || cur === "finance") show(cur);
})();
