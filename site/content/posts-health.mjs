// Post for integration health and alerts in VERNOT Cloud (src/vernot/portal/health.ts). Facts: hourly checks, rules and channels on
// pay as you go and Enterprise, a test email on every plan, not real time, no gateway version check yet.
import { SITE } from "./site.mjs";

const d = SITE.postDate;

export const HEALTH_POSTS = [
{
  slug: "alerts-when-an-ai-agent-stops-stamping",
  title: "Get an alert when an AI agent stops stamping",
  seoTitle: "Alerts when an AI agent stops signing or stamping | VERNOT Cloud",
  description: "VERNOT Cloud shows each API key, gateway and SIEM destination with its status, and alerts you by email, webhook, Slack or SIEM when one goes quiet, fails or is about to expire.",
  summary: "A health page for your VERNOT integrations and alerts when one breaks, so a silent gap in your receipts is not a surprise.",
  date: d,
  tldr: `<p>If an agent stops sending stamp requests, nothing errors: the receipts just stop. VERNOT Cloud now has an Integration health page that lists each API key, agent controls gateway and SIEM destination with a status, and a set of alerts: a key goes quiet, stamps are being refused, a key is about to expire, SIEM delivery fails, a gateway stops reporting. Alerts go to email, a signed webhook, Slack or your SIEM, once when a problem starts and once when it clears. Checks run hourly, so it is not a real time pager. Everyone can see the page and send a test email; saving rules and channels is on pay as you go and Enterprise.</p>`,
  faq: [
    ["Which problems does it alert on?", "A key that has stamped goes quiet for a set number of hours, a key's refused stamps pass a set percent of its last two hours (at least 20 receipts), a key expires within a set number of days or already has, the last SIEM delivery failed, and an agent controls gateway has not reported for a set number of hours. Each has an on switch and a threshold."],
    ["Is it real time?", "No. Checks run once an hour, so expect an alert within about an hour. A key's activity is noted at most every 10 minutes, so times on the page can lag a little."],
    ["Who gets the email?", "The owners and admins of the account. Only owners and admins change alert settings."],
    ["How do I verify the webhook?", "Each call carries X-Vernot-Signature: sha256= followed by the HMAC-SHA256 of the body, keyed with the signing secret shown once when you save the webhook."],
    ["What does it not do?", "It does not judge what an agent says or does, only whether stamping, gateway reports and SIEM delivery keep arriving. A key is watched once it has stamped. There is no gateway version check yet."],
  ],
  body: `
<h2>The failure that makes no noise</h2>
<p>A signed record only helps if it keeps being made. When an agent's key expires, a deploy drops an environment variable or a gateway falls over, the agent usually carries on. What stops is the trail. You find out when someone asks for the receipts from last Tuesday.</p>
<h2>What the page shows</h2>
<p>The <strong>Integration health</strong> page in the VERNOT Cloud dashboard has one row for each API key, each agent controls gateway and your SIEM destination, with a status (working, quiet, failing, not used yet or revoked), when it was last seen and what we see.</p>
<h2>What it alerts on</h2>
<div class="scroll"><table><thead><tr><th scope="col">Alert</th><th scope="col">Raised when</th><th scope="col">Default</th></tr></thead><tbody>
<tr><td>Key goes quiet</td><td>A key that has stamped has not stamped for the set time</td><td>24 hours</td></tr>
<tr><td>Stamps refused</td><td>Refusals pass the set share of the last two hours, with 20 or more stamps</td><td>20 percent</td></tr>
<tr><td>Key about to expire</td><td>A key that has stamped expires within the set days, or has expired</td><td>7 days</td></tr>
<tr><td>SIEM delivery fails</td><td>The last audit event was not delivered</td><td>on</td></tr>
<tr><td>Gateway stops reporting</td><td>An agent controls gateway has not reported for the set time</td><td>6 hours</td></tr>
</tbody></table></div>
<h2>Where alerts go</h2>
<p>Email to the account's owners and admins, a JSON POST to any https URL, a Slack incoming webhook, or your SIEM as an audit event. You get one message when a problem starts and one when it clears, not a message every hour. A test button for each channel sends a sample.</p>
<p>The webhook is signed so you can tell it came from us:</p>
<pre><code>X-Vernot-Signature: sha256=&lt;hex HMAC-SHA256 of the request body&gt;
X-Vernot-Event: vernot.health.alert</code></pre>
<p>The body is JSON with <code>type</code>, <code>company_id</code>, <code>at</code>, a <code>new</code> list of problems and a <code>recovered</code> list.</p>
<h2>Plans</h2>
<p>Every account, free included, sees the page and can send itself a test email, so you can see it work first. Saving alert rules and using the webhook, Slack and SIEM channels is on pay as you go and Enterprise. Details: <a href="${SITE.cloud}/integration-health.html">Integration health on VERNOT Cloud</a>.</p>
<h2>What it does not do</h2>
<ul>
<li>It is not a real time pager. Checks run hourly.</li>
<li>It watches that stamping, gateway reports and SIEM delivery keep arriving. It does not judge what your agents say or do.</li>
<li>An API key is watched once it has stamped. A key that has never stamped shows as not used yet.</li>
<li>A gateway out of date check is not built yet.</li>
</ul>
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
},
];
