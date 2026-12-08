// robots.txt for AI crawlers and search engines. Each named bot gets its own group, because a crawler
// that matches a named group ignores the * group, so every group repeats the Disallow lines.
export const AI_BOTS = ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-SearchBot", "Claude-User", "anthropic-ai", "PerplexityBot", "Perplexity-User", "Google-Extended", "Applebot", "Applebot-Extended", "Bingbot", "Googlebot", "DuckAssistBot", "CCBot", "Meta-ExternalAgent", "MistralAI-User", "cohere-ai"];

// Content Signals (contentsignals.org): how crawlers may use the content. One value, easy to flip.
export const CONTENT_SIGNAL = "search=yes, ai-input=yes, ai-train=yes";

export function robotsTxt({ launch, url, disallow = [] }) {
  if (!launch) return `# Private preview. Nothing here is public yet.\nUser-agent: *\nDisallow: /\n`;
  const rules = [`Content-Signal: ${CONTENT_SIGNAL}`, "Allow: /", ...disallow.map(d => `Disallow: ${d}`)].join("\n");
  return `# AI assistants and search engines are welcome. Summary for language models: ${url}/llms.txt\n# Every page also has a Markdown copy: replace .html with .md.\n# Content-Signal: search = search indexing, ai-input = answering with AI (RAG, grounding), ai-train = training models.\n\n` +
    [...AI_BOTS, "*"].map(b => `User-agent: ${b}\n${rules}\n`).join("\n") + `\nSitemap: ${url}/sitemap.xml\n`;
}
