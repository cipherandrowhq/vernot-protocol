// The receipt viewer page: a trail, an approval or one signed message, explained in plain words for
// people who do not code. Checking runs in the browser (assets/viewer.js, built by checker/build.mjs
// from the VERNOT library); assets/viewer-ui.js drives the page.

const SAMPLES = [
  ["approved", "Approved payment", "ok"],
  ["edited", "Edited after signing", "bad"],
  ["denied", "Ran after a no", "bad"],
  ["open", "Missing its end", "warn"],
  ["approval", "One approval", "ok"],
];

export const receipts = {
  path: "receipts.html",
  title: "VERNOT receipt viewer: see what an AI agent did",
  seoTitle: "VERNOT receipt viewer: read an AI agent's signed trail and approvals",
  description: "Open a VERNOT trail or agent receipt to see what an agent did, when, which person approved it (human in the loop) and which model ran. Checked in your browser; nothing is uploaded.",
  schema: ["org", "webpage"],
  crumbs: [["Receipt viewer"]],
  styles: ["/assets/checker.css", "/assets/viewer.css"],
  scripts: ["/assets/viewer.js", "/assets/viewer-ui.js"],
  body: `<section class="band ck vw"><div class="wrap ck-wrap">
__CRUMBS__
<h1>See what an agent did</h1>
<p class="lede">Open a trail, an approval or a signed message. See who did what, when, who approved it, and whether every signature holds.</p>
<p class="ck-private"><svg class="ck-i" aria-hidden="true" viewBox="0 0 24 24"><path d="M6 10V8a6 6 0 1 1 12 0v2h1v11H5V10zm2 0h8V8a4 4 0 1 0-8 0z" fill="currentColor"/></svg>Checked in your browser. The file is never uploaded, and share links keep it after the #, which browsers do not send.</p>
<p class="ck-preview" id="vw-nolive" role="note" hidden><strong>Live registry not connected yet.</strong> Samples use sample keys built into this page. A file you open is checked against keys it carries, shown as unconfirmed, or a key you add below.</p>

<form id="vw-form" class="ck-card" novalidate>
<div class="ck-samples" role="group" aria-labelledby="vw-samples-l">
<span id="vw-samples-l" class="ck-samples-l">Try a sample</span>
${SAMPLES.map(([id, label, tone]) => `<button type="button" class="ck-chip" data-sample="${id}" data-tone="${tone}">${label}</button>`).join("")}
</div>
<label for="vw-in" class="ck-label">Trail, approval or message</label>
<p id="vw-hint" class="ck-hint">A trail file (one record per line), a JSON bundle with <code>records</code> and <code>keys</code>, an approval, or a signed message in hex or base64. You can also drop a file here.</p>
<div class="ck-drop" id="vw-drop">
<textarea id="vw-in" rows="7" spellcheck="false" autocomplete="off" autocapitalize="off" aria-describedby="vw-hint vw-err" placeholder="Paste here, or open a file"></textarea>
<div class="ck-dropmsg" aria-hidden="true">Drop to open</div>
</div>
<p id="vw-err" class="ck-err" role="alert" hidden></p>
<details class="ck-more"><summary>Check against your own key <span class="ck-opt">for developers</span></summary>
<label for="vw-pk" class="ck-label">ML-DSA-44 public key (base64)</label>
<p class="ck-hint">For testing before the key is registered. A pinned key has no revocation status.</p>
<textarea id="vw-pk" rows="3" spellcheck="false" autocomplete="off"></textarea>
</details>
<div class="ck-actions">
<button type="submit" class="btn" id="vw-go" disabled>Open</button>
<label class="btn ghost ck-file">Open a file<input type="file" id="vw-file" class="ck-sr" accept=".jsonl,.json,.txt,.bin,application/json,text/plain"></label>
<button type="button" class="btn ghost" id="vw-clear">Clear</button>
</div>
</form>

<section id="vw-out" class="ck-out" aria-labelledby="vw-h" tabindex="-1" hidden>
<div id="vw-verdict" class="ck-verdict">
<span class="ck-badge" aria-hidden="true"></span>
<div><p class="ck-kicker" id="vw-kicker"></p><h2 id="vw-h"></h2><p id="vw-sum" class="ck-sum"></p></div>
</div>
<div id="vw-body"></div>
<div class="ck-actions ck-after">
<button type="button" class="btn ghost" id="vw-share">Copy share link</button>
<button type="button" class="btn ghost" id="vw-copy">Copy summary</button>
<button type="button" class="btn ghost" id="vw-print">Print</button>
<button type="button" class="btn ghost" id="vw-again">Open another</button>
<span class="small" id="vw-time"></span>
</div>
<p class="small" id="vw-sharenote" hidden></p>
</section>
<div id="vw-live" class="ck-sr" role="status" aria-live="polite"></div>

<h2 class="ck-h2">What the viewer shows</h2>
<div class="ck-explain">
<div><h3>Who did what</h3><p>Each step the agent signed, in order: tools it used, what came back, and its answer.</p></div>
<div><h3>Who approved it</h3><p>Every person's yes or no, how they confirmed, and the one action it covers.</p></div>
<div><h3>Which model</h3><p>The model and version the agent signed into each step. Prompts are only fingerprinted.</p></div>
<div><h3>Whether it holds</h3><p>Every signature, the order, a closing record so nothing was cut, and receipts when attached.</p></div>
</div>
<p class="small">Only key IDs are looked up; the file stays on your device. Values signed only as fingerprints stay hidden. To check trails in code, use <code>verifyTrail</code> in the <a href="/sdks.html">SDK</a>. For one message, the <a href="/verify.html">checker</a> shows more detail. For a proof file someone sent you, use the <a href="/report/">readable report</a>.</p>
<noscript><p class="ck-err">The viewer needs JavaScript, because it checks on your device.</p></noscript>
</div></section>`,
};
