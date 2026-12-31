// "Sign what your email agent drafts and sends": kit/vernot-email 0.1.0. Left out with EMAIL_PAGE=0,
// like the Twilio page. Code mirrors kit/vernot-email/src and its tests.
// Not run against a live Gmail account or SMTP server: say only what the code and tests do.
// Wording: "tamper-evident record of what was drafted, approved and sent". Never proof of delivery or of truth,
// never certified, notarized or independent.
import { SITE } from "./site.mjs";

export const EMAIL_ON = process.env.EMAIL_PAGE !== "0";
const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

const CODE = `import { createIdentity } from "@vernotprotocol/sdk";
import { EmailTrail, composeMessage, gmailSender, verifyEmail } from "@vernotprotocol/email";

const t = EmailTrail.start({ agent, stamper, threadId: "case-7" });   // stamper: optional, VERNOT Cloud

// 1. The AI drafts. Only hashes of the draft, the prompt and the recipients are signed.
await t.drafted(draft, { model: "claude-sonnet-5-5", prompt, to });

// 2. A person approves it as it is, or edits it first. Their own key signs; the record holds the diff hash.
await t.reviewed({ approver: janesKey, decision: "approved", draft, final, principal: "mailto:jane@acme.com" });

// 3. Send the approved final. The record is signed before the send and again with the provider's answer.
const { raw } = composeMessage(final, { from: "Acme <help@acme.com>", to });
await t.send(raw, gmailSender(gmail, raw), { to });                    // or smtpSender(transport, raw, envelope)

const record = await t.close();            // sealed and checked; keep record.records, share record.shareable`;

const CHECK = `const v = await verifyEmail(record.records, [agentKey, janesKey], {
  approvers: [janesKey.key_id],
  draft, final, sent: raw,       // whatever you hold; each one given is re-hashed and compared
});
// v.ok, v.problems, v.findings: { drafted, approved, edited, sent, sendAnswered, messageId, approver }`;

export const emailGuide = {
  path: "email.html", side: true,
  title: "Sign what your email agent drafts, approves and sends",
  seoTitle: "Signed record for AI email agents: draft, approval, send | VERNOT",
  description: "A tamper-evident record of what an AI drafted, who approved or edited it, and the exact message that was sent. Gmail API and SMTP adapters, hashes only, stamped by VERNOT Cloud.",
  schema: ["org", "techarticle", "faq"], crumbs: [["Email agents"]],
  faq: [
    { id: "delivered", q: "Does it prove the email was delivered or read?", a: "<p>No. It records the bytes your code handed to Gmail or the SMTP server and what that service answered. An SMTP \"accepted\" means the server took the message for delivery, not that it arrived. Delivery and reading are outside what a signed record can show.</p>" },
    { id: "true", q: "Does it prove what the email says is true?", a: "<p>No. It shows what was drafted, who approved it and what was sent. Whether the content is accurate is a different question.</p>" },
    { id: "bodies", q: "Are email bodies or addresses sent to VERNOT Cloud?", a: "<p>No. The trail holds SHA-256 hashes and salted digests. Stamps are blind: Cloud receives a key id, a digest and a signature, never the email or the recipients.</p>" },
    { id: "gmail-rewrite", q: "Gmail changes headers when it sends. Does the hash still hold?", a: "<p>The hash covers the bytes you handed to Gmail. Gmail may add or rewrite headers on its side, so the copy a recipient holds can differ. The record keeps your bytes' hash and the id Gmail returned, not the delivered copy.</p>" },
  ],
  body: `
<h1>Sign what your email agent drafts, approves and sends</h1>
<p class="lede">An AI wrote the email, someone changed a line, and it went out. Later a customer, a regulator or your own team asks who wrote what. Your inbox has the sent message and nothing that ties it to the draft or the person who approved it.</p>
<p class="small"><code>npm install @vernotprotocol/email @vernotprotocol/sdk</code>. Version 0.1.0, not run against a live Gmail account or SMTP server: it is tested against stand-ins shaped like each client. The Python SDK has no email kit yet.</p>
<h2 id="how">Three signed steps, one chain</h2>
<ol>
<li><b>Draft.</b> The agent signs a hash of the draft, a hash of its prompt, the model name, and a hash of the recipient list.</li>
<li><b>Review.</b> A person approves the draft as it is, edits it, or denies it. Their own key signs the approval. The review record holds the hash of the AI's draft, the hash of the final, and the hash of the line diff between them. A denied review leaves the review unanswered.</li>
<li><b>Send.</b> The agent signs the SHA-256 of the exact RFC 5322 bytes and the Message-ID before sending, and the provider's answer after.</li>
</ol>
<p>Each record is signed and chained to the one before it, and the trail ends with a signed closing record, so a record cut from the end shows. With a stamper, every record is also logged blind by VERNOT Cloud, so the times come from someone other than you.</p>
<h2 id="code">TypeScript</h2>
${pre(CODE)}
<h2 id="adapters">Gmail API and SMTP</h2>
<p><code>gmailSender</code> calls <code>users.messages.send</code> with the raw bytes (base64url) and keeps the message and thread id Gmail returns. <code>smtpSender</code> works with nodemailer or anything with the same <code>sendMail</code>, and keeps the server's reply line and the accepted and rejected counts. If the send throws, the error is signed as the result and rethrown, so your own error handling still runs. If the process dies mid-send, the trail shows a send call with no result.</p>
<h2 id="check">Check it later</h2>
${pre(CHECK)}
<p>The check runs offline, with no account. Beyond the chain, signatures, stamps and the person's approval, it reports these as problems: a send with no approved review before it; a send whose content is not the approved final; the agent approving its own email; the hashes of the draft, final, diff, recipients or sent bytes you hold not matching what was signed; and a Message-ID that differs. A single-part UTF-8 text message also has its body compared with the approved final. Other message shapes (multipart, HTML-only, quoted-printable) are reported as not checked, never as a match.</p>
<p>A copy shared without values still verifies the chain, signatures, stamps and approval, and says it could not compare the links between steps.</p>
<h2 id="chat">Slack and Teams</h2>
<p>The same three steps work for chat. <code>chatTrail("slack", ...)</code> or <code>chatTrail("teams", ...)</code> starts the chain; the signed "sent" bytes are the exact JSON payload (<code>chatPayload</code>), posted with <code>slackSender</code> (<code>chat.postMessage</code>) or <code>teamsSender</code> (Microsoft Graph). Slack's <code>ts</code> or the Graph message id is signed as the provider's answer, and an <code>ok: false</code> reply is signed as a failure. Not run against a live workspace or tenant.</p>
<h2 id="passkey">Approving with a passkey</h2>
<p>By default the approver signs with their own key. <code>reviewed({ sign })</code> lets you make the approval some other way, for example after a WebAuthn passkey check, and the trail refuses an approval that does not name this review record.</p>
<h2 id="limits">What it proves, and what it does not</h2>
<ul>
<li>It is a tamper-evident record of what was drafted, approved and sent: these hashes, in this order, signed by these keys, with the approval signed by the person's key.</li>
<li>It does not prove delivery, that the recipient read it, or that anything in it is true.</li>
<li>It does not stop an email from being sent. It records what happened and shows when a send had no approval. Holds and blocks are a different feature.</li>
<li>An approval is only as strong as the way you protect the approver's key and check who is signing in. A click that signs with a shared key proves less than a passkey.</li>
<li>Keep the draft, the final and the sent message. The trail holds hashes, so a check needs the same bytes back.</li>
<li>The agent's key can sign a false trail. The stamp shows when a record existed, not that the agent was honest.</li>
</ul>
<h2 id="cost">What it costs</h2>
<p>With a stamper, one receipt per record: three steps plus the result of each and the closing record, so about seven receipts per email. Use stamp mode <code>ends</code> to stamp only the first and the closing record. Signing and checking with no stamper is free and needs no account.</p>
__FAQ__
<p class="next"><a href="/handoff-chains.html">Next: signed handoff chains →</a></p>`,
};

