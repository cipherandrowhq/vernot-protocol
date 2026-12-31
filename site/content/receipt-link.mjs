// The receipt link page (/r/): opens a link a sender made with createReceiptLink and checks it in the browser.
// One answer and one main button (download); the rest is folded.
// On by default since Jack's OK (17 Dec 2026). RECEIPT_LINKS=0 builds the site without it.
// assets/receipt-link.js is built by checker/build.mjs; assets/link-ui.js drives the page.

import { SITE } from "./site.mjs";

const on = process.env.RECEIPT_LINKS !== "0";

export const receiptLinkPage = on ? {
  path: "r/index.html",
  title: "You've been sent a signed receipt",
  seoTitle: "VERNOT receipt",
  description: "See what was signed and when, and check that nothing changed. Free, no account.",
  schema: ["org", "webpage"],
  crumbs: [["Receipt"]],
  noindex: true,
  // What Slack, email and iMessage show under a pasted link. No tick: the preview can't know if the receipt holds.
  og: { image: "/assets/og-receipt.png", alt: "VERNOT receipt" },
  // Someone checking a file is not shopping, so the page ends without the sign up band.
  quietEnd: true,
  styles: ["/assets/checker.css", "/assets/viewer.css", "/assets/receipt.css"],
  scripts: ["/assets/receipt-link.js", "/assets/link-ui.js"],
  body: `<section class="band ck vw rl"><div class="wrap rc-wrap">
<h1 id="rl-title" class="rc-no">Receipt</h1>

<p id="rl-status" class="ck-hint" role="status" aria-live="polite">Opening the link…</p>
<div id="rl-err" class="rc-card" role="alert" hidden><div class="rc-top rc-check"><span class="rc-seal" aria-hidden="true"></span><div><h2>This link did not open</h2><p id="rl-err-text"></p></div></div></div>

<section id="rl-out" class="rc-card" aria-labelledby="rl-h" tabindex="-1" hidden>
<div id="rl-verdict" class="rc-top"><span class="rc-seal" aria-hidden="true"></span><div><h2 id="rl-h"></h2><p id="rl-sum"></p></div></div>
<dl id="rl-facts" class="rc-facts"></dl>
<p id="rl-ask" hidden>Not sure who sent this? Ask them using a number or address you already had.</p>
<div id="rl-note" class="rc-note" hidden><h3>Message from the sender</h3><p id="rl-note-text"></p></div>
<div id="rl-acts" class="rc-acts"><button type="button" class="btn" id="rl-pdf">Download PDF</button><button type="button" class="rc-quiet" id="rl-json">Download signed file (JSON)</button><p id="rl-said" role="status"></p></div>

<details class="rc-fold" id="rl-copy-fold"><summary>Check the file you received</summary>
<form id="rl-copy" novalidate>
<p class="ck-hint" id="rl-file-hint">Choose or drop the file you received. It is fingerprinted on this device and compared with the record. Nothing is uploaded.</p>
<div class="ck-drop" id="rl-drop">
<label class="btn ghost ck-file">Choose files<input type="file" id="rl-file" class="ck-sr" multiple aria-describedby="rl-file-hint"></label>
<div class="ck-dropmsg" aria-hidden="true">Drop to check</div>
</div>
<ul id="rl-copies" class="rl-files" aria-live="polite"></ul>
</form></details>

<details class="rc-fold" id="rl-ack-fold"><summary>Tell the sender you got it</summary>
<form id="rl-ack" novalidate>
<p class="ck-hint" id="rl-ack-hint">Tells the sender that someone with this link got it, and when. It does not mean you agree to what it says. Your name is optional. Anyone with this link can see it, and this page does not check who you are.</p>
<label class="ck-label" for="rl-name">Your name <span class="ck-opt">optional</span></label>
<input id="rl-name" name="name" type="text" maxlength="100" autocomplete="name" aria-describedby="rl-ack-hint">
<div class="ck-actions"><button type="submit" class="btn ghost" id="rl-ack-go">Acknowledge receipt</button></div>
<p id="rl-ack-done" class="ck-sum" role="status" aria-live="polite" hidden></p>
<div id="rl-acks-wrap" class="rl-acks"><p class="ck-label" id="rl-acks-h">Acknowledged so far</p>
<ul id="rl-acks" class="rl-files" aria-labelledby="rl-acks-h"><li class="ck-hint">Nobody yet.</li></ul></div>
</form></details>

<details class="rc-fold" id="rl-more"><summary>Details</summary>
<div class="rc-explain" id="rl-explain">
<div><h3>The record</h3><p>The listed files were signed by the sender's key and are unchanged. A stamp adds when VERNOT Cloud first saw them.</p></div>
<div><h3>The sender</h3><p>A company name shows only when that company's website lists the signing key. Otherwise you see a key, not a name.</p></div>
<div><h3>Your copy</h3><p>A match means your file is byte for byte the one they signed.</p></div>
<div><h3>Your acknowledgement</h3><p>VERNOT Cloud records the time. It is not a signature and does not prove who clicked.</p></div>
</div>
<dl id="rl-more-facts" class="rc-facts rc-tech"></dl>
<div id="rl-self"><h3>Signed file</h3><p>A developer can check it without this site:</p>
<pre id="rl-cmd"><code>npx -p @vernotprotocol/sdk vernot verify record receipt.json --trust receipt.json --files . --allow-missing</code></pre></div>
</details>
<p class="rc-print" id="rl-print"></p>
</section>

<p class="rc-safe">VERNOT is run by Cipher &amp; Row. It never asks you to sign in or pay to check a receipt. Real links start with <code>https://vernot.dev/r/</code>.</p>
<p class="rc-own" id="rl-own"><a href="${SITE.portal}/#from=receipt">Send files people can check</a></p>
<div id="rl-t" hidden>
<span data-k="opening">Opening the link…</span>
<span data-k="slow">Still opening. A new link can take up to a minute to arrive.</span>
<span data-k="incomplete">This link is incomplete. A receipt link ends with # and a long code. Ask the sender to send it again, and copy all of it.</span>
<span data-k="noApi">This page is not connected to VERNOT Cloud, so it cannot open links.</span>
<span data-k="gone">This link has expired, was deleted by the sender, or never existed.</span>
<span data-k="damaged">Part of this link is missing or wrong. Ask the sender to send it again.</span>
<span data-k="busy">Too many requests from your network. Wait a minute and reload.</span>
<span data-k="netErr">Could not open the link ({code}). Check your connection and reload.</span>
<span data-k="hBad">This record does not check out</span>
<span data-k="sBad">It was changed, or the signature does not hold. Do not rely on it. Ask the sender for a new link.</span>
<span data-k="hTheft">Key reported stolen after this was stamped</span>
<span data-k="sTheft">Stamped on {stamped}. The signing key was revoked later, on {reported}, and the sender says it was stolen since {since}. This page can't tell who used the key, so settle it with the sender.</span>
<span data-k="clockSlow">This device's clock seems to be slow, so the page can't check the record. Set the clock and reload. The record is neither confirmed nor refused.</span>
<span data-k="clockFast">This device's clock seems to be fast, so the page can't check the record. Set the clock and reload. The record is neither confirmed nor refused.</span>
<span data-k="hNoKeys">The signature could not be checked</span>
<span data-k="sNoKeys">This page could not reach the key registry, so it cannot tell who signed this record.</span>
<span data-k="sSent">{domain} lists the key that signed this record on its own website.</span>
<span data-k="hUnverified">Sender not confirmed</span>
<span data-k="sUnverified">The link names {domain}, but {domain} does not list the key that signed it. Treat it as coming from an unknown sender.</span>
<span data-k="sStamped">Stamped by VERNOT Cloud on {time}.</span>
<span data-k="sStampUnchecked">It carries a stamp this page cannot check yet.</span>
<span data-k="sNoStamp">It is signed but not stamped, so its time is the sender's own clock.</span>
<span data-k="hOk">Signed and unchanged</span>
<span data-k="sKeyEnded">Its signing key has expired or been revoked, so we cannot confirm it. Do not rely on it. Ask the sender to sign it again.</span>
<span data-k="hNoStamp">Signed, time not confirmed</span>
<span data-k="sWho">We have not confirmed who sent it.</span>
<span data-k="filesNote">The files themselves are not in the link.</span>
<span data-k="receiptNo">Receipt #{n}</span>
<span data-k="fSender">Sender</span>
<span data-k="senderNo">Not confirmed</span>
<span data-k="fFiles">Files</span>
<span data-k="saved">Saved.</span>
<span data-k="saveErr">Could not save the file. Check your connection and try again.</span>
<span data-k="printHint">Choose Save as PDF in the print window.</span>
<span data-k="pdfNote">Anyone can edit a PDF. To be sure, open the link:</span>
<span data-k="fSubject">Subject</span>
<span data-k="fSigned">Signed</span>
<span data-k="fStamped">Stamped</span>
<span data-k="fKey">Signing key</span>
<span data-k="fAgent">Name the signer chose</span>
<span data-k="fExpires">Link expires</span>
<span data-k="hashing">Fingerprinting on this device…</span>
<span data-k="match">{file} matches “{name}” in the record, byte for byte.</span>
<span data-k="matchBad">{file} matches “{name}”, but the record itself does not check out, so the match proves nothing.</span>
<span data-k="noMatch">{file} does not match any file in this record. It is a different file, or it was changed.</span>
<span data-k="noMatchDo">Don't rely on this file. Ask the sender which one is right.</span>
<span data-k="ackDone">Acknowledged on {time}. The sender can see this.</span>
<span data-k="ackFull">This link has all the acknowledgements it can hold.</span>
<span data-k="ackBusy">Too many tries. Wait a minute and try again.</span>
<span data-k="ackErr">Could not send. Check your connection and try again.</span>
<span data-k="ackBtnDone">Acknowledged</span>
<span data-k="nobody">Nobody yet.</span>
<span data-k="anon">Someone (no name given)</span>
<span data-k="ackLine">{name}, {time}</span>
</div>
<noscript><p class="ck-err">This page needs JavaScript, because it checks on your device.</p></noscript>
</div></section>`,
} : null;

export const RECEIPT_LINKS_ON = on;
