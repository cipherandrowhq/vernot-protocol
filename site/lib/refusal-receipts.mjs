// Refusal receipts and the exports for an auditor need the gateway release that records the approver's key. Merge this
// only once that release is the dashboard download. REFUSAL_RECEIPTS=1 or =0 overrides it for one build.
const RELEASED = true;
export const RECEIPTS_ON = process.env.REFUSAL_RECEIPTS ? process.env.REFUSAL_RECEIPTS === "1" : RELEASED;

// The two vernot.dev posts about them stay out until they are approved. REFUSAL_POSTS=1 shows them in one build.
export const POSTS_ON = RECEIPTS_ON && process.env.REFUSAL_POSTS === "1";

const PAGE = "agent-controls/receipts-and-exports.html";
const LINK = `<a href="/${PAGE}">`;

// Hiding works on the built pages, in English and in every translation, after the fingerprints are taken, so no
// translation goes stale. `lists` are arrays of pages; they are changed in place.
export function hideReceipts(...lists) {
  if (RECEIPTS_ON) return;
  for (const list of lists) {
    for (let i = list.length; i--;) if ((list[i].enPath || list[i].path) === PAGE) list.splice(i, 1);
    for (const p of list) if (typeof p.body === "string" && p.body.includes(PAGE)) p.body = p.body
      .replace(/<a class="card" href="\/agent-controls\/receipts-and-exports\.html">[\s\S]*?<\/a>/g, "")
      .replace(/<tr><td><code>refusalReceipts<\/code>[\s\S]*?<\/tr>\n?/g, "")
      .replace(new RegExp(`${LINK}[^<]*</a> · `, "g"), "");
  }
}

// The pages were public for half an hour on 24 Dec 2026, and Cloudflare Pages can go on serving a removed page from its
// cache for a week. A redirect answers before that cache. Temporary (302), because the pages come back.
const away = (from, to) => `${from} ${to} 302\n${from}.html ${to} 302\n`;
export const CLOUD_REDIRECTS = RECEIPTS_ON ? "" : away("/agent-controls/receipts-and-exports", "/agent-controls/") + away("/:lang/agent-controls/receipts-and-exports", "/:lang/agent-controls/");
export const PROTOCOL_REDIRECTS = POSTS_ON ? "" : away("/blog/signed-refusal-receipts-prove-what-an-ai-agent-was-stopped-from-doing", "/blog/") + away("/blog/compliance-export-pack-eu-ai-act-article-12-agent-logs", "/blog/");
