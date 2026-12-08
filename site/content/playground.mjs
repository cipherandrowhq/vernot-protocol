// Playground: write your own agent message, sign it, verify it, tamper with it, and see its size as
// J, N and signed. All crypto runs in the browser through assets/checker.js (the real VERNOT library).
import { SITE } from "./site.mjs";

const SAMPLE = {
  type: "task_request",
  content: "Move pallet 1042 from dock 3 to cold store B before 16:00.",
  confidence: 0.97,
  metadata: { pallet: "1042", from: "dock-3", to: "cold-store-b" },
};

export const playground = {
  path: "playground.html",
  title: "VERNOT playground: sign, verify and tamper with your own message",
  seoTitle: "VERNOT playground: sign and verify an AI agent message in your browser",
  description: "Write an agent message as JSON, sign it with ML-DSA-44, verify it, tamper with it and see its size as VERNOT-J, VERNOT-N and signed. Runs in your browser with sample keys.",
  schema: ["org", "webpage"],
  crumbs: [["Playground"]],
  styles: ["/assets/checker.css"],
  scripts: ["/assets/checker.js", "/assets/playground.js"],
  body: `<section class="band pg"><div class="wrap">
__CRUMBS__
<h1>Playground</h1>
<p class="lede">Write a message, sign it, then try to break it. Everything runs in your browser with the real VERNOT library and sample keys.</p>
<p class="small">The sender is <code>dispatch-agent</code> and the receiver is <code>dock-agent</code>, both from a sample registry built into this page. Nothing is uploaded. ${SITE.launch ? "" : "Preview: the keys are samples, never use them for real messages."}</p>

<div class="pg-grid">
<div class="pg-in">
<label for="pg-msg"><b>1. Your message (VERNOT-J)</b> <span class="small">type, content, confidence, metadata. The id and time are filled in when you sign.</span></label>
<textarea id="pg-msg" spellcheck="false" rows="12">${JSON.stringify(SAMPLE, null, 2)}</textarea>
<div class="pg-acts"><button type="button" class="btn" id="pg-sign">Sign it</button><button type="button" class="btn ghost" id="pg-reset">Reset</button></div>
<p class="pg-err" id="pg-err" role="alert" hidden></p>
<p class="small">Types: <span id="pg-types"></span>. Metadata is an object of strings, numbers or booleans.</p>
</div>

<div class="pg-out" id="pg-out" hidden>
<p><b>2. Sizes</b></p>
<div class="pg-sizes" id="pg-sizes"></div>
<p><b>3. Try to break it</b> <span class="small">Each button changes the signed bytes in transit, then verifies again.</span></p>
<div class="pg-acts pg-tamper">
<button type="button" class="btn ghost" data-t="none">Verify as sent</button>
<button type="button" class="btn ghost" data-t="content">Change one letter of the content</button>
<button type="button" class="btn ghost" data-t="sig">Flip one bit of the signature</button>
<button type="button" class="btn ghost" data-t="replay">Send it again (replay)</button>
</div>
<div class="pg-verdict" id="pg-verdict" aria-live="polite"></div>
<details class="pg-wire"><summary>Signed wire (base64url, what travels in your JSON field)</summary><pre><code id="pg-wire"></code></pre></details>
<details class="pg-wire"><summary>VERNOT-N bytes (hex)</summary><pre><code id="pg-n"></code></pre></details>
</div>
</div>
<p class="small">Want to check a message from somewhere else? Use the <a href="/checker.html">checker</a>. Sizes for every format and at volume: <a href="/format-comparison.html">format comparison</a> and <a href="/index.html#optimized">optimized for volume</a>.</p>
</div></section>`,
};
