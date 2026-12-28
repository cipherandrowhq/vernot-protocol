// Error codes page and errors.json, built from the API's own list (src/vernot/portal/errors.json).
import fs from "node:fs";
import { SITE } from "./site.mjs";

export const ERROR_CATALOG = JSON.parse(fs.readFileSync(new URL("../../src/vernot/portal/errors.json", import.meta.url), "utf8"));
/** Whose side a code is on, as the API says it (sideOf in src/vernot/portal/problem.ts). */
const side = (code, e) => (e.side ?? (e.status >= 500 || code.endsWith("not_configured") ? "vernot" : "client")) === "vernot" ? "Ours" : "Yours";
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function errorsJson() {
  return JSON.stringify({ format: "RFC 9457 problem details (application/problem+json)", page: `${SITE.url}/errors.html`,
    fields: { type: "link to the code on this page", title: "short summary", status: "HTTP status", detail: "what happened, for a person", error: "stable code to branch on", message: "same as detail", next: "what to do next", retryable: "true when sending the same request again later can work, else false", side: "client: the request, its key or the account's own settings. vernot: our side, nothing in your code caused it" },
    errors: ERROR_CATALOG }, null, 1) + "\n";
}

export const errorsPage = {
  path: "errors.html", side: true,
  title: "VERNOT Cloud error codes",
  description: "Every VERNOT Cloud API error has a stable code, a message for people and a next step for agents, in RFC 9457 problem details.",
  schema: ["org", "techarticle"], crumbs: [["Error codes"]],
  body: `
<h1>Error codes</h1>
<p class="lede">Every error from the VERNOT Cloud API has the same shape: a stable <code>error</code> code your code or agent can branch on, a <code>message</code> a person can read, a <code>next</code> step, <code>retryable</code>, and <code>side</code>: <code>client</code> when the cause is your request, key or settings, <code>vernot</code> when it is us. Bodies follow RFC 9457 problem details. Account and dashboard errors are sent as <code>application/problem+json</code>; the stamp API sends the same body as <code>application/json</code> so existing clients keep working.</p>
<pre><code>HTTP/1.1 402 Payment Required
Content-Type: application/json

{
  "type": "${SITE.url}/errors.html#monthly_cap_reached",
  "title": "Monthly receipt limit reached",
  "status": 402,
  "error": "monthly_cap_reached",
  "message": "Monthly limit reached. Raise it in the dashboard. Signing and verifying still work.",
  "detail": "Monthly limit reached. Raise it in the dashboard. Signing and verifying still work.",
  "next": "${esc(ERROR_CATALOG.monthly_cap_reached.next)}",
  "retryable": false,
  "side": "client"
}</code></pre>
<p>Your last 14 days of errors, with the fix for each, are in the dashboard under API keys, Errors. Free on every plan, for Test and Live.</p>
<p>Agents: branch on <code>error</code>, never on the wording. When <code>retryable</code> is true, wait for <code>Retry-After</code> and try again. The full list is also at <a href="/errors.json">/errors.json</a>. Signing and verifying run in your own code, so none of these errors stop them.</p>
<h2>All codes</h2>
<div class="scroll"><table><thead><tr><th>Code</th><th>HTTP</th><th>Side</th><th>Meaning</th><th>Next step</th></tr></thead><tbody>
${Object.entries(ERROR_CATALOG).map(([code, e]) => `<tr id="${code}"><td><code>${code}</code></td><td>${e.status}</td><td>${side(code, e)}</td><td>${esc(e.title)}${e.retry ? " (retry)" : ""}</td><td>${esc(e.next)}</td></tr>`).join("\n")}
</tbody></table></div>
`,
};
