// Drives r/index.html and its translations (<lang>/r/index.html). Checking is VernotLink
// (assets/receipt-link.js); this file renders. Every sentence comes from the page's own #rl-t block,
// so a translated page speaks its language. Everything from the link (names, note, acknowledgement
// names) is only ever set with textContent.
(() => {
  const L = window.VernotLink;
  const $ = id => document.getElementById(id);
  const status = $("rl-status"), errEl = $("rl-err"), out = $("rl-out");
  const ready = () => document.documentElement.classList.remove("opening"); // the loading line goes, the page comes
  if (!L || !status) return ready();
  clearTimeout(window.notStarted); // set in the page head, for a script that never arrives
  // The link as it was at first: "Skip to content" may have changed the address before this script ran.
  const hash = location.hash === "#main" ? window.linkHash || "" : location.hash;
  // Pasting another link into this tab changes only the fragment: open it fresh. "Skip to content" also changes it, and must not.
  addEventListener("hashchange", () => { if (location.hash !== "#main") location.reload(); });

  // The English page sends a reader to their own language, keeping the fragment (it never leaves the browser).
  const lang = document.documentElement.lang || "en";
  const TRANSLATED = (document.querySelector('meta[name="vernot-link-langs"]')?.content || "").split(" ").filter(Boolean);
  if (lang === "en" && !sessionStorage.getItem("rl-en")) {
    const pick = (navigator.languages || [navigator.language || ""]).map(x => {
      const l = String(x).toLowerCase();
      if (l.startsWith("zh")) return /hant|tw|hk|mo/.test(l) ? "zh-Hant" : "zh-Hans";
      return l.split("-")[0];
    }).find(c => c === "en" || TRANSLATED.includes(c));
    if (pick && pick !== "en") { location.replace(`/${pick}/r/${hash}`); return; }
  }
  // Choosing English in the language list keeps this tab on English.
  // The language list keeps the fragment too, or the other language would open without the key.
  document.querySelectorAll(".read-in a[hreflang]").forEach(a => {
    a.href = a.getAttribute("href").replace(/#.*$/, "") + hash;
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
  const localTime = x => { const d = new Date(x); return isNaN(d) ? String(x) : d.toLocaleString(locale, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).replace("\u2212", "-"); };
  const size = n => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
  const fail = msg => { status.hidden = true; $("rl-err-text").textContent = msg; errEl.querySelector(".rc-seal").innerHTML = svg("review"); errEl.hidden = false; $("rl-own").hidden = true; ready(); };

  status.textContent = t("opening");
  const frag = L.parseLinkFragment(hash);
  if (!frag) return fail(t("incomplete"));
  const here = location.origin + location.pathname + hash; // the link itself, also after "Skip to content"
  const api = meta("vernot-api");
  if (!api) return fail(t("noApi"));

  let keys = null, trust;
  try { if (meta("vernot-registry") && meta("vernot-registry-pk")) keys = L.registryKeys(meta("vernot-registry"), meta("vernot-registry-pk")).resolver; } catch { keys = null; }
  const noKeys = { resolve: async () => null };

  let opened = null, sigOk = false;
  function row(dl, k, v, cls) {
    const box = el("div"), dd = el("dd", cls || null);
    for (const x of [].concat(v)) dd.append(el("span", null, x));
    box.append(el("dt", null, k), dd); dl.append(box);
  }

  // A server that never answers ends in an error, not in a loading line that stays. Each retry of a new link starts the time again.
  let late, giveUp;
  const tooLate = new Promise((_, no) => { giveUp = () => { clearTimeout(late); late = setTimeout(() => no(new Error("timeout")), 45_000); }; });

  async function start() {
    giveUp();
    if (meta("vernot-log-pk") && meta("vernot-receipt-origin") && meta("vernot-attester-pk")) {
      try { trust = await Promise.race([L.liveReceiptTrust(meta("vernot-log-pk"), meta("vernot-receipt-origin"), meta("vernot-attester-pk"), meta("vernot-shard-pks")), tooLate]); } catch { trust = undefined; }
    }
    try {
      opened = await Promise.race([L.openAndCheck(api, frag.id, frag.key, keys || noKeys, trust, () => { status.textContent = t("slow"); giveUp(); }), tooLate]);
      clearTimeout(late);
    } catch (e) {
      if (e && e.status === 404) return fail(t("gone"));
      // A link to one receipt with no record behind it opens on the report page. The key stays after the #.
      if (/bad_payload:unknown_member:receipt$/.test(String(e && e.message))) return location.replace(`/report/#${frag.id}.${frag.key}`);
      if (/wrong_key_or_tampered|bad_payload/.test(String(e && e.message))) return fail(t("damaged"));
      if (e && e.message === "clock_off") return fail(t(e.offMs > 0 ? "clockFast" : "clockSlow"));
      if (e && e.status === 429) return fail(t("busy"));
      return fail(t("netErr", { code: (e && (e.status || e.message)) || "network" }));
    }
    try { render(); } catch { out.hidden = true; fail(t("damaged")); }
  }

  let shown = null; // what the page says, reused word for word by the PDF
  function render() {
    const { payload, report, owner, theft, unreachable } = opened;
    const m = payload.bundle.manifest, hasStamp = payload.bundle.stamp?.status === "stamped";
    sigOk = report.problems.length === 0 && !!report.signer;
    const noKeys = !keys || unreachable;
    // Green needs a stamp or a confirmed sender: a signature alone has only the sender's own clock behind it.
    const tone = sigOk ? (owner ? owner.verified : report.stamped) ? "good" : "check" : theft || noKeys ? "check" : "bad";
    // Without a stamp, nothing shows it was signed while the key was good. That is not the same as a changed record.
    const keyEnded = report.problems.length > 0 && report.problems.every(p => /(?:\b|_)key_(revoked|expired)$/.test(p));
    // Until the signature holds, the names and the note are only what the link says.
    const holds = sigOk || !!theft;
    let head, sum;
    if (!sigOk) {
      head = t(theft ? "hTheft" : noKeys ? "hNoKeys" : "hBad");
      sum = theft ? t("sTheft", { stamped: localTime(theft.stampedAt), reported: localTime(theft.reportedAt), since: localTime(theft.since) }) : noKeys ? t("sNoKeys") : t(keyEnded ? "sKeyEnded" : "sBad");
    } else {
      const d = owner?.domain;
      head = t(owner && !owner.verified ? "hUnverified" : tone === "good" ? "hOk" : "hNoStamp");
      sum = owner && !owner.verified ? t("sUnverified", { domain: d }) : [
        report.stamped ? t("sStamped", { time: localTime(report.stampedAt) }) : t(hasStamp ? "sStampUnchecked" : "sNoStamp"),
        !owner && t("sWho")].filter(Boolean).join(" ");
    }
    $("rl-verdict").className = `rc-top rc-${tone}`;
    $("rl-verdict").querySelector(".rc-seal").innerHTML = svg({ good: "valid", check: "review", bad: "invalid" }[tone]);
    $("rl-h").textContent = head;
    const line = sum.replace(/(GMT|UTC)-(?=\d)/, "$1\u2011"); // keeps "GMT-5" on one line
    $("rl-sum").textContent = line;
    // The one thing the page can't vouch for stands out in the answer itself.
    const who = t("sWho");
    if (sigOk && line.endsWith(who)) $("rl-sum").replaceChildren(line.slice(0, -who.length), el("strong", null, who));
    $("rl-pdf").classList.toggle("ghost", !!owner && !owner.verified);
    const n = sigOk && report.stamped ? payload.bundle.stamp.receipt.attestation.log_index : undefined;
    const title = n === undefined ? $("rl-title").textContent : t("receiptNo", { n });
    $("rl-title").textContent = title;
    if (n !== undefined) document.title = `${title} | VERNOT`;

    // Nothing to read, download, compare or acknowledge when the record does not hold.
    $("rl-facts").hidden = !holds;
    for (const id of ["rl-acts", "rl-copy-fold", "rl-ack-fold", "rl-self", "rl-own"]) $(id).hidden = !sigOk;
    $("rl-ask").hidden = !sigOk || !!owner?.verified;

    const facts = [], files = m.items.map(i => `${i.name} (${size(i.size)})`);
    if (m.subject) facts.push([t("fSubject"), m.subject]);
    facts.push([t("fFiles"), [...files, t("filesNote")], "rc-noted"]);
    // Without a confirmed sender the answer above already says so.
    if (sigOk && owner?.verified) facts.push([t("fSender"), [owner.domain, t("sSent", { domain: owner.domain })], "rc-noted rc-sure"]);
    if (report.signedAt) facts.push([t("fSigned"), localTime(report.signedAt)]);
    if (sigOk && report.stamped && tone === "check") facts.push([t("fStamped"), localTime(report.stampedAt)]);
    const fill = (dl, rows) => { dl.replaceChildren(); rows.forEach(r => row(dl, ...r)); };
    fill($("rl-facts"), facts);
    const tech = holds ? [["SHA-256", m.items.map(i => (m.items.length > 1 ? `${i.sha256}  ${i.name}` : i.sha256)), "mono"]] : [];
    $("rl-explain").hidden = !holds;
    if (report.stamped) tech.push([t("fStamped"), `${localTime(report.stampedAt)} (${report.stampedAt})`]);
    if (report.signer) tech.push([t("fKey"), report.signer, "mono"]);
    if (report.signer && opened.agentId) tech.push([t("fAgent"), opened.agentId]);
    tech.push([t("fExpires"), localTime(opened.expires_at)]);
    if (report.problems.length) tech.push(["Error", report.problems.join("; ")]);
    fill($("rl-more-facts"), tech);

    if (payload.note && holds) { $("rl-note-text").textContent = payload.note; $("rl-note").hidden = false; }
    $("rl-print").textContent = `${t("pdfNote")} ${here}`;
    shown = { title, tone, head, sum, facts, tech, file: n === undefined ? "receipt" : `receipt-${n}` };
    $("rl-cmd").textContent = $("rl-cmd").textContent.replaceAll("receipt.json", `${shown.file}.json`);
    renderAcks(opened.acks);
    const mine = remembered();
    if (mine) acknowledged(mine); // the list can lag about a minute, so it is not asked
    status.hidden = true;
    out.hidden = false;
    ready();
  }

  function save(name, data, type) {
    const a = el("a"); a.href = URL.createObjectURL(new Blob([data], { type })); a.download = name;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }
  $("rl-pdf").addEventListener("click", () => {
    const explain = [...document.querySelectorAll("#rl-explain > div")].slice(0, 3).map(d => [d.querySelector("h3").textContent, d.querySelector("p").textContent]);
    const pdf = L.sheetPdf({ ...shown, ask: $("rl-ask").hidden ? "" : $("rl-ask").textContent, note: opened.payload.note ? [document.querySelector("#rl-note h3").textContent, opened.payload.note] : null, explain, foot: t("pdfNote"), link: here });
    if (pdf) { save(`${shown.file}.pdf`, pdf, "application/pdf"); $("rl-said").textContent = t("saved"); return; }
    // Our PDF draws Latin letters only. The browser can print every script.
    $("rl-said").textContent = t("printHint");
    const more = $("rl-more"), was = more.open;
    more.open = true;
    addEventListener("afterprint", () => { more.open = was; }, { once: true });
    setTimeout(() => print(), 50);
  });
  $("rl-json").addEventListener("click", async () => {
    try {
      const file = await L.signedFile(opened, { registry: meta("vernot-registry"), registryPk: meta("vernot-registry-pk"), logPk: meta("vernot-log-pk"), origin: meta("vernot-receipt-origin"), attesterPk: meta("vernot-attester-pk"), shardPks: meta("vernot-shard-pks") });
      save(`${shown.file}.json`, file, "application/json");
      $("rl-said").textContent = t("saved");
    } catch { $("rl-said").textContent = t("saveErr"); }
  });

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
    btn.classList.add("is-done");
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

  start().catch(() => fail(t("netErr", { code: "page" })));
})();