export const EMAIL_POSTS = EMAIL_ON ? [
{
  slug: "sign-what-your-email-agent-drafts-and-sends",
  title: "Sign what your email agent drafts, approves and sends",
  seoTitle: "Signed record of AI-drafted email: draft, approval, send",
  description: "When an AI drafts an email and a person edits and approves it, the sent message shows none of that. Sign the draft, the approval with its diff hash, and the exact bytes sent.",
  summary: "Three signed records in one chain: the AI draft, the person's approval or edit, and the sent RFC 5322 message. Gmail API and SMTP adapters.",
  date: SITE.postDate,
  tldr: `<p>An email kit signs three steps in one hash-chained trail: the AI's draft, a person's approval or edit (their own key, with a hash of the diff), and the SHA-256 of the sent RFC 5322 bytes with the Message-ID. VERNOT Cloud can stamp each record blind. It is a tamper-evident record of what was drafted, approved and sent. It does not prove delivery or that the content is true.</p>`,
  faq: [
    ["Which mail systems work?", "The Gmail API and any SMTP server, through two small adapters. Anything else works by handing the kit the raw message bytes you send."],
    ["Do email bodies leave my server?", "No. The records hold hashes. Stamps are blind: VERNOT Cloud gets a key id, a digest and a signature."],
  ],
  body: `
<h2>What is missing from a sent email?</h2>
<p>The message in the Sent folder shows what went out. It does not show the draft the AI wrote, what the person changed, or who said yes. When an email is disputed, the draft lives in a tool's database and the approval is a click nobody signed.</p>

<h2>What gets signed?</h2>
<p>First the AI's draft, as a hash with the model name and a hash of the prompt. Then the review: a person's own key signs an approval that names that exact review record, which holds the hash of the AI's draft, the hash of the final, and the hash of the line diff between them. Last the send: the SHA-256 of the RFC 5322 bytes and the Message-ID, signed before the send, and the provider's answer signed after.</p>

<h2>What can a checker tell?</h2>
<p>With the draft, final and sent message in hand, it re-hashes each one and compares. It reports a send with no prior approval, a sent message that is not the approved final, an agent that approved its own email, and a trail cut short. It reads a plain UTF-8 message body and compares it with the approved final; for other message shapes it says it did not check.</p>

<h2>What does it not prove?</h2>
<p>Delivery, that anyone read the email, or that it is true. It does not block a send either: it records what happened and shows when there was no approval. To hold a send until a person says yes, route it through your gateway with VERNOT Cloud agent controls. Gmail may rewrite headers, so the delivered copy can differ from the bytes you handed over; the record holds those bytes' hash and the id Gmail returned.</p>
<p class="next"><a href="/email.html">Next: the guide →</a></p>`,
},
] : [];
