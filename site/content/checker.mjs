// The free VERNOT checker page. Verification runs in the browser (assets/checker.js, built by
// checker/build.mjs from the VERNOT library); assets/checker-ui.js drives the page.

import { SITE } from "./site.mjs";

const SAMPLES = [
  ["valid", "Valid", "ok"],
  ["tampered", "Tampered", "bad"],
  ["revoked", "Revoked key", "bad"],
  ["old", "Too old", "warn"],
  ["unknown", "Unknown signer", "bad"],
  ["unsigned", "Not signed", "neutral"],
  ["hybrid", "Hybrid", "ok"],
];

export const checker = {
  path: "verify.html",
  title: "Verify a message: VERNOT",
  seoTitle: "Verify a signed AI agent message in your browser: VERNOT",
  description: "Paste a signed VERNOT message to see who signed it, whether it changed, if the key is revoked, and if it is fresh. Runs in your browser; nothing is uploaded.",
  schema: ["org", "webpage"],
  crumbs: [["Verify"]],
  styles: ["/assets/checker.css"],
  scripts: ["/assets/checker.js", "/assets/vernot-stamp.js", "/assets/checker-ui.js"],
  body: `<section class="band ck"><div class="wrap ck-wrap">
__CRUMBS__
<h1>Verify a message</h1>
<p class="lede">Paste a signed message. See who signed it, whether it changed, and whether to trust it now.</p>
<p class="ck-private"><svg class="ck-i" aria-hidden="true" viewBox="0 0 24 24"><path d="M6 10V8a6 6 0 1 1 12 0v2h1v11H5V10zm2 0h8V8a4 4 0 1 0-8 0z" fill="currentColor"/></svg>Runs in your browser. The message is never uploaded.</p>${process.env.JOBS_PAGE === "1" && process.env.AGREEMENTS ? `
<p class="ck-private">Have a saved agreement between two companies? <a href="/job/">Check it here</a>, on this device.</p>` : ""}
<p class="ck-preview" id="ck-nolive" role="note" hidden><strong>Live registry not connected yet.</strong> The samples use sample keys built into this page. A message you paste is checked only against a key you add under "Check against your own key".</p>

<form id="ck-form" class="ck-card" novalidate>
<div class="ck-samples" role="group" aria-labelledby="ck-samples-l">
<span id="ck-samples-l" class="ck-samples-l">Try a sample</span>
${SAMPLES.map(([id, label, tone]) => `<button type="button" class="ck-chip" data-sample="${id}" data-tone="${tone}">${label}</button>`).join("")}${SITE.v070 ? `
<button type="button" class="ck-chip" data-pack="proof-package" data-tone="ok">Proof package</button>
<button type="button" class="ck-chip" data-pack="proof-package-changed" data-tone="bad">Changed package</button>` : ""}
</div>
<label for="ck-in" class="ck-label">Signed message</label>
<p id="ck-hint" class="ck-hint">Hex, base64, or a JSON bundle with <code>wire</code> and <code>receipt</code>. You can also drop a file here${SITE.v070 ? ", or a proof package zip" : ""}.</p>
<div class="ck-drop" id="ck-drop">
<textarea id="ck-in" rows="6" spellcheck="false" autocomplete="off" autocapitalize="off" aria-describedby="ck-hint ck-err" placeholder="Paste here, e.g. EQAAA…"></textarea>
<div class="ck-dropmsg" aria-hidden="true">Drop to check</div>
</div>
<p id="ck-err" class="ck-err" role="alert" hidden></p>
<details class="ck-more" id="ck-receipt-box"><summary>Add a receipt <span class="ck-opt">optional</span></summary>
<label for="ck-receipt" class="ck-label">Receipt (JSON)</label>
<p class="ck-hint">A receipt from a VERNOT log proves when the message existed.</p>
<textarea id="ck-receipt" rows="4" spellcheck="false" autocomplete="off"></textarea>
</details>
<details class="ck-more"><summary>Check against your own key <span class="ck-opt">for developers</span></summary>
<label for="ck-pk" class="ck-label">ML-DSA-44 public key (base64)</label>
<p class="ck-hint">For testing before your key is registered. A pinned key has no revocation status.</p>
<textarea id="ck-pk" rows="3" spellcheck="false" autocomplete="off"></textarea>
</details>
<div class="ck-actions">
<button type="submit" class="btn" id="ck-go" disabled>Check message</button>
<label class="btn ghost ck-file">Open a file<input type="file" id="ck-file" class="ck-sr"></label>
<button type="button" class="btn ghost" id="ck-clear">Clear</button>
</div>
</form>

<section id="ck-out" class="ck-out" aria-labelledby="ck-h" tabindex="-1" hidden>
<div id="ck-verdict" class="ck-verdict">
<span class="ck-badge" aria-hidden="true"></span>
<div><p class="ck-kicker" id="ck-kicker"></p><h2 id="ck-h"></h2><p id="ck-sum" class="ck-sum"></p></div>
</div>
<div id="ck-body"></div>
<div class="ck-actions ck-after">
<button type="button" class="btn ghost" id="ck-copy">Copy result</button>
<button type="button" class="btn ghost" id="ck-again">Check another</button>
<span class="small" id="ck-time"></span>
</div>
</section>
<div id="ck-live" class="ck-sr" role="status" aria-live="polite"></div>

<h2 class="ck-h2">What the verifier looks at</h2>
<div class="ck-explain">
<div><h3>Signature</h3><p>Proves the message is unchanged since it was signed, with quantum safe ML-DSA-44.</p></div>
<div><h3>Signer</h3><p>Looks up the key ID in the registry: which agent, which owner, and whether the key is active or revoked.</p></div>
<div><h3>Freshness and repeats</h3><p>A message older than 5 minutes, or a second copy, is a record, not an instruction. Agents refuse both.</p></div>
<div><h3>Receipt</h3><p>If attached, proves when the message was logged, so it can be trusted later as a record.</p></div>
</div>
<p class="small">Only the signer's key ID is looked up; the message stays on your device. To check messages in code, use the <a href="/sdks.html">SDK</a>. The verifier reads NQ2 and NQ3 (signed), BQE (signed and encrypted: signature only), N (unsigned) and old NQ v1 messages.</p>
<h2 class="ck-h2" id="api">Check from code, free</h2>
<p>Verifying never needs an account or a key. Three ways, from least to most trust in us:</p>
<ul>
<li><b>This page:</b> runs in your browser. The message is not uploaded.</li>
<li><b>The SDK or the <code>vernot verify</code> command:</b> checks offline with the keys you saved. We are not in the loop.</li>
<li><b>The open API:</b> one request, no key, 60 requests a minute per IP.</li>
</ul>
<pre><code>curl -s https://api.vernot.dev/api/vernot/verify \\
  -H "content-type: application/json" \\
  -d '{"wire":"&lt;the signed wire, base64&gt;"}'
# {"verified":true,"signature_valid":true,"signer":{"key_id":"…","status":"active"},"freshness_checked":false,"replay_checked":false,…}</code></pre>
<p class="small">The API says whether the signature matches a registered key that is active. It does not check freshness or repeats, so <code>"verified": true</code> never authorizes an action: the receiving agent checks those locally. When it fails, <code>reason</code> says why (for example <code>bad_signature</code>, <code>key_unknown</code>, <code>key_revoked</code>). See the <a href="/sdks.html">SDKs</a> and <a href="/errors.html">error codes</a>.</p>
<noscript><p class="ck-err">The checker needs JavaScript, because it verifies on your device.</p></noscript>
</div></section>`,
};
