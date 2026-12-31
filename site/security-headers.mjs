// Cloudflare Pages _headers for both sites: HSTS, a CSP that allows exactly what the pages load, and
// the usual hardening headers. Inline scripts are allowed by hash, so script-src never needs 'unsafe-inline'.
import { createHash } from "node:crypto";

// Blocks of JSON data never run, so they need no hash.
const INLINE = /<script(?![^>]*\bsrc=)(?![^>]*type="application\/(?:ld\+)?json")[^>]*>([\s\S]*?)<\/script>/g;
const MAX_LINE = 2000; // Cloudflare Pages drops a longer _headers line without saying so

/** sha256 CSP sources for every inline executable script in the given HTML strings. */
export function inlineScriptHashes(htmls) {
  const out = new Set();
  for (const t of htmls) for (const m of t.matchAll(INLINE)) out.add(`'sha256-${createHash("sha256").update(m[1]).digest("base64")}'`);
  return [...out].sort();
}

/**
 * Paddle checkout (the signed in /account/ pages only): Paddle.js from its CDN, the checkout in a frame, and its
 * API calls. Paddle publishes no CSP allow-list, so this is the set Paddle.js v2 needs for overlay checkout; sandbox
 * hosts are included because preview builds run Paddle's sandbox.
 */
export const PADDLE = {
  script: ["https://cdn.paddle.com"],
  style: ["https://cdn.paddle.com"],
  img: ["https://cdn.paddle.com"],
  frame: ["https://buy.paddle.com", "https://sandbox-buy.paddle.com"],
  connect: ["https://checkout-service.paddle.com", "https://sandbox-checkout-service.paddle.com", "https://api.paddle.com", "https://sandbox-api.paddle.com"],
};

function buildCsp({ html, connect, turnstile, paddle, frame = [] }) {
  const add = (base, extra) => [...base, ...(paddle ? extra : [])].join(" ");
  return [
    "default-src 'self'",
    `script-src 'self' ${inlineScriptHashes(html).join(" ")}${turnstile ? " https://challenges.cloudflare.com" : ""}${paddle ? " " + PADDLE.script.join(" ") : ""}`.trim(),
    // Pages use style attributes; inline styles cannot run code. Fonts are self-hosted (assets/fonts).
    `style-src ${add(["'self'", "'unsafe-inline'"], PADDLE.style)}`,
    "font-src 'self'",
    `img-src ${add(["'self'", "data:"], PADDLE.img)}`,
    "media-src 'self' data:",
    `connect-src 'self' ${[...new Set([...connect, ...(paddle ? PADDLE.connect : [])])].sort().join(" ")}`.trim(),
    ...(turnstile || paddle || frame.length ? [`frame-src ${[...frame, ...(turnstile ? ["https://challenges.cloudflare.com"] : []), ...(paddle ? PADDLE.frame : [])].join(" ")}`] : []),
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
}

/**
 * @param {{ html: string[], connect?: string[], noindex?: boolean, turnstile?: boolean, paddlePaths?: string[], paddleHtml?: string[], paddleTurnstile?: boolean, frames?: { paths: string[], html: string[], src: string[] }[] }} o
 *   turnstile: allow the Cloudflare challenge script and frame (sign up forms);
 *   paddleTurnstile: allow them on the paddlePaths only (the dashboard's email sign in, src/vernot/portal/turnstile.ts);
 *   html: every built page; connect: extra origins the pages call with fetch (API, Rekor);
 *   paddlePaths: path patterns (e.g. "/account/*") that also get Paddle's origins. Everything else keeps the
 *   strict CSP. paddleHtml: the pages under those paths, so their CSP carries only their own scripts' hashes (Pages
 *   drops a header line over 2,000 characters without a word). Cloudflare merges every matching rule's headers, so
 *   those paths first detach the inherited CSP;
 *   frames: single pages that show another site in a frame: their paths, that page's HTML and the origins it may frame.
 */
export function securityHeaders({ html, connect = [], noindex = false, turnstile = false, paddlePaths = [], paddleHtml = html, paddleTurnstile = false, frames = [] }) {
  const csp = buildCsp({ html, connect, turnstile, paddle: false });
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
  let out = lines.join("\n") + "\n";
  const paddleCsp = buildCsp({ html: paddleHtml, connect, turnstile: turnstile || paddleTurnstile, paddle: true });
  for (const path of paddlePaths) out += `${path}\n  ! Content-Security-Policy\n  Content-Security-Policy: ${paddleCsp}\n`;
  for (const x of frames) for (const path of x.paths) out += `${path}\n  ! Content-Security-Policy\n  Content-Security-Policy: ${buildCsp({ html: x.html, connect, turnstile, paddle: false, frame: x.src })}\n`;
  const long = out.split("\n").find(l => l.length > MAX_LINE);
  if (long) throw new Error(`_headers line of ${long.length} characters, Cloudflare allows ${MAX_LINE}: ${long.slice(0, 60)}`);
  return out;
}
