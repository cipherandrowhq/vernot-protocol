// Page: how someone gets back into a VERNOT Cloud account. Facts follow src/vernot/portal/recovery.ts and recoveryCase.ts.
// Hidden with VERNOT_RECOVERY_PAGES=0 (SITE.recovery).
import { SITE } from "./site.mjs";

const SUPPORT = "support@vernot.dev";

export const accountRecovery = {
  path: "account-recovery.html", side: true,
  title: "Get back into a VERNOT Cloud account",
  seoTitle: "VERNOT Cloud account recovery: lost email, lost authenticator, backup email | VERNOT",
  description: "How to get back into a VERNOT Cloud account after losing an email address or authenticator: backup email, another owner or proof of your company domain. Without one of those, the account stays locked.",
  schema: ["org", "webpage"], crumbs: [["Help center", "help.html"], ["Account recovery"]],
  body: `
<h1>Get back into your account</h1>
<p class="lede">VERNOT Cloud accounts hold keys, receipts and activity records. We would rather refuse a real owner than let a stranger in, so our support team cannot simply open an account.</p>

<h2>Set this up now</h2>
<p>Any one of these can save you later. Each takes about a minute in your <a href="https://dash.vernot.dev/account/">dashboard</a>.</p>
<ul>
<li><b>Add a backup email</b> under Security. Use an address on a different provider, without a VERNOT account of its own.</li>
<li><b>Save your recovery codes</b> if you use an authenticator app.</li>
<li><b>Add a second owner</b> to your team.</li>
</ul>

<h2>Ways back in</h2>
<div class="scroll"><table><thead><tr><th scope="col">What you lost</th><th scope="col">What you need</th><th scope="col">Wait</th></tr></thead><tbody>
<tr><td>Your email, and you have a backup email</td><td>The link we send to the backup email</td><td>3 days</td></tr>
<tr><td>Your email, with a backup email and an authenticator on</td><td>The same link, plus an authenticator code or a recovery code</td><td>24 hours</td></tr>
<tr><td>Your email, and your team has another owner</td><td>The other owner invites your new address</td><td>None</td></tr>
<tr><td>Your company email, with no backup</td><td>A DNS record on your company's domain</td><td>7 days after we approve</td></tr>
<tr><td>Your authenticator and every recovery code</td><td>A DNS record on your company's domain. A backup email does not count.</td><td>7 days after we approve</td></tr>
<tr><td>Anything else</td><td colspan="2"><b>The account is locked for good.</b></td></tr>
</tbody></table></div>
<p>A backup email added less than 7 days ago cannot finish a recovery until it is 7 days old. An authenticator you turned on less than 7 days ago is still asked for, but the wait and the lock are the ones for a backup email alone. If your team signs in with SSO, your company's own sign in handles this instead.</p>

<h2>If you lose your email</h2>
<ol>
<li>Still signed in somewhere? Add a backup email under Security and move your account to it there. The same waits apply.</li>
<li>If not, choose <b>Can't get into your email?</b> on the sign in page. We send a link to your backup email.</li>
<li>Open the link, enter your authenticator code if you use one, and start the wait.</li>
<li>When the wait ends we email you a second link. Open it to finish.</li>
</ol>

<h2>If you have no backup email</h2>
<p>If you signed up with a company email, write to <a href="mailto:${SUPPORT}">${SUPPORT}</a>. We send you a page that asks for a DNS record on your company's domain. Two people on our team approve it, and then the 7 day wait starts. Gmail and other shared email services cannot use this route.</p>

<h2>While you wait</h2>
<p>We email the old address and every owner. Any of them can stop the request.</p>

<h2>After you are back in</h2>
<p>You can view the account, revoke keys, stop agents and manage billing at once. Exports, new keys, new agents, team changes and other settings stay locked for a while:</p>
<div class="scroll"><table><thead><tr><th scope="col">You got back in with</th><th scope="col">Locked for</th><th scope="col">Approving waiting calls</th></tr></thead><tbody>
<tr><td>An authenticator or recovery code</td><td>24 hours</td><td>Works right away</td></tr>
<tr><td>Only a backup email, or your company's domain</td><td>7 days</td><td>Locked too. You can always say no.</td></tr>
</tbody></table></div>
<p>So turn on an authenticator and save your recovery codes now. Your existing API keys keep working, so your agents do not stop. Old sessions and connected apps of the lost address end right away.</p>

<h2>When there is no way back in</h2>
<p>If you have no backup email, no other owner and no company domain, your account is locked for good, even if you pay for it. This includes every account opened with Gmail or a similar service and no backup.</p>
<p>We do not accept ID photos, phone calls, screenshots or payment details instead. Receipts you already hold can still be <a href="/receipts.html">checked by anyone</a>, and you can ask us to stop future billing.</p>
<p>The same checks apply when someone asks us for a copy of an account's data or asks us to delete it.</p>`,
};
