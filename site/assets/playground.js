// Playground: sign the user's message with the sample dispatch-agent key, show J, N and signed sizes,
// tamper with the signed bytes and verify again. VernotChecker (checker.js) does all the crypto.
(() => {
  const C = window.VernotChecker, $ = id => document.getElementById(id);
  if (!C || !$("pg-sign")) return;
  const start = $("pg-msg").value;
  const fmt = n => n.toLocaleString("en-US");
  const b64u = b => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const hex = b => [...b].map(x => x.toString(16).padStart(2, "0")).join(" ");
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  let demo, played, seen;
  $("pg-types").textContent = C.TYPES.join(", ");
  const err = m => { $("pg-err").textContent = m; $("pg-err").hidden = !m; };

  async function sign() {
    err("");
    let input;
    try { input = JSON.parse($("pg-msg").value); } catch (e) { return err("That isn't valid JSON: " + e.message); }
    if (!input || typeof input !== "object" || Array.isArray(input)) return err("The message must be a JSON object.");
    try {
      demo = demo || await C.makeDemo();
      played = await demo.play(input);
    } catch (e) { return err(String(e.message || e).replace(/^Error: /, "")); }
    seen = C.newSeenList();
    const env = new TextEncoder().encode(JSON.stringify({ vernot: 1, format: "NQ2", key_id: "0".repeat(64), wire: b64u(played.wire) })).length;
    const rows = [
      ["VERNOT-J", played.j.length, "JSON, what your code and model read. Not signed."],
      ["VERNOT-N", played.n.length, "Compact binary of the same message. Not signed."],
      ["Signed (raw bytes)", played.wire.length, `N plus recipient, key id and an ML-DSA-44 signature. Signed in ${played.signMs.toFixed(1)} ms.`],
      ["Signed (JSON envelope)", env, "The signed bytes as base64url in a small JSON object, for MCP, A2A or a JSON body."],
    ];
    const max = Math.max(...rows.map(r => r[1]));
    $("pg-sizes").innerHTML = rows.map(([k, v, d]) => `<div class="pg-row"><span class="pg-k">${k}</span><span class="pg-bar"><i style="width:${(100 * v / max).toFixed(1)}%"></i></span><span class="pg-v">${fmt(v)} B</span><span class="pg-d small">${d}</span></div>`).join("");
    $("pg-wire").textContent = b64u(played.wire);
    $("pg-n").textContent = hex(played.n);
    $("pg-out").hidden = false;
    await verify("none");
  }

  function tampered(kind) {
    const w = played.wire.slice();
    if (kind === "sig") { w[w.length - 1000] ^= 1; return w; }  // the last 2,420 bytes are the signature
    if (kind === "content") {
      const c = new TextEncoder().encode(played.message.content);
      for (let i = 0; i + c.length <= w.length; i++) {
        let ok = true; for (let j = 0; j < c.length; j++) if (w[i + j] !== c[j]) { ok = false; break; }
        if (ok) { const k = i + Math.min(c.length - 1, 5); w[k] = w[k] === 0x61 ? 0x62 : 0x61; return w; }
      }
      w[w.length - 1] ^= 1; return w;
    }
    return w;
  }

  async function verify(kind) {
    if (!played) return;
    if (kind !== "replay") seen = C.newSeenList();
    else await C.check(C.bytesToB64(played.wire), undefined, { keys: demo.keys, seen });
    const r = await C.check(C.bytesToB64(tampered(kind)), undefined, { keys: demo.keys, seen });
    const ok = r.verdict === "valid";
    const what = { none: "As sent", content: "One letter of the content changed", sig: "One bit of the signature flipped", replay: "The same message sent twice" }[kind];
    $("pg-verdict").innerHTML = `<p class="pg-v-h ${ok ? "ok" : "bad"}"><b>${ok ? "Valid" : "Refused"}</b>: ${esc(what)}. ${esc(r.headline)}.</p><ul class="pg-checks">${r.checks.map(c => `<li class="${c.state}"><b>${esc(c.label)}</b> ${esc(c.detail)}</li>`).join("")}</ul>`;
    document.querySelectorAll(".pg-tamper button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.t === kind)));
  }

  $("pg-sign").addEventListener("click", sign);
  $("pg-reset").addEventListener("click", () => { $("pg-msg").value = start; err(""); $("pg-out").hidden = true; played = null; });
  document.querySelectorAll(".pg-tamper button").forEach(b => b.addEventListener("click", () => verify(b.dataset.t)));
  // Open with the sample already signed, so there is something to break straight away.
  if ($("pg-msg").value === start) sign();
})();
