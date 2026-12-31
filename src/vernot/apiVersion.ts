/**
 * The public VERNOT Cloud API lives under /v1 (0.2.0). Each /v1 path serves the same handler as its
 * older /api/vernot path, which keeps working with Deprecation and successor-version Link headers.
 * The dashboard's own routes (portal, admin, sandbox, enterprise, drafts) and provider webhooks
 * (billing, sso) are not part of the public API and keep their paths.
 */
const LEGACY = "/api/vernot";

/** First path segment after /v1 (or /api/vernot) that belongs to the public API. */
const PUBLIC_SEGMENTS = new Set([
  "stamp", "verify", "keys", "public-keys", "registry", "registry-keys", "trust-keys",
  "revocations", "anchors", "receipts", "account", "receipt-links", "owner-check", "gateway",
  "page-time", "page-links", "jobs", "agreements",
]);

function firstSegment(rest: string): string {
  return rest.replace(/^\//, "").split("/")[0] ?? "";
}

/** The /api/vernot path a /v1 path is served by, or null when `path` is not a public /v1 path. */
export function v1ToLegacy(path: string): string | null {
  if (!path.startsWith("/v1/")) return null;
  const rest = path.slice(3);
  return PUBLIC_SEGMENTS.has(firstSegment(rest)) ? LEGACY + rest : null;
}

/** The /v1 path that replaces a public /api/vernot path, or null for any other path. */
export function legacyToV1(path: string): string | null {
  if (!path.startsWith(LEGACY + "/")) return null;
  const rest = path.slice(LEGACY.length);
  return PUBLIC_SEGMENTS.has(firstSegment(rest)) ? "/v1" + rest : null;
}

/** Headers for a response served on a deprecated public path (RFC 9745 Deprecation, RFC 8288 Link). */
export function deprecationHeaders(successor: string): Record<string, string> {
  return { Deprecation: "true", Link: `<${successor}>; rel="successor-version"` };
}
