// Cloudflare Pages _headers for both sites: HSTS, a CSP that allows exactly what the pages load, and
// the usual hardening headers. Inline scripts are allowed by hash, so script-src never needs 'unsafe-inline'.
import { createHash } from "node:crypto";

const INLINE = /<script(?![^>]*\bsrc=)(?![^>]*type="application\/ld\+json")[^>]*>([\s\S]*?)<\/script>/g;

/** sha256 CSP sources for every inline executable script in the given HTML strings. */
export function inlineScriptHashes(htmls) {
  const out = new Set();
  for (const t of htmls) for (const m of t.matchAll(INLINE)) out.add(`'sha256-${createHash("sha256").update(m[1]).digest("base64")}'`);
  return [...out].sort();
}

/**
 * @param {{ html: string[], connect?: string[], noindex?: boolean, turnstile?: boolean }} o
 *   turnstile: allow the Cloudflare challenge script and frame (sign up forms);
 *   html: every built page; connect: extra origins the pages call with fetch (API, Rekor).
 */
export function securityHeaders({ html, connect = [], noindex = false, turnstile = false }) {
  const csp = [
    "default-src 'self'",
    `script-src 'self' ${inlineScriptHashes(html).join(" ")}${turnstile ? " https://challenges.cloudflare.com" : ""}`.trim(),
    // Pages use style attributes and Google Fonts; inline styles cannot run code.
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data:",
    "media-src 'self' data:",
    `connect-src 'self' ${[...new Set(connect)].sort().join(" ")}`.trim(),
    ...(turnstile ? ["frame-src https://challenges.cloudflare.com"] : []),
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
  const lines = [
    "/*",
    "  Strict-Transport-Security: max-age=31536000",
    `  Content-Security-Policy: ${csp}`,
    "  X-Content-Type-Options: nosniff",
    "  X-Frame-Options: DENY",
    "  Referrer-Policy: strict-origin-when-cross-origin",
    "  Permissions-Policy: camera=(), microphone=(), geolocation=()",
    "  Cross-Origin-Opener-Policy: same-origin",
  ];
  if (noindex) lines.push("  X-Robots-Tag: noindex, nofollow");
  return lines.join("\n") + "\n";
}
