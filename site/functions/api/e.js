// Cloudflare Pages Function: POST /api/e forwards one allowlisted site event to PostHog.
// Off (204, nothing sent) until STATS_SALT is set on the Pages project (and the site is built with STATS=1).
// Privacy: no cookies; the visitor IP is never forwarded; the visitor id is an HMAC of
// (day, IP, user agent) with STATS_SALT, so it changes every day and can't be joined across days.
// PostHog sees Cloudflare's address, not the visitor's, and geo lookup is turned off.

const HOST = "https://us.i.posthog.com";
// PostHog project "VERNOT", kept apart from Cipher & Row's other products.
// A project key is public by design (it can only send events). POSTHOG_KEY overrides it.
export const POSTHOG_PROJECT_KEY = "phc_CYGLW3MXjfwJ7U3MMczkph6agWAMmG8mxrjrgj2BzVNL";
const PAGES = [
  ["quickstart", /^\/quickstart\.html$/], ["how-to", /^\/how-to-use\.html$/], ["checker", /^\/(verify|checker)\.html$/],
  ["pricing", /^\/hosted\.html$/], ["early-access", /^\/early-access\.html$/], ["blog", /^\/blog\//],
  ["docs", /^\/(how-it-works|spec|test-vectors|sdks|security|faq|format-comparison|use-cases)\.html$/],
  ["home", /^\/(index\.html)?$/],
];
const VERDICTS = new Set(["valid", "review", "invalid", "unsigned", "unreadable"]);
const SOURCES = new Set(["paste", "sample", "file", "link", "button"]);
const WANTS = new Set(["hosted", "review", "badge", "founding", "enterprise"]);

const clip = (s, n) => String(s ?? "").replace(/[^\w.\-\/:]/g, "").slice(0, n);
export const pageGroup = path => (PAGES.find(([, re]) => re.test(path)) || ["other"])[0];

/** Returns the PostHog properties for an allowlisted event, or null to drop it. */
export function clean(input) {
  const path = clip(String((input && input.path) ?? "").split(/[?#]/)[0], 120).replace(/\.\./g, "") || "/";
  const p = (input && input.props) || {};
  const base = { path, page: pageGroup(path) };
  switch (input && input.event) {
    case "pageview": return ["$pageview", { ...base, ref_host: clip(String(p.ref ?? "").split(/[\/?#]/)[0], 80).toLowerCase() }];
    case "checker_run": {
      const verdict = VERDICTS.has(p.verdict) ? p.verdict : "other";
      return ["checker_run", { ...base, verdict, source: SOURCES.has(p.source) ? p.source : "other" }];
    }
    case "waitlist_signup": {
      const want = Array.isArray(p.want) ? p.want.filter(w => WANTS.has(w)).slice(0, 5) : [];
      return ["waitlist_signup", { ...base, want }];
    }
    default: return null;
  }
}

async function visitorId(salt, request) {
  const day = new Date().toISOString().slice(0, 10);
  const ip = request.headers.get("cf-connecting-ip") || "";
  const ua = request.headers.get("user-agent") || "";
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(salt), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${day}|${ip}|${ua}`));
  return "v_" + [...new Uint8Array(mac).slice(0, 12)].map(b => b.toString(16).padStart(2, "0")).join("");
}

export async function onRequestPost({ request, env, waitUntil }) {
  const none = new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  const key = env.POSTHOG_KEY || POSTHOG_PROJECT_KEY;
  if (!env.STATS_SALT) return none;
  if (request.headers.get("dnt") === "1" || request.headers.get("sec-gpc") === "1") return none;
  if (Number(request.headers.get("content-length") || 0) > 2048) return none;
  let input;
  try { input = await request.json(); } catch { return none; }
  const ev = clean(input);
  if (!ev) return none;
  const [event, properties] = ev;
  const payload = {
    api_key: key, event,
    distinct_id: await visitorId(env.STATS_SALT, request),
    properties: { ...properties, $process_person_profile: false, $geoip_disable: true, $ip: null, site: "vernot" },
    timestamp: new Date().toISOString(),
  };
  waitUntil(fetch(`${env.POSTHOG_HOST || HOST}/i/v0/e/`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
  }).catch(() => {}));
  return none;
}
