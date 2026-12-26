// Drives r/index.html and its translations (<lang>/r/index.html). Checking is VernotLink
// (assets/receipt-link.js); this file renders. Every sentence comes from the page's own #rl-t block,
// so a translated page speaks its language. Everything from the link (names, note, acknowledgement
// names) is only ever set with textContent.
(() => {
  const L = window.VernotLink;
  const $ = id => document.getElementById(id);
  const status = $("rl-status"), errEl = $("rl-err"), out = $("rl-out");
  if (!L || !status) return;

  // The English page sends a reader to their own language, keeping the fragment (it never leaves the browser).
  const lang = document.documentElement.lang || "en";
  const TRANSLATED = (document.querySelector('meta[name="vernot-link-langs"]')?.content || "").split(" ").filter(Boolean);
  if (lang === "en" && !sessionStorage.getItem("rl-en")) {
    const pick = (navigator.languages || [navigator.language || ""]).map(x => {
      const l = String(x).toLowerCase();
      if (l.startsWith("zh")) return /hant|tw|hk|mo/.test(l) ? "zh-Hant" : "zh-Hans";
      return l.split("-")[0];
    }).find(c => c === "en" || TRANSLATED.includes(c));
    if (pick && pick !== "en") { location.replace(`/${pick}/r/${location.hash}`); return; }
  }
  // Choosing English in the language list keeps this tab on English.
  // The language list keeps the fragment too, or the other language would open without the key.
  document.querySelectorAll(".read-in a[hreflang]").forEach(a => {
    a.href = a.getAttribute("href").replace(/#.*$/, "") + location.hash;
    if (a.hreflang === "en") a.addEventListener("click", () => sessionStorage.setItem("rl-en", "1"));
  });

  const T = {};
  document.querySelectorAll("#rl-t [data-k]").forEach(s => { T[s.dataset.k] = s.textContent; });
  const t = (k, v = {}) => (T[k] || k).replace(/\{(\w+)\}/g, (m, n) => (n in v ? String(v[n]) : m));

  const ICON = {
    valid: '<path d="M5 12.5l4.5 4.5L19 7.5" />',
    review: '<path d="M12 7v6" /><path d="M12 17h.01" />',
    invalid: '<path d="M7 7l10 10M17 7L7 17" />',
  };
  const svg = s => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${ICON[s]}</svg>`;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const meta = n => document.querySelector(`meta[name="${n}"]`)?.content?.trim();
  const locale = lang === "en" ? undefined : lang;
  const localTime = x => { const d = new Date(x); return isNaN(d) ? String(x) : d.toLocaleString(locale, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }); };
  const shortHex = h => h && h.length > 16 ? `${h.slice(0, 8)}…${h.slice(-6)}` : h;
  const size = n => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
  const fail = msg => { status.hidden = true; errEl.textContent = msg; errEl.hidden = false; };

  status.textContent = t("opening");
  const frag = L.parseLinkFragment(location.hash);
  if (!frag) return fail(t("incomplete"));
  const api = meta("vernot-api");
  if (!api) return fail(t("noApi"));

  let keys = null, trust;
  try { if (meta("vernot-registry") && meta("vernot-registry-pk")) keys = L.registryKeys(meta("vernot-registry"), meta("vernot-registry-pk")).resolver; } catch { keys = null; }
  const noKeys = { resolve: async () => null };

  let opened = null, sigOk = false;
  function row(dl, k, v) { dl.append(el("dt", null, k), el("dd", null, v)); }

  async function start() {
    if (meta("vernot-log-pk") && meta("vernot-receipt-origin") && meta("vernot-attester-pk")) {
      try { trust = await L.liveReceiptTrust(meta("vernot-log-pk"), meta("vernot-receipt-origin"), meta("vernot-attester-pk")); } catch { trust = undefined; }
    }
    try {
      opened = await L.openAndCheck(api, frag.id, frag.key, keys || noKeys, trust, () => { status.textContent = t("slow"); });
    } catch (e) {
      if (e && e.status === 404) return fail(t("gone"));
      // A link to one receipt with no record behind it opens on the report page. The key stays after the #.
      if (/bad_payload:unknown_member:receipt$/.test(String(e && e.message))) return location.replace("/report/" + location.hash);
      if (/wrong_key_or_tampered|bad_payload/.test(String(e && e.message))) return fail(t("damaged"));
      if (e && e.message === "clock_off") return fail(t(e.offMs > 0 ? "clockFast" : "clockSlow"));
      if (e && e.status === 429) return fail(t("busy"));
      return fail(t("netErr", { code: (e && (e.status || e.message)) || "network" }));
    }
    render();
  }

  function render() {
    const { payload, report, owner, theft } = opened;
    const hasStamp = !!payload.bundle.stamp && payload.bundle.stamp.status === "stamped";
    sigOk = report.problems.length === 0 && !!report.signer;
    const verdict = !sigOk ? "invalid" : owner?.verified ? "valid" : "review";
    const v = $("rl-verdict");
    v.className = `ck-verdict ck-v-${verdict}`;
    v.querySelector(".ck-badge").innerHTML = svg(verdict);
    $("rl-kicker").textContent = t({ valid: "kOk", review: "kReview", invalid: "kBad" }[verdict]);
    let head, sum;
    if (!sigOk) {
      head = t(theft ? "hTheft" : keys ? "hBad" : "hNoKeys");
      sum = theft ? t("sTheft", { stamped: localTime(theft.stampedAt), reported: localTime(theft.reportedAt), since: localTime(theft.since) }) : keys ? t("sBad", { problems: report.problems.join("; ") }) : t("sNoKeys");
    } else {
      const d = owner?.domain;
      head = owner?.verified ? t("hSent", { domain: d }) : owner ? t("hUnverified") : t("hSigned");
      sum = owner?.verified ? t("sSent", { domain: d }) : owner ? t("sUnverified", { domain: d }) : t("sSigned");
      if (report.stamped) sum += " " + t("sStamped", { time: localTime(report.stampedAt) });
      else if (hasStamp && !trust) sum += " " + t("sStampUnchecked");
      else if (!hasStamp) sum += " " + t("sNoStamp");
    }
    $("rl-h").textContent = head;
    // The title names the record's real state: stamped only when the stamp checked.
    if (sigOk && report.stamped) $("rl-title").textContent = t("h1Stamped");
    $("rl-own").hidden = !sigOk; // no invitation beside a record that does not hold
    $("rl-sum").textContent = sum;
    $("rl-ask").hidden = !sigOk || !!owner?.verified; // the page can't say who sent it, so say how to find out

    const dl = $("rl-facts");
    dl.replaceChildren();
    if (payload.bundle.manifest.subject) row(dl, t("fSubject"), payload.bundle.manifest.subject);
    if (report.signedAt) row(dl, t("fSigned"), localTime(report.signedAt));
    if (report.stamped) row(dl, t("fStamped"), localTime(report.stampedAt));
    row(dl, t("fExpires"), localTime(opened.expires_at));
    // The signing key is for people who want to check further, so it sits behind Details.
    const more = $("rl-more-facts");
    more.replaceChildren();
    if (report.signer) row(more, t("fKey"), report.signer);
    if (report.signer && opened.agentId) row(more, t("fAgent"), opened.agentId);
    $("rl-more").hidden = !report.signer;

    if (payload.note) { $("rl-note-text").textContent = payload.note; $("rl-note").hidden = false; }

    $("rl-files").replaceChildren(...payload.bundle.manifest.items.map(i => {
      const li = el("li");
      li.append(el("b", null, i.name), el("span", "small", " " + t("fileLine", { kind: i.kind, size: size(i.size), hash: shortHex(i.sha256) })));
      return li;
    }));
    renderAcks(opened.acks);
    const mine = remembered();
    if (mine) acknowledged(mine); // the list can lag about a minute, so it is not asked
    status.hidden = true;
    out.hidden = false;
  }

  function renderAcks(acks) {
    const ul = $("rl-acks");
    $("rl-acks-wrap").hidden = false;
    if (!acks.length) { ul.replaceChildren(el("li", "ck-hint", t("nobody"))); return; }
    ul.replaceChildren(...acks.map(a => el("li", null, t("ackLine", { name: a.name || t("anon"), time: localTime(a.at) }))));
  }

  async function checkFiles(list) {
    if (!opened || !list.length) return;
    const ul = $("rl-copies");
    ul.replaceChildren(el("li", "ck-hint", t("hashing")));
    const res = await L.checkCopies(opened.payload, [...list]);
    ul.replaceChildren(...res.map(r => el("li", r.match && sigOk ? "rl-ok" : "rl-bad",
      r.match ? t(sigOk ? "match" : "matchBad", { file: r.file, name: r.match }) : `${t("noMatch", { file: r.file })} ${t("noMatchDo")}`)));
  }
  $("rl-file").addEventListener("change", e => checkFiles(e.target.files || []));
  const drop = $("rl-drop");
  ["dragenter", "dragover"].forEach(x => drop.addEventListener(x, e => { e.preventDefault(); drop.classList.add("is-over"); }));
  ["dragleave", "drop"].forEach(x => drop.addEventListener(x, e => { e.preventDefault(); drop.classList.remove("is-over"); }));
  drop.addEventListener("drop", e => checkFiles(e.dataTransfer?.files || []));

  // This browser remembers that it acknowledged this link (the time only), so a reload doesn't ask again.
  const ACK_KEY = `rl-ack:${frag.id}`;
  function remembered() { try { return localStorage.getItem(ACK_KEY); } catch { return null; } }
  function acknowledged(at) {
    const btn = $("rl-ack-go"), done = $("rl-ack-done");
    done.textContent = t("ackDone", { time: localTime(at) });
    done.hidden = false;
    // The button and the line under it both say it is done.
    btn.disabled = true;
    btn.textContent = t("ackBtnDone");
    btn.classList.add("ghost", "is-done");
    $("rl-name").disabled = true;
  }
  $("rl-ack").addEventListener("submit", async e => {
    e.preventDefault();
    const btn = $("rl-ack-go"), done = $("rl-ack-done");
    btn.disabled = true;
    try {
      const a = await L.acknowledge(api, frag.id, frag.key, $("rl-name").value);
      try { localStorage.setItem(ACK_KEY, a.at); } catch { /* private window: nothing to remember */ }
      acknowledged(a.at);
      $("rl-acks-wrap").hidden = !opened.acks.length;
    } catch (err) {
      btn.disabled = false;
      done.textContent = t(err && err.status === 409 ? "ackFull" : err && err.status === 429 ? "ackBusy" : "ackErr");
      done.hidden = false;
    }
  });

  // Pasting another link into this tab changes only the fragment: open it fresh.
  addEventListener("hashchange", () => location.reload());
  start();
})();
