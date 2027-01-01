// Help center: one search box over every docs page section and blog post (assets/help.js reads
// help-index.json, which build.mjs writes), plus task lists that work without JavaScript.
import { existsSync } from "node:fs";
import { SITE } from "./site.mjs";
import { AGREEMENTS } from "./agreements.mjs";

const SUPPORT = "support@vernot.dev";
const C = p => `${SITE.cloud}/${p}`;
const D = page => `${SITE.portal}/#${page}`; // a page of the dashboard; it asks you to sign in first

// [title, what it answers, href]
const TOPICS = [
  ["Get started", "start", [
    ["Quickstart", "Sign and check your first message in a few minutes.", "/quickstart.html"],
    ["Bring your own stack", "Custom systems with no A2A or MCP: SDKs, plain HTTP and the gateway.", "/bring-your-own-stack.html"],
    ["Set up with your agent", "Let a coding agent add VERNOT for you.", "/agent-setup.html"],
    ["How to use", "J and N, signing, MCP, A2A and x402, and common mistakes.", "/how-to-use.html"],
  ]],
  ["Connect your systems", "connect", [
    ["SDKs and MCP", "TypeScript, Python, the MCP server and framework wrappers.", "/sdks.html"],
    ...(SITE.features ? [["Self-hosted gateway", "Put signing in front of a tool you cannot change.", "/gateway.html"]] : []),
    ["Signed webhooks", "Webhooks anyone can check with a public key.", "/signed-webhooks.html"],
    ...(AGREEMENTS ? [["Agreements", "Let your agent hire another company's agent, inside limits both sign.", "/agreements.html"]] : []),
    ["High volume", "Batches and streams for logs and telemetry.", "/high-volume.html"],
    ["Extensions", "MCP, A2A, x402 and agent payments.", "/extensions.html"],
  ]],
  ["Keys and checking", "keys", [
    ["How keys are found", "Registries, pinned keys and owner domain files.", "/keys.html"],
    ["How it works", "What is signed, how it is checked, what is refused.", "/how-it-works.html"],
    ["Verify", "Paste a message and see every check.", "/verify.html"],
    ["Security", "What VERNOT protects against, and what it does not.", "/security.html"],
    ["Test vectors and conformance", "Must reject vectors and the conformance suite for your own implementation.", "/test-vectors.html"],
  ]],
  ["Stamps and receipts", "receipts", [
    ["Stamp a message", "Register a key, stamp, keep the receipt.", C("stamping.html")],
    ["Receipt viewer", "See who did what in a trail or approval.", "/receipts.html"],
    ...(existsSync(new URL("./report.mjs", import.meta.url)) ? [["Readable report", "Open a proof file and read each step in plain words.", "/report/"]] : []),
    SITE.cloudOpen ? ["Free API keys", "Sign up and stamp on the free plan, 10,000 receipts a month.", C("")] : ["Free sandbox key", "Test stamps before VERNOT Cloud opens.", C("early-access.html?want=sandbox")],
  ]],
  ["Fix a problem", "fix", [
    ["Error codes", "Every API error, why it happens and what to do.", "/errors.html"],
    ["When something fails", "Common refusals when you wire up your own system.", "/bring-your-own-stack.html#errors"],
    ...(SITE.portalLinks ? [
      ["See what was refused", "The Errors page lists your refused requests from the last 14 days, each with its fix. Free.", D("errors")],
      ["Stop every agent at once", "On the Agents page, press Stop all. Agents that use only the SDK stop within about a minute.", D("agents")],
    ] : []),
    ["FAQ", "Short answers on the protocol, keys and receipts.", "/faq.html"],
  ]],
  ["VERNOT Cloud account", "account", [
    ...(SITE.recovery ? [["Get back into your account", "Lost email or authenticator, and when an account stays locked.", "/account-recovery.html"]] : []),
    ...(SITE.portalLinks ? [
      ["Give your team roles", "An Operator can stop agents and answer waiting calls, but not change rules or keys.", D("team")],
      ["Sign out your other devices", "Lost a laptop? End every other session from the Security page.", D("security")],
      ["Monthly summary", "On the 1st, owners get an email with what their agents did. Turn it on or off under Limits.", D("limits")],
    ] : []),
    ["Pricing", "Free tier, receipt prices and plans.", C("pricing.html")],
    ["Cloud FAQ", "Accounts, billing, data and limits.", C("faq.html")],
    ["Security and trust", "How VERNOT Cloud handles keys and data.", C("trust.html")],
  ]],
];

export const help = {
  path: "help.html", side: true,
  title: "VERNOT help center: search the docs, guides and answers",
  seoTitle: "VERNOT help center: search docs, guides and error codes",
  description: "Search every VERNOT docs page and blog post in one place, or start from a task: get started, connect your systems, keys, stamps and receipts, and fixing errors.",
  schema: ["org", "webpage"], crumbs: [["Help center"]],
  scripts: ["/assets/help.js"],
  body: `
<h1>Help center</h1>
<p class="lede">Search every docs page, guide and post, or start from a task below.</p>
<form class="help-search" role="search" action="/help.html" method="get">
<label for="help-q" class="sr">Search the help center</label>
<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
<input id="help-q" name="q" type="search" placeholder="Search docs, guides and errors" autocomplete="off" spellcheck="false">
</form>
<div class="help-filter" role="group" aria-label="Show results from" hidden>
<button type="button" data-k="" aria-pressed="true">All</button><button type="button" data-k="doc" aria-pressed="false">Docs</button><button type="button" data-k="blog" aria-pressed="false">Blog</button>
</div>
<p class="help-status small" role="status" aria-live="polite"></p>
<p class="help-suggest" hidden><button type="button">key_unknown</button> <button type="button">gateway</button> <button type="button">sandbox</button> <button type="button">Python</button></p>
<ol class="help-results" hidden></ol>
<div class="help-topics">
${TOPICS.map(([h, id, items]) => `<section class="help-topic" aria-labelledby="t-${id}"><h2 id="t-${id}">${h}</h2><ul>${items.map(([t, d, href]) => `<li><a href="${href}"><b>${t}</b><span>${d}</span></a></li>`).join("")}</ul></section>`).join("\n")}
</div>
<h2 id="contact">Still stuck?</h2>
<p>Write to <a href="mailto:${SUPPORT}">${SUPPORT}</a> with what you ran, what you expected and the error code. Never send a private key or an API key. Report security issues to <a href="mailto:${SITE.security}">${SITE.security}</a>.</p>`,
};
