// Drives verify.html. Verification itself is VernotChecker (assets/checker.js); this file only reads input and renders.
(() => {
  const C = window.VernotChecker;
  const $ = id => document.getElementById(id);
  const form = $("ck-form"), input = $("ck-in"), receiptIn = $("ck-receipt"), pkIn = $("ck-pk"), err = $("ck-err");
  const out = $("ck-out"), live = $("ck-live"), drop = $("ck-drop");
  if (!form || !C) return;

  const KICKER = { valid: "Valid", review: "Check needed", invalid: "Not valid", unsigned: "Not signed" };
  const STATE = { pass: "Pass", warn: "Caution", fail: "Fail", skip: "Not checked" };
  const ICON = {
    pass: '<path d="M5 12.5l4.5 4.5L19 7.5" />',
    warn: '<path d="M12 7v6" /><path d="M12 17h.01" />',
    fail: '<path d="M7 7l10 10M17 7L7 17" />',
    skip: '<path d="M7 12h10" />',
  };
  const VICON = { valid: "pass", review: "warn", invalid: "fail", unsigned: "skip" };
  const svg = s => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${ICON[s]}</svg>`;

  let demo, seen, last, busy = false, fromSample = false;
  const ready = C.makeDemo().then(d => { demo = d; seen = C.newSeenList(); });
  // Production: <meta name="vernot-registry" content="https://api.<domain>/api/vernot"> and
  // <meta name="vernot-registry-pk" content="<base64 registry public key>"> make pasted messages
  // resolve against the live registry. Samples always use their own sample keys. Without both
  // tags, pasted messages resolve against no registry ("Unknown signer" unless a key is pinned).
  const meta = n => document.querySelector(`meta[name="${n}"]`)?.content?.trim();
  let liveKeys = null;
  try { if (meta("vernot-registry") && meta("vernot-registry-pk")) liveKeys = C.registryKeys(meta("vernot-registry"), meta("vernot-registry-pk")); } catch { liveKeys = null; }
  // Staged for launch: <meta name="vernot-log-pk">, <meta name="vernot-receipt-origin"> and
  // <meta name="vernot-attester-pk"> judge pasted receipts against the production log. Without all
  // three, pasted receipts are refused ("No receipt log is set up on this page").
  if (!liveKeys) { const n = document.getElementById("ck-nolive"); if (n) n.hidden = false; }
  let liveTrust = null;
  if (meta("vernot-log-pk") && meta("vernot-receipt-origin") && meta("vernot-attester-pk"))
    C.liveReceiptTrust(meta("vernot-log-pk"), meta("vernot-receipt-origin"), meta("vernot-attester-pk")).then(t => { liveTrust = t; }, () => { liveTrust = null; });

  // ---------- small DOM helpers (text only, never innerHTML with message data) ----------
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const shortHex = h => h.length > 16 ? `${h.slice(0, 10)}…${h.slice(-6)}` : h;
  const localTime = t => { const d = new Date(t); return isNaN(d) ? String(t) : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" }); };
  function rel(t) {
    const s = Math.round((Date.now() - Date.parse(t)) / 1000);
    if (!isFinite(s)) return "";
    const f = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
    const a = Math.abs(s);
    return a < 60 ? f.format(-s, "second") : a < 3600 ? f.format(-Math.round(s / 60), "minute") : a < 172800 ? f.format(-Math.round(s / 3600), "hour") : f.format(-Math.round(s / 86400), "day");
  }
  function copyBtn(value, label) {
    const b = el("button", "ck-copy", "Copy");
    b.type = "button";
    b.setAttribute("aria-label", `Copy ${label}`);
    b.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(value); b.textContent = "Copied"; } catch { b.textContent = "Select and copy"; }
      setTimeout(() => (b.textContent = "Copy"), 1600);
    });
    return b;
  }
  function row(dl, k, v, opts = {}) {
    if (v == null || v === "") return;
    const dt = el("dt", null, k), dd = el("dd", opts.mono ? "mono" : null);
    if (v instanceof Node) dd.append(v); else dd.textContent = v;
    if (opts.copy) dd.append(" ", copyBtn(opts.copy, k));
    dl.append(dt, dd);
  }
  function pill(state, text) {
    const p = el("span", `ck-pill ck-${state}`);
    p.innerHTML = svg(state);
    p.append(el("span", null, text));
    return p;
  }
  function card(title) {
    const c = el("section", "ck-panel");
    c.append(el("h3", null, title));
    return c;
  }

  // ---------- render ----------
  function render(r, { focus }) {
    last = r;
    const v = $("ck-verdict");
    v.className = `ck-verdict ck-v-${r.verdict}`;
    v.querySelector(".ck-badge").innerHTML = svg(VICON[r.verdict]);
    $("ck-kicker").textContent = KICKER[r.verdict] || "";
    $("ck-h").textContent = r.headline;
    $("ck-sum").textContent = r.summary;
    $("ck-time").textContent = `Checked on this device in ${r.ms} ms.`;

    const body = $("ck-body");
    body.replaceChildren();
    const grid = el("div", "ck-grid");

    // Who signed it
    if (r.signer) {
      const s = r.signer, proven = !!r.signerVerified;
      const c = card(proven ? "Who signed it" : "Who it claims to be from"), dl = el("dl", "ck-dl");
      if (!proven) c.append(el("p", "ck-note ck-claim", s.status === "unknown" ? "The message names this key, but no registered agent owns it." : "The message names this key, but the signature does not prove it. Treat this as a claim, not a fact."));
      const st = !proven && s.status !== "unknown" ? el("span", null, s.status === "active" ? "Active (not proof of this message)" : s.status) : s.status === "active" ? pill("pass", "Active") : s.status === "revoked" ? pill("fail", "Revoked") : s.status === "expired" ? pill("fail", "Expired") : pill("fail", "Not registered");
      row(dl, "Agent", s.agentId);
      row(dl, "Owner", s.owner);
      row(dl, "Key status", st);
      row(dl, "Key ID", shortHex(s.keyId), { mono: true, copy: s.keyId });
      if (s.revokedAt) row(dl, "Revoked", localTime(s.revokedAt));
      else if (s.expiresAt) row(dl, "Valid until", localTime(s.expiresAt));
      if (s.registeredAt && s.status !== "unknown") row(dl, "Registered", localTime(s.registeredAt));
      row(dl, "Looked up in", s.source);
      c.append(dl);
      grid.append(c);
    }

    // The message
    {
      const c = card("The message"), m = r.message;
      if (m) {
        const dl = el("dl", "ck-dl");
        row(dl, "Type", m.type.replace(/_/g, " "));
        const content = el("p", "ck-content selectable", m.content);
        row(dl, "Says", content);
        row(dl, "Signed at", `${localTime(m.timestamp)} (${rel(m.timestamp)})`);
        if (r.wire && r.wire.recipient) row(dl, "Addressed to", r.wire.recipientName || shortHex(r.wire.recipient), { mono: !r.wire.recipientName });
        if (m.confidence != null) row(dl, "Confidence", String(m.confidence));
        row(dl, "Message ID", shortHex(m.id), { mono: true, copy: m.id });
        c.append(dl);
        if (r.verdict === "unsigned") c.append(el("p", "ck-note", "Shown for reference only. Nothing proves who wrote it."));
      } else {
        const enc = r.wire && r.wire.format.startsWith("BQE");
        c.append(el("p", "ck-note", enc ? "Encrypted. Only the recipient can read it. The signature was still checked." : "Hidden. We only show the content of a message whose signature checks out, so a forged message can't put words on screen."));
      }
      grid.append(c);
    }

    // Receipt
    if (r.receipt) {
      const c = card("Receipt"), dl = el("dl", "ck-dl");
      // The VERNOT stamp, only when the receipt itself checked out and every rule passed. The SVG is
      // ours (vernot-stamp.js) and carries only the receipt's verified time, never message data.
      const sealed = r.verdict === "valid" && r.checks.some(k => k.id === "receipt" && k.state === "pass");
      if (sealed && window.VernotStamp) { const s = el("div", "ck-stamp"); s.innerHTML = window.VernotStamp.seal(r.receipt.trustedTime); s.firstChild.classList.add("vs-press"); c.prepend(s); }
      row(dl, "Logged", localTime(r.receipt.trustedTime));
      row(dl, "Log entry", `${r.receipt.logIndex + 1} of ${r.receipt.treeSize}`);
      const rules = Object.entries(r.receipt.rules);
      row(dl, "Rules at logging", rules.length ? rules.map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`).join(", ") : "none");
      c.append(dl);
      grid.append(c);
    }
    // A failed check is the answer, so it leads; otherwise the signer and message lead.
    if (r.verdict !== "invalid") body.append(grid);

    // Checks
    const h = el("h3", "ck-sub", "Every check");
    const ol = el("ol", "ck-checks");
    for (const k of r.checks) {
      const li = el("li", `ck-check ck-${k.state}`);
      const ic = el("span", "ck-ci"); ic.innerHTML = svg(k.state);
      const txt = el("div");
      const top = el("p", "ck-cl");
      top.append(el("strong", null, k.label), " ", el("span", "ck-state", STATE[k.state]));
      txt.append(top, el("p", "ck-cd", k.detail));
      li.append(ic, txt);
      ol.append(li);
    }
    body.append(h, ol);
    if (r.verdict === "invalid") { grid.style.marginTop = "22px"; body.append(grid); }

    // Technical details
    if (r.wire) {
      const d = el("details", "ck-more ck-tech");
      d.append(el("summary", null, "Technical details"));
      const dl = el("dl", "ck-dl");
      row(dl, "Format", r.wire.format);
      row(dl, "Size", `${r.wire.bytes.toLocaleString()} bytes (${r.wire.encoding})`);
      row(dl, "SHA-256", shortHex(r.wire.sha256), { mono: true, copy: r.wire.sha256 });
      if (r.wire.recipient) row(dl, "Recipient key", shortHex(r.wire.recipient), { mono: true, copy: r.wire.recipient });
      d.append(dl);
      if (r.message) { const pre = el("pre", "selectable"); pre.textContent = JSON.stringify(r.message, null, 2); d.append(el("p", "ck-hint", "Decoded as VERNOT-J:"), pre); }
      body.append(d);
    }

    body.querySelectorAll(".ck-panel,.ck-check").forEach((n, i) => n.style.setProperty("--i", i % 12));
    out.hidden = false;
    out.classList.remove("is-in"); void out.offsetWidth; out.classList.add("is-in");
    startPanel(r.verdict === "valid");
    live.textContent = `${KICKER[r.verdict] || ""}. ${r.headline}. ${r.summary}`;
    if (focus) {
      out.focus({ preventScroll: true });
      // Land the verdict just under the sticky header, whatever its height on this screen.
      const head = document.querySelector(".site-head");
      const top = out.getBoundingClientRect().top + scrollY - (head && /sticky|fixed/.test(getComputedStyle(head).position) ? Math.max(0, head.getBoundingClientRect().bottom) : 0) - 12;
      scrollTo({ top, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
  }

  // After a valid result: point a developer at the free open kit. Built here, not in the page, so the
  // translated copies of verify.html stay valid. Not shown for failed, unsigned or review results.
  function startPanel(show) {
    let p = $("ck-start");
    if (!show) { if (p) p.hidden = true; return; }
    if (!p) {
      p = el("section", "ck-start");
      p.id = "ck-start";
      p.setAttribute("aria-labelledby", "ck-start-h");
      const h = el("h3", null, "Want your own agents to do this?");
      h.id = "ck-start-h";
      const cmd = "npx create-vernot-app my-agent";
      const row = el("div", "ck-start-cmd");
      row.append(el("code", null, cmd), copyBtn(cmd, "command"));
      const links = el("p", "ck-start-links");
      const a1 = el("a", "btn", "Quickstart, 5 steps"); a1.href = "/quickstart.html";
      const a2 = el("a", "btn ghost", "Read the spec"); a2.href = "/spec.html";
      links.append(a1, a2);
      p.append(h, el("p", null, "Sign what your agent does, in about two minutes. The open kit is free and needs no account. Anyone can check the result here or offline."), row, links);
      out.append(p);
    }
    p.hidden = false;
    p.classList.remove("is-in"); void p.offsetWidth; p.classList.add("is-in");
  }

  function showError(msg) {
    err.textContent = msg;
    err.hidden = false;
    input.setAttribute("aria-invalid", "true");
    out.hidden = true;
  }
  function clearError() { err.hidden = true; err.textContent = ""; input.removeAttribute("aria-invalid"); }

  async function run(value, { focus = true, source = "button" } = {}) {
    if (busy) return;
    busy = true;
    form.setAttribute("aria-busy", "true");
    $("ck-go").textContent = "Checking…";
    try {
      await ready;
      // Samples use the sample keys. Anything pasted, dropped or linked uses only the live registry
      // and log (meta tags above), or a key the user pins: never the sample keys, whose seeds are public.
      let keys = fromSample ? demo.keys : (liveKeys || C.noRegistry());
      if (pkIn.value.trim()) {
        try { keys = await C.pinnedKey(pkIn.value, keys); } catch (e) { showError(e.message); return; }
      }
      const receiptTrust = fromSample ? demo.receiptTrust : (liveTrust || undefined);
      const r = await C.check(value ?? input.value, receiptIn.value, { keys, receiptTrust, seen });
      // Stats (off unless enabled at build): the verdict and how the message arrived, never the message.
      if (window.vstat) window.vstat("checker_run", { verdict: r.verdict, source });
      if (r.verdict === "unreadable") { showError(r.summary); live.textContent = r.summary; if (focus) input.focus(); return; }
      clearError();
      render(r, { focus });
    } catch (e) {
      showError("Something went wrong while checking. Nothing was sent anywhere. Try again.");
    } finally {
      busy = false;
      form.removeAttribute("aria-busy");
      $("ck-go").textContent = "Check message";
    }
  }

  form.addEventListener("submit", e => { e.preventDefault(); run(); });
  input.addEventListener("input", () => { fromSample = false; if (!err.hidden) clearError(); });
  input.addEventListener("paste", () => setTimeout(() => run(undefined, { focus: false, source: "paste" }), 0));

  // Samples are signed fresh on every click, so "Valid" is always inside the 5 minute window.
  document.querySelectorAll(".ck-chip").forEach(b => b.addEventListener("click", async () => {
    await ready;
    const all = await demo.samples();
    const s = all[b.dataset.sample];
    input.value = s.wire;
    receiptIn.value = s.receipt || "";
    $("ck-receipt-box").open = !!s.receipt;
    pkIn.value = "";
    document.querySelectorAll(".ck-chip").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
    fromSample = true;
    run(undefined, { source: "sample" });
  }));

  // Files: dropped or picked. Bytes are shown as hex so you can see what was checked.
  async function takeFile(f) {
    if (!f) return;
    fromSample = false;
    if (f.size > 4 * 1024 * 1024) { showError("That file is over 4 MB. The checker reads messages up to 2 MB."); return; }
    const bytes = new Uint8Array(await f.arrayBuffer());
    const parsed = (() => { try { return C.parseInput(bytes); } catch { return null; } })();
    input.value = parsed && parsed.encoding === "raw bytes" ? Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("") : new TextDecoder().decode(bytes);
    run(undefined, { source: "file" });
  }
  $("ck-file").addEventListener("change", e => takeFile(e.target.files[0]));
  ["dragenter", "dragover"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("is-over"); }));
  ["dragleave", "drop"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove("is-over"); }));
  drop.addEventListener("drop", e => takeFile(e.dataTransfer.files[0]));

  $("ck-clear").addEventListener("click", () => {
    input.value = ""; receiptIn.value = ""; pkIn.value = ""; out.hidden = true; clearError(); fromSample = false;
    document.querySelectorAll(".ck-chip").forEach(x => x.removeAttribute("aria-pressed"));
    input.focus();
  });
  $("ck-again").addEventListener("click", () => $("ck-clear").click());
  $("ck-copy").addEventListener("click", async () => {
    if (!last) return;
    const b = $("ck-copy");
    const text = [`VERNOT check: ${KICKER[last.verdict]}. ${last.headline}.`, last.summary, "", ...last.checks.map(c => `${STATE[c.state]}: ${c.label}. ${c.detail}`)].join("\n");
    try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; } catch { b.textContent = "Copy failed"; }
    setTimeout(() => (b.textContent = "Copy result"), 1600);
  });

  // A link like verify.html#m=<base64url> checks that message on load (it stays in the address bar, never sent to a server).
  const m = new URLSearchParams(location.hash.slice(1)).get("m");
  if (m) { input.value = m; run(undefined, { focus: false, source: "link" }); }
})();
