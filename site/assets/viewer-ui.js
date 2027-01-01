// Drives receipts.html. Checking is VernotViewer (assets/viewer.js); this file reads input and renders.
// Text from the file is only ever set with textContent, never innerHTML.
(() => {
  const C = window.VernotViewer;
  const $ = id => document.getElementById(id);
  const form = $("vw-form"), input = $("vw-in"), pkIn = $("vw-pk"), err = $("vw-err");
  const out = $("vw-out"), live = $("vw-live"), drop = $("vw-drop");
  if (!form || !C) return;

  const KICKER = { valid: "Checks out", review: "Check needed", invalid: "Does not hold", unsigned: "Not signed" };
  const STATE = { pass: "Pass", warn: "Caution", fail: "Fail", skip: "Not checked" };
  const ICON = {
    pass: '<path d="M5 12.5l4.5 4.5L19 7.5" />',
    warn: '<path d="M12 7v6" /><path d="M12 17h.01" />',
    fail: '<path d="M7 7l10 10M17 7L7 17" />',
    skip: '<path d="M7 12h10" />',
  };
  const VICON = { valid: "pass", review: "warn", invalid: "fail", unsigned: "skip" };
  const svg = s => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${ICON[s]}</svg>`;

  let demo, checkerDemo, seen, last, lastText = "", busy = false, fromSample = false;
  const ready = Promise.all([C.makeViewerDemo(), C.makeDemo()]).then(([d, cd]) => { demo = d; checkerDemo = cd; seen = C.newSeenList(); });
  // Production: the same meta tags as the checker (vernot-registry, vernot-registry-pk, and the three
  // receipt log tags). Without them, opened files are checked against keys they carry or a pinned key.
  const meta = n => document.querySelector(`meta[name="${n}"]`)?.content?.trim();
  let liveKeys = null;
  try { if (meta("vernot-registry") && meta("vernot-registry-pk")) liveKeys = C.registryKeys(meta("vernot-registry"), meta("vernot-registry-pk")); } catch { liveKeys = null; }
  if (!liveKeys) { const n = $("vw-nolive"); if (n) n.hidden = false; }
  let liveTrust = null;
  if (meta("vernot-log-pk") && meta("vernot-receipt-origin") && meta("vernot-attester-pk"))
    C.liveReceiptTrust(meta("vernot-log-pk"), meta("vernot-receipt-origin"), meta("vernot-attester-pk"), meta("vernot-shard-pks")).then(t => { liveTrust = t; }, () => { liveTrust = null; });

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const shortHex = h => h && h.length > 16 ? `${h.slice(0, 10)}…${h.slice(-6)}` : h;
  const localTime = t => { const d = new Date(t); return isNaN(d) ? String(t) : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" }); };
  const clock = t => { const d = new Date(t); return isNaN(d) ? "" : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }); };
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
  function card(title) { const c = el("section", "ck-panel"); c.append(el("h3", null, title)); return c; }
  const statusPill = s => s === "active" ? pill("pass", "Active") : s === "revoked" ? pill("fail", "Revoked") : s === "expired" ? pill("fail", "Expired") : pill("fail", "Not found");
  const name = p => C.partyName(p);
  const sentence = s => s.replace(/_/g, " ");

  function checksList(checks) {
    const ol = el("ol", "ck-checks");
    for (const k of checks) {
      const li = el("li", `ck-check ck-${k.state}`);
      const ic = el("span", "ck-ci"); ic.innerHTML = svg(k.state);
      const txt = el("div"), top = el("p", "ck-cl");
      top.append(el("strong", null, k.label), " ", el("span", "ck-state", STATE[k.state]));
      txt.append(top, el("p", "ck-cd", k.detail));
      li.append(ic, txt);
      ol.append(li);
    }
    return ol;
  }

  function approvalBox(a) {
    const box = el("div", `vw-approval vw-${a.decision === "approved" ? "yes" : "no"}`);
    const dl = el("dl", "ck-dl");
    row(dl, "Decision", a.decision === "approved" ? "Approved" : "Said no");
    row(dl, a.ownKey ? "Person named" : "Person", a.principal ? a.principal.replace(/^mailto:/, "") : "Not named");
    row(dl, "Confirmed with", a.method ? sentence(a.method) : "");
    row(dl, "Signed by key", name(a.approver));
    row(dl, "For", sentence(a.action.replace(/^mcp:tool:/, "tool ")));
    row(dl, "Signed at", localTime(a.signedAt));
    row(dl, "Good until", a.expiresAt ? localTime(a.expiresAt) : "");
    row(dl, "Note", a.reasonSha256 ? "Kept private. Only its fingerprint was signed." : "");
    row(dl, "Check", pill(a.state, a.detail));
    box.append(dl);
    return box;
  }

  function modelLine(m) {
    return `${m.provider} ${m.model}${m.version ? `, version ${m.version}` : ""}${m.system_prompt_sha256 || m.prompt_sha256 ? ". Prompts fingerprinted, not shown." : ""}`;
  }

  function renderTrail(r, body) {
    const grid = el("div", "ck-grid");
    if (r.kind === "trail") {
      const c = card("Who did it"), dl = el("dl", "ck-dl");
      const a = r.agent;
      if (a && a.status !== "unknown") {
        row(dl, "Agent", a.agentId || "Not named");
        row(dl, "Owner", a.owner || "Not named");
        row(dl, "Key status", statusPill(a.status));
        row(dl, "Found in", a.source);
      } else c.append(el("p", "ck-note ck-claim", "The trail names a key that no registry or file here knows. Nobody can say who signed it."));
      if (a) row(dl, "Key ID", shortHex(a.keyId), { mono: true, copy: a.keyId });
      c.append(dl);
      grid.append(c);
      const s = card("At a glance"), sl = el("dl", "ck-dl");
      const first = r.steps[0], lastStep = r.steps[r.steps.length - 1];
      row(sl, "Steps", String(r.records));
      if (first) row(sl, "From", localTime(first.at));
      if (lastStep) row(sl, "To", localTime(lastStep.at));
      const aps = r.steps.filter(x => x.approval);
      row(sl, "Approvals", aps.length ? aps.map(x => `${x.approval.decision === "approved" ? "Yes" : "No"}${x.approval.ownKey ? ", under the agent's own key" : ` from ${x.approval.principal ? x.approval.principal.replace(/^mailto:/, "") : name(x.approval.approver)}`}${x.approval.late ? ", after the action ran" : ""}`).join("; ") : "None recorded");
      row(sl, "Model", r.models.length ? r.models.map(modelLine).join("; ") : "Not signed");
      row(sl, "Complete", r.sealed ? "Yes, closed with a signed final step" : "Not confirmed");
      s.append(sl);
      grid.append(s);
    } else if (r.approval) {
      const c = card("The approval");
      c.append(approvalBox(r.approval));
      grid.append(c);
      const g = card("The agent it covers"), dl = el("dl", "ck-dl");
      row(dl, "Agent", name(r.agent));
      row(dl, "Key status", r.agent && r.agent.status !== "unknown" ? statusPill(r.agent.status) : "Not found");
      row(dl, "Action fingerprint", shortHex(r.approval.target), { mono: true, copy: r.approval.target });
      g.append(dl);
      grid.append(g);
    }
    if (r.verdict !== "invalid") body.append(grid);

    if (r.kind === "trail" && r.steps.length) {
      body.append(el("h3", "ck-sub", "What happened"));
      const ol = el("ol", "vw-steps");
      for (const st of r.steps) {
        const li = el("li", `vw-step ck-${st.state}`);
        const head = el("div", "vw-step-h");
        const ic = el("span", "ck-ci"); ic.innerHTML = svg(st.state);
        const t = el("div", "vw-step-t");
        t.append(el("p", "vw-when", `Step ${st.seq + 1} · ${clock(st.at)}`), el("p", "vw-title", st.title));
        head.append(ic, t);
        li.append(head);
        if (st.problem) li.append(el("p", "vw-problem", st.problem));
        for (const [k, v] of st.details) {
          const d = el("div", "vw-detail");
          d.append(el("p", "vw-dk", k));
          const pre = el("pre", "selectable vw-pre"); pre.textContent = v;
          d.append(pre);
          li.append(d);
        }
        if (st.approval) li.append(approvalBox(st.approval));
        const foot = [];
        if (st.model) foot.push(`Model: ${modelLine(st.model)}`);
        if (st.receipt) foot.push(`Receipt: ${st.receipt.detail}`);
        if (foot.length) li.append(el("p", "vw-foot", foot.join(" ")));
        ol.append(li);
      }
      body.append(ol);
    }

    body.append(el("h3", "ck-sub", "Every check"), checksList(r.checks));
    if (r.verdict === "invalid") { grid.style.marginTop = "22px"; body.append(grid); }

    if (r.kind === "trail") {
      const d = el("details", "ck-more ck-tech");
      d.append(el("summary", null, "Technical details"));
      const dl = el("dl", "ck-dl");
      row(dl, "Trail ID", r.trailId, { mono: true, copy: r.trailId });
      row(dl, "Last fingerprint", shortHex(r.head), { mono: true, copy: r.head });
      d.append(dl, el("p", "ck-hint", "Keep the last fingerprint. A later copy of this trail must end at the same one."));
      const tl = el("dl", "ck-dl");
      for (const st of r.steps) row(tl, `Step ${st.seq + 1}`, shortHex(st.fingerprint), { mono: true, copy: st.fingerprint });
      d.append(tl);
      body.append(d);
    }
  }

  // One signed message: the checker's report, kept short.
  function renderMessage(r, body) {
    const grid = el("div", "ck-grid");
    if (r.signer) {
      const s = r.signer, c = card(r.signerVerified ? "Who signed it" : "Who it claims to be from"), dl = el("dl", "ck-dl");
      row(dl, "Agent", s.agentId);
      row(dl, "Owner", s.owner);
      row(dl, "Key status", r.signerVerified ? statusPill(s.status) : "Not proven");
      row(dl, "Key ID", shortHex(s.keyId), { mono: true, copy: s.keyId });
      c.append(dl);
      grid.append(c);
    }
    const c = card("The message");
    if (r.message) {
      const dl = el("dl", "ck-dl");
      row(dl, "Type", sentence(r.message.type));
      row(dl, "Says", el("p", "ck-content selectable", r.message.content));
      row(dl, "Signed at", localTime(r.message.timestamp));
      c.append(dl);
    } else c.append(el("p", "ck-note", "Hidden. Content is shown only when the signature checks out."));
    grid.append(c);
    body.append(grid, el("h3", "ck-sub", "Every check"), checksList(r.checks));
  }

  function render(r, { focus }) {
    last = r;
    const v = $("vw-verdict");
    v.className = `ck-verdict ck-v-${r.verdict}`;
    v.querySelector(".ck-badge").innerHTML = svg(VICON[r.verdict] || "skip");
    $("vw-kicker").textContent = KICKER[r.verdict] || "";
    $("vw-h").textContent = r.headline;
    $("vw-sum").textContent = r.summary;
    $("vw-time").textContent = `Checked on this device in ${r.ms} ms.`;
    $("vw-sharenote").hidden = true;
    const body = $("vw-body");
    body.replaceChildren();
    if (r.kind) renderTrail(r, body); else renderMessage(r, body);
    out.hidden = false;
    live.textContent = `${KICKER[r.verdict] || ""}. ${r.headline}. ${r.summary}`;
    if (focus) {
      out.focus({ preventScroll: true });
      const head = document.querySelector(".site-head");
      const top = out.getBoundingClientRect().top + scrollY - (head && /sticky|fixed/.test(getComputedStyle(head).position) ? head.offsetHeight : 0) - 12; // the header's own height: at the top of the page its bottom also counts the preview bar above it
      scrollTo({ top, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
  }

  function showError(msg) { err.textContent = msg; err.hidden = false; input.setAttribute("aria-invalid", "true"); out.hidden = true; }
  function clearError() { err.hidden = true; err.textContent = ""; input.removeAttribute("aria-invalid"); }

  async function run(value, { focus = true, source = "button" } = {}) {
    if (busy) return;
    busy = true;
    form.setAttribute("aria-busy", "true");
    $("vw-go").textContent = "Checking…";
    try {
      await ready;
      const text = value ?? input.value;
      lastText = text;
      // Samples use the sample keys. Anything pasted, opened or linked uses only the live registry,
      // keys the file carries (shown as unconfirmed), or a key the user pins: never the sample keys.
      let keys = fromSample ? demo.keys : (liveKeys || C.noRegistry());
      if (pkIn.value.trim()) {
        try { keys = await C.pinnedKey(pkIn.value, keys); } catch (e) { showError(e.message); return; }
      }
      const receiptTrust = fromSample ? demo.receiptTrust : (liveTrust || undefined);
      let r = await C.view(text, { keys, receiptTrust });
      if (r === null) {
        if (!text.trim()) { showError("Paste a trail, an approval or a signed message first."); return; }
        const mk = fromSample ? checkerDemo.keys : keys;
        r = await C.check(text, undefined, { keys: mk, receiptTrust: fromSample ? checkerDemo.receiptTrust : receiptTrust, seen });
      }
      if (window.vstat) window.vstat("viewer_run", { verdict: r.verdict, kind: r.kind || "message", source });
      if (r.verdict === "unreadable") { showError(r.summary); live.textContent = r.summary; if (focus) input.focus(); return; }
      clearError();
      render(r, { focus });
    } catch (e) {
      showError("Something went wrong while checking. Nothing was sent anywhere. Try again.");
    } finally {
      busy = false;
      form.removeAttribute("aria-busy");
      $("vw-go").textContent = "Open";
    }
  }

  form.addEventListener("submit", e => { e.preventDefault(); run(); });
  $("vw-go").disabled = false;
  input.addEventListener("input", () => { fromSample = false; if (!err.hidden) clearError(); });
  input.addEventListener("paste", () => setTimeout(() => run(undefined, { focus: false, source: "paste" }), 0));

  document.querySelectorAll(".ck-chip").forEach(b => b.addEventListener("click", async () => {
    await ready;
    const all = await demo.samples();
    input.value = all[b.dataset.sample];
    pkIn.value = "";
    document.querySelectorAll(".ck-chip").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
    fromSample = true;
    run(undefined, { source: "sample" });
  }));

  async function takeFile(f) {
    if (!f) return;
    fromSample = false;
    if (f.size > 4 * 1024 * 1024) { showError("That file is over 4 MB. The viewer reads files up to 4 MB."); return; }
    const bytes = new Uint8Array(await f.arrayBuffer());
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    const binary = bytes.some((c, i) => i < 4096 && c < 9);
    input.value = binary ? Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("") : text;
    run(undefined, { source: "file" });
  }
  $("vw-file").addEventListener("change", e => takeFile(e.target.files[0]));
  ["dragenter", "dragover"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("is-over"); }));
  ["dragleave", "drop"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove("is-over"); }));
  drop.addEventListener("drop", e => takeFile(e.dataTransfer.files[0]));

  $("vw-clear").addEventListener("click", () => {
    input.value = ""; pkIn.value = ""; out.hidden = true; clearError(); fromSample = false; lastText = "";
    document.querySelectorAll(".ck-chip").forEach(x => x.removeAttribute("aria-pressed"));
    if (location.hash) history.replaceState(null, "", location.pathname);
    input.focus();
  });
  $("vw-again").addEventListener("click", () => $("vw-clear").click());
  $("vw-print").addEventListener("click", () => print());
  $("vw-copy").addEventListener("click", async () => {
    if (!last) return;
    const b = $("vw-copy");
    const lines = [`VERNOT receipt viewer: ${KICKER[last.verdict]}. ${last.headline}.`, last.summary, ""];
    if (last.steps) for (const st of last.steps) lines.push(`Step ${st.seq + 1}, ${new Date(st.at).toISOString()}: ${st.title}.${st.problem ? ` ${st.problem}` : ""}`);
    lines.push("", ...last.checks.map(c => `${STATE[c.state]}: ${c.label}. ${c.detail}`));
    try { await navigator.clipboard.writeText(lines.join("\n")); b.textContent = "Copied"; } catch { b.textContent = "Copy failed"; }
    setTimeout(() => (b.textContent = "Copy summary"), 1600);
  });
  // The link holds the file itself after the #. Browsers never send that part to a server.
  $("vw-share").addEventListener("click", async () => {
    const note = $("vw-sharenote"), b = $("vw-share");
    note.hidden = false;
    if (fromSample) { note.textContent = "Samples use keys that exist only on this page, so a shared sample would show an unknown agent. Share your own trail instead."; return; }
    const f = await C.shareFragment(lastText).catch(() => null);
    if (!f) { note.textContent = "This trail is too large for a link. Share the file instead; anyone can open it here."; return; }
    const url = `${location.origin}${location.pathname}#${f}`;
    history.replaceState(null, "", `#${f}`);
    try { await navigator.clipboard.writeText(url); b.textContent = "Link copied"; } catch { b.textContent = "Copy the address bar"; }
    note.textContent = `The link holds the whole trail (${url.length.toLocaleString()} characters) and is checked again by whoever opens it. ${url.length > 8000 ? "Some chat apps cut long links; if it breaks, share the file." : ""}`;
    setTimeout(() => (b.textContent = "Copy share link"), 1800);
  });

  // receipts.html#v1.<data> opens a shared trail; #m=<base64url> opens one message, like the checker.
  (async () => {
    const h = location.hash.slice(1);
    if (!h) {
      // A file the Verify page handed over. Read once, so a reload starts empty.
      let t = null;
      try { t = sessionStorage.getItem("vernot-open"); sessionStorage.removeItem("vernot-open"); } catch { /* no storage: open empty */ }
      if (t) { input.value = t; run(undefined, { focus: false, source: "verify" }); }
      return;
    }
    if (h.startsWith("v1.")) {
      try { input.value = await C.readFragment(h); } catch (e) { showError(e.message); return; }
      run(undefined, { focus: false, source: "link" });
    } else {
      const m = new URLSearchParams(h).get("m");
      if (m) { input.value = m; run(undefined, { focus: false, source: "link" }); }
    }
  })();
})();
