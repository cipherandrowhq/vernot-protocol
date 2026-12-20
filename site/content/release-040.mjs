// What 0.4.0 added, for llms.txt and JSON-LD on both sites. Shown once that release is published:
// npm items when SITE.sdkPublished reaches 0.4.0, Python only items ("py") when SITE.pyPublished does.
export const atLeast = (v, min) => { const a = String(v).split(".").map(Number), b = String(min).split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0); return true; };
export const RELEASE_040 = [
  ["Stamp any record", "One signed bundle of file names, sizes and hashes, stamped blind as one stamp."],
  ["OpenTelemetry links", "Trace ids inside the signed message and receipt ids on the span, including Claude API tool runs."],
  ["Signed trails for coding agents", "Python: one trail per Claude Code or Cursor session, plus hooks for the Claude Agent SDK, PydanticAI and LiteLLM.", "py"],
  ["More framework integrations", "Signed tool calls for Gemini, Grok and Mastra."],
  ["Python framework integrations", "Signed tool calls for Microsoft Agent Framework, Semantic Kernel and Strands on Amazon Bedrock AgentCore.", "py"],
  ["Receipt links", "TypeScript: send a stamped record; the reader checks and acknowledges it, free and with no account."],
  ["Optional SLH-DSA-SHAKE-128f keys", "A hash based signature (FIPS 205) beside the default ML-DSA-44."],
  ["Offline verify with a registry snapshot", "Python, draft: verification fails closed when the snapshot is older than the age you set.", "py"],
  ["Gateway pilot and self check", "Run the gateway pilot with no Docker and no account; a self check reports what a running gateway is missing."],
];
// The 0.4.0 items live for this site's published versions ([] before the release).
export const release040 = site => RELEASE_040.filter(([, , only]) => atLeast(only === "py" ? (site.pyPublished ?? site.sdkPublished) : site.sdkPublished, "0.4.0"));
