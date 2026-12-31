// Post for account recovery. Facts follow account-recovery.mjs. Hidden with VERNOT_RECOVERY_PAGES=0 (SITE.recovery).
import { SITE } from "./site.mjs";

export const RECOVERY_POSTS = SITE.recovery ? [
{
  slug: "account-recovery-without-a-support-backdoor",
  title: "Account recovery without a support back door",
  seoTitle: "Account recovery without a support back door: backup email, waits and domain proof | VERNOT",
  description: "How VERNOT Cloud lets you back in after a lost email or authenticator: a backup email with a wait, another owner, or a DNS record. Support cannot skip it, and some accounts stay locked.",
  summary: "A backup email, a wait and a warning to every owner. No ID photos, no phone calls and no override button.",
  date: "2026-12-30",
  tldr: `<p>You can now add a backup email to your VERNOT Cloud account. If you lose your main email, a link to the backup starts a wait of 3 days, or 24 hours if you also enter an authenticator or recovery code. Every owner is told and can stop it. Exports, new keys and team changes then stay locked for 7 days, or 24 hours with that code. Company accounts can prove their domain with a DNS record instead. With none of these, the account stays locked for good.</p>`,
  faq: [
    ["What happens if I lose the email on my VERNOT Cloud account?", "Choose \"Can't get into your email?\" on the sign in page. If you added a backup email, we send a link there. The move finishes after 3 days, or 24 hours if you also enter an authenticator or recovery code."],
    ["What is locked after I get back in?", "Exports, new keys, new agents, team changes and settings: for 24 hours if you gave an authenticator or recovery code, and for 7 days if not. In those 7 days you cannot approve waiting calls either. Viewing, billing, revoking keys and stopping agents always work."],
    ["Can support let me in faster?", "No. There is no override. For a company domain, two people on our team must approve the proof, and a 7 day wait still follows."],
    ["Can I recover with a phone number or an ID photo?", "No. Phone numbers can be stolen with a SIM swap, and we cannot check an ID photo well enough to hand over signing records."],
    ["What if I used Gmail and never added a backup?", "If you have no other owner and no device that is still signed in, the account is locked for good. Add a backup email today; it takes about a minute."],
  ],
  body: `
<h2>The easy way in is the weak one</h2>
<p>An account can have strong sign in and still fall to one friendly support reply. Someone writes, sounds stressed, knows a few facts about the company and asks for the email to be changed. VERNOT Cloud accounts hold agent keys, receipts and activity records, so we took that choice away from support.</p>

<h2>Three ways back</h2>
<ul>
<li><b>A backup email.</b> A link to it starts a 3 day wait. If your account has an authenticator, the link alone is not enough: you also enter a code or a recovery code, and the wait is 24 hours.</li>
<li><b>Another owner.</b> They invite your new address. No wait.</li>
<li><b>Your company's domain.</b> You add a DNS record, two people on our team approve, and a 7 day wait starts. Shared services such as Gmail cannot use this.</li>
</ul>

<h2>Why the wait matters</h2>
<p>A wait gives the real owner time to notice. When a recovery starts we email the old address and every owner, and any of them can stop it. If one of those emails cannot be sent, the recovery does not start.</p>
<p>After you are back in, exports, new keys and team changes stay locked for 7 days. If you proved your authenticator or a recovery code, that is 24 hours, and you can approve what your agents are waiting for right away. You can revoke keys and stop agents from the first minute, and your existing API keys keep working.</p>

<h2>Sometimes the answer is no</h2>
<p>If you lose your email and have no backup email, no other owner and no company domain, we will not open the account, even if you pay for it. We say so when you sign up, because it is better to hear it then.</p>

<h2>Take a minute now</h2>
<p>Open <b>Security</b> in your <a href="https://dash.vernot.dev/account/">dashboard</a>, add a backup email on a different provider and save your recovery codes. The full rules are on <a href="/account-recovery.html">Get back into your account</a>.</p>`,
},
] : [];

export const RECOVERY_NEWS = RECOVERY_POSTS.length ? `<h2>VERNOT Cloud: account recovery (30 December 2026)</h2>
<p>Add a backup email under Security, and you can get back in if you lose your sign in email. There is a wait, every owner is told, and support cannot skip it. On every plan. <a href="/blog/${RECOVERY_POSTS[0].slug}.html">Read the post</a>, or <a href="/account-recovery.html">see how it works</a>.</p>
` : "";
