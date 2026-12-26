// The receipt link page (/r/): opens a link a sender made with createReceiptLink, checks their signed
// record and the reader's own copy in the browser, and records an acknowledgement.
// On by default since Jack's OK (17 Dec 2026). RECEIPT_LINKS=0 builds the site without it.
// assets/receipt-link.js is built by checker/build.mjs; assets/link-ui.js drives the page.

import { SITE } from "./site.mjs";

const on = process.env.RECEIPT_LINKS !== "0";

export const receiptLinkPage = on ? {
  path: "r/index.html",
  title: "VERNOT receipt link: check a signed record",
  seoTitle: "VERNOT receipt link",
  description: "Check a record someone signed with VERNOT, compare it with your own copy, and acknowledge it. Checked in your browser.",
  schema: ["org", "webpage"],
  crumbs: [["Receipt link"]],
  noindex: true,
  // Someone checking a file is not shopping, so the page ends without the sign up band.
  quietEnd: true,
  styles: ["/assets/checker.css", "/assets/viewer.css"],
  scripts: ["/assets/receipt-link.js", "/assets/link-ui.js"],
  body: `<section class="band ck vw rl"><div class="wrap ck-wrap">
__CRUMBS__
<h1 id="rl-title">Check a signed record</h1>
<p class="lede">Someone sent you this link to show what they sent and when. Check it against your own copy, then tell them you got it.</p>
<p class="rl-who">VERNOT is a separate service that dates signed files, so both sides can check them.</p>
<p class="rl-safe" role="note"><svg class="ck-i" aria-hidden="true" viewBox="0 0 24 24"><path d="M6 10V8a6 6 0 1 1 12 0v2h1v11H5V10zm2 0h8V8a4 4 0 1 0-8 0z" fill="currentColor"/></svg><span><strong>This page never asks you to sign in, pay, or download anything.</strong> If a page that looks like this asks, close it. Real receipt links always start with <code>https://vernot.dev/r/</code>. <span class="rl-priv">Your files are checked on this device and never uploaded.</span></span></p>

<p id="rl-status" class="ck-hint" role="status" aria-live="polite">Opening the link…</p>
<p id="rl-err" class="ck-err" role="alert" hidden></p>

<section id="rl-out" class="ck-out" aria-labelledby="rl-h" tabindex="-1" hidden>
<div id="rl-verdict" class="ck-verdict">
<span class="ck-badge" aria-hidden="true"></span>
<div><p class="ck-kicker" id="rl-kicker"></p><h2 id="rl-h"></h2><p id="rl-sum" class="ck-sum"></p></div>
</div>
<p id="rl-ask" class="rl-ask" hidden>Not sure who sent this? Ask them using a number or address you already had.</p>
<div id="rl-note" class="rl-note" hidden><h3>Message from the sender</h3><p id="rl-note-text"></p></div>

<h3>Files in this record</h3>
<p class="ck-hint">Names, sizes and fingerprints only. The files themselves are not in the link.</p>
<ul id="rl-files" class="rl-files"></ul>

<form id="rl-copy" class="ck-card" novalidate>
<label class="ck-label" for="rl-file">Now check your own copy</label>
<p class="ck-hint" id="rl-file-hint">Choose or drop the file you received. It is fingerprinted on this device and compared with the record. Nothing is uploaded.</p>
<div class="ck-drop" id="rl-drop">
<label class="btn ghost ck-file">Choose files<input type="file" id="rl-file" class="ck-sr" multiple aria-describedby="rl-file-hint"></label>
<div class="ck-dropmsg" aria-hidden="true">Drop to check</div>
</div>
<ul id="rl-copies" class="rl-files" aria-live="polite"></ul>
</form>

<dl id="rl-facts" class="rl-facts"></dl>
<details id="rl-more" class="rl-more" hidden><summary>Details</summary><dl id="rl-more-facts" class="rl-facts"></dl></details>

<form id="rl-ack" class="ck-card" novalidate>
<h3>Acknowledge receipt</h3>
<p class="ck-hint" id="rl-ack-hint">Tells the sender that someone with this link got it, and when. It does not mean you agree to what it says. Your name is optional. Anyone with this link can see it, and this page does not check who you are.</p>
<label class="ck-label" for="rl-name">Your name <span class="ck-opt">optional</span></label>
<input id="rl-name" name="name" type="text" maxlength="100" autocomplete="name" aria-describedby="rl-ack-hint">
<div class="ck-actions"><button type="submit" class="btn" id="rl-ack-go">Acknowledge receipt</button></div>
<p id="rl-ack-done" class="ck-sum" role="status" aria-live="polite" hidden></p>
<div id="rl-acks-wrap" class="rl-acks"><p class="ck-label" id="rl-acks-h">Acknowledged so far</p>
<ul id="rl-acks" class="rl-files" aria-labelledby="rl-acks-h"><li class="ck-hint">Nobody yet.</li></ul></div>
</form>

<section id="rl-own" class="ck-start" aria-labelledby="rl-own-h">
<h3 id="rl-own-h">Send files people can check</h3>
<p>Give your customers a link like this one with what you send. Setting it up takes a developer.</p>
<p class="ck-start-links"><a class="btn ghost" href="${SITE.cloud}/">See how it works</a> <a class="rl-start" href="${SITE.portal}/#from=receipt">Start free</a></p>
<p class="small">You never need an account to check a record here.</p>
</section>
</section>

<h2 class="ck-h2">What this proves, and what it doesn't</h2>
<div class="ck-explain">
<div><h3>The record</h3><p>The listed files were signed by the sender's key and are unchanged. A stamp adds when VERNOT Cloud first saw them.</p></div>
<div><h3>The sender</h3><p>A company name shows only when that company's website lists the signing key. Otherwise you see a key, not a name.</p></div>
<div><h3>Your copy</h3><p>A match means your file is byte for byte the one they signed.</p></div>
<div><h3>Your acknowledgement</h3><p>VERNOT Cloud records the time. It is not a signature and does not prove who clicked.</p></div>
</div>
<div id="rl-t" hidden>
<span data-k="opening">Opening the link…</span>
<span data-k="slow">Still opening. A new link can take up to a minute to arrive.</span>
<span data-k="incomplete">This link is incomplete. A receipt link ends with # and a long code. Ask the sender to send it again, and copy all of it.</span>
<span data-k="noApi">This page is not connected to VERNOT Cloud, so it cannot open links.</span>
<span data-k="gone">This link has expired, was deleted by the sender, or never existed.</span>
<span data-k="damaged">This link is damaged: the code after # does not open it. Ask the sender to send it again.</span>
<span data-k="busy">Too many requests from your network. Wait a minute and reload.</span>
<span data-k="netErr">Could not open the link ({code}). Check your connection and reload.</span>
<span data-k="kOk">Signature valid</span>
<span data-k="kReview">Check the sender</span>
<span data-k="kBad">Does not hold</span>
<span data-k="hBad">This record does not check out</span>
<span data-k="sBad">Do not rely on it. The signature or the record does not hold ({problems}).</span>
<span data-k="hTheft">Key reported stolen after this was stamped</span>
<span data-k="sTheft">Stamped on {stamped}. The signing key was revoked later, on {reported}, and the sender says it was stolen since {since}. This page can't tell who used the key, so settle it with the sender.</span>
<span data-k="clockSlow">This device's clock seems to be slow, so the page can't check the record. Set the clock and reload. The record is neither confirmed nor refused.</span>
<span data-k="clockFast">This device's clock seems to be fast, so the page can't check the record. Set the clock and reload. The record is neither confirmed nor refused.</span>
<span data-k="hNoKeys">The signature could not be checked</span>
<span data-k="sNoKeys">This page could not reach the key registry, so it cannot tell who signed this record.</span>
<span data-k="hSent">Sent by {domain}</span>
<span data-k="sSent">{domain} lists the key that signed this record on its own website.</span>
<span data-k="hUnverified">Sender not verified</span>
<span data-k="sUnverified">The link names {domain}, but {domain} does not list the key that signed it. Treat it as coming from an unknown sender.</span>
<span data-k="hSigned">Signed record</span>
<span data-k="sSigned">The sender did not name a company. You see the signing key, not who owns it.</span>
<span data-k="sStamped">Stamped by VERNOT Cloud on {time}.</span>
<span data-k="sStampUnchecked">It carries a stamp this page cannot check yet.</span>
<span data-k="sNoStamp">It is signed but not stamped, so its time is the sender's own clock.</span>
<span data-k="fSubject">Subject</span>
<span data-k="fSigned">Signed</span>
<span data-k="fStamped">Stamped</span>
<span data-k="fKey">Signing key</span>
<span data-k="fAgent">Name the signer chose</span>
<span data-k="fExpires">Link expires</span>
<span data-k="fileLine">{kind}, {size}, fingerprint {hash}</span>
<span data-k="hashing">Fingerprinting on this device…</span>
<span data-k="match">{file} matches “{name}” in the record, byte for byte.</span>
<span data-k="matchBad">{file} matches “{name}”, but the record itself does not check out, so the match proves nothing.</span>
<span data-k="noMatch">{file} does not match any file in this record. It is a different file, or it was changed.</span>
<span data-k="noMatchDo">Don't rely on this file. Ask the sender which one is right.</span>
<span data-k="ackDone">Acknowledged on {time}. The sender can see this.</span>
<span data-k="ackFull">This link has all the acknowledgements it can hold.</span>
<span data-k="ackBusy">Too many tries. Wait a minute and try again.</span>
<span data-k="ackErr">Could not send. Check your connection and try again.</span>
<span data-k="h1Stamped">Check a stamped record</span>
<span data-k="ackBtnDone">Acknowledged</span>
<span data-k="nobody">Nobody yet.</span>
<span data-k="anon">Someone (no name given)</span>
<span data-k="ackLine">{name}, {time}</span>
</div>
<noscript><p class="ck-err">This page needs JavaScript, because it checks on your device.</p></noscript>
</div></section>`,
} : null;

export const RECEIPT_LINKS_ON = on;
