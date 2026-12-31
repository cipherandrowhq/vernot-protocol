// The blog index: a few posts to start with, then every post grouped by topic, titles only.
// Each topic shows LEAD posts and folds the rest in <details>, so every link is still in the HTML for crawlers.
import { BLOG_UI } from "../i18n/blog.mjs";
import { cover, coverOf } from "./covers.mjs";

const LEAD = 3;
export const START_HERE = [
  "how-to-prove-what-an-ai-agent-did", "why-ai-agents-need-signed-messages", "create-vernot-app-signed-agent-in-two-minutes",
  "vernot-vs-vernot-cloud", "signed-receipts-for-ai-agents-compared", "quantum-safe-signatures-explained",
];
// [id, slug pattern, posts to show at the top]. The first match wins, so the narrow topics come before the wide ones.
const TOPICS = [
  ["releases", /^vernot-0-|whats-new|^vernot-is-open|sdk-0-|internet-draft/, ["whats-new-in-vernot-sdk-0-7-3", "whats-new-in-vernot-sdk-0-7-0", "vernot-is-open-prove-what-ai-agents-said-and-did", "whats-new-in-vernot-sdk-0-6-0"]],
  ["robots", /robot|drone|mavlink|ros-?2|field-|sensor/, []],
  ["controls", /agent-controls|before-call|gateway|delegation-grant|guardrail|approval-(receipts|exact)|idempotency|paying-same-invoice|stop-an-ai-agent|agent-spending|prompt-injection|from-slack|^undo-|unlimited-protected/, ["mcp-tool-approval-exact-arguments", "shadow-mode-test-ai-agent-guardrails-without-blocking", "agent-controls-guardrails-kill-switch-undo-firewall", "ai-agent-idempotency-stop-paying-twice", "delegation-grants-signed-limits-for-agents"]],
  ["payments", /x402|ap2|ucp|acp-|agent-payments/, ["vernot-for-agent-payments"]],
  ["compliance", /eu-ai-act|audit-ai-agents|gdpr|pii|in-court|aba-|legal-compliance|government-records/, ["ai-agent-compliance-evidence-eu-ai-act-soc-2-gdpr", "eu-ai-act-logging-agent-receipts", "ai-generated-evidence-in-court"]],
  ["quantum", /harvest-now-decrypt-later-ai|quantum-(safe-signatures|advisory|jwt|roadmap)|nsa-|ml-dsa|readiness/, ["quantum-safe-signatures-explained", "ml-dsa-python-sign-verify", "ml-dsa-44-vs-65-vs-87", "nsa-post-quantum-advisory-ai-agents"]],
  ["industries", /^ai-agents-(?!sign-up)|supply-chain|harvest-now/, ["ai-agents-banking-payment-approval", "ai-agents-healthcare-prior-authorization", "ai-agents-insurance-claims-naic-bulletin"]],
  ["frameworks", /langchain|crewai|llamaindex|openai|claude-(agent|api)|gemini|grok|mastra|pydantic|livekit|n8n|strands|microsoft|mcp|a2a|vercel|voice|chat-agent|browser-agent|otel|opentelemetry|agentjam|frameworks|toon|spiffe|did-|in-toto|coding-agents/, ["mcp-server-logging-audit-best-practices", "wrap-any-mcp-server-signed-trail", "sign-mcp-and-a2a-traffic", "openai-agents-sdk-tracing-signed-tool-calls"]],
  ["cloud", /vernot-cloud(?!$)|startup|receipt-log|custody-modes|stamp|registry|alerts-when|integration-check|live-view|help-center|7-years|sign-up-people/, ["what-a-vernot-stamp-proves-and-what-it-does-not", "custody-modes-what-vernot-cloud-sees", "vernot-cloud-for-startups", "how-fast-is-vernot-cloud-stamping-and-how-it-scales"]],
  ["build", /vernot-vs-|getting-started|create-vernot|how-to-use|build-your-own|canonicalization|test-vectors|conformance|vernot-n-|why-ai-agents/, ["create-vernot-app-signed-agent-in-two-minutes", "getting-started-vernot", "vernot-vs-vernot-cloud", "why-ai-agents-need-signed-messages", "json-canonicalization-signature-fails"]],
  ["proof", /./, ["how-to-prove-what-an-ai-agent-did", "signed-receipts-for-ai-agents-compared", "hash-chained-audit-log-python", "replit-database-incident-agent-receipts"]],
];
export const ORDER = ["build", "proof", "controls", "frameworks", "quantum", "payments", "compliance", "industries", "robots", "cloud", "releases"];
export const topicOf = slug => TOPICS.find(([, re]) => re.test(slug))[0];

// posts: the posts of one language, newest set first. code: undefined for English.
export function blogIndexBody(posts, { code, title, lede, esc }) {
  const U = BLOG_UI[code || "en"], pre = code ? `/${code}` : "";
  const link = p => `<a href="${pre}/blog/${p.slug}.html">${p.title}</a>`;
  const list = ps => `<ul>${ps.map(p => `<li>${link(p)}</li>`).join("")}</ul>`;
  const start = START_HERE.map(s => posts.find(p => p.slug === s)).filter(Boolean);
  const groups = ORDER.map(id => {
    const lead = TOPICS.find(t => t[0] === id)[2], rank = p => (lead.indexOf(p.slug) + 1) || 99;
    return [id, posts.filter(p => topicOf(p.slug) === id).sort((a, b) => rank(a) - rank(b))];
  }).filter(([, ps]) => ps.length);
  const group = ([id, ps]) => {
    const fold = ps.length > LEAD + 1, rest = ps.slice(LEAD);
    return `<section class="blog-topic" id="${id}" aria-labelledby="${id}-h"><div class="bt-head">${cover(id)}<h2 id="${id}-h">${esc(U.topics[id])}</h2></div><div>${list(fold ? ps.slice(0, LEAD) : ps)}${fold
      ? `<details><summary><span class="more">${esc(U.all.replace("{n}", ps.length))}</span><span class="less">${esc(U.fewer)}</span><span class="sr">: ${esc(U.topics[id])}</span></summary>${list(rest)}</details>` : ""}</div></section>`;
  };
  return `<section class="band"><div class="wrap">
<h1>${title}</h1><p class="lede">${esc(lede)}</p>
${start.length ? `<h2 class="blog-start-h">${esc(U.start)}</h2>
<div class="blog-start">${start.map(p => `<a href="${pre}/blog/${p.slug}.html">${cover(coverOf(p.slug))}<h3>${p.title}</h3><p>${p.summary}</p></a>`).join("")}</div>
` : ""}<nav class="blog-jump" aria-label="${esc(U.byTopic)}">${groups.map(([id]) => `<a href="#${id}">${esc(U.topics[id])}</a>`).join("")}</nav>
${groups.map(group).join("\n")}
</div></section>`;
}
