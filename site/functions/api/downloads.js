// Cloudflare Pages Function: GET /api/downloads answers { shown, missing }, our npm and PyPI downloads rounded down to
// the last 500. The registries count once a day, so a full answer is kept for a day. `missing` names each package that
// could not be read and why: those add nothing new, and that answer is kept for 30 minutes. If none can be read this
// answers 503 and the page keeps the number it was built with.
import { NPM, PYPI, countDownloads, rounded } from "../../lib/downloads.js";

export async function onRequestGet({ request, waitUntil }) {
  const cache = caches.default, key = new Request(new URL("/api/downloads", request.url));
  const hit = await cache.match(key);
  if (hit) return hit;
  const { total, missing } = await countDownloads();
  if (missing.length === NPM.length + PYPI.length) {
    return Response.json({ error: "unavailable", missing }, { status: 503, headers: { "cache-control": "no-store" } });
  }
  const res = Response.json({ shown: rounded(total), missing }, { headers: { "cache-control": `public, max-age=${missing.length ? 1800 : 86400}` } });
  waitUntil(cache.put(key, res.clone()));
  return res;
}
