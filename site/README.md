# vernot.dev

Static site for the VERNOT protocol: overview, quickstart, how it works, spec
summary, test vectors, SDKs and MCP, security, FAQ, format comparison, use
cases, blog, extensions, the browser checker and the press kit. It also writes
llms.txt, llms-full.txt, robots.txt, sitemap.xml, an RSS feed and schema.org
JSON-LD on every page.

## Build

    node site/build.mjs                 # preview: every page noindex, robots.txt blocks all
    LAUNCH=1 SITE_URL=https://<domain> CLOUD_URL=https://cipherandrow.com CONTACT_EMAIL=<inbox> LAUNCH_DATE=YYYY-MM-DD node site/build.mjs

Output goes to `site/dist/`, which any static host can serve as is. The build
needs no dependencies. `site/dist-artifact/` is the same with `index.html` as
a single-file preview.

Tests: `node --test site/test/*.nodetest.mjs`.

## Where things live

- `content/site.mjs`: domain, contact and author, one source for copy and schema.
- `content/pages.mjs`: every docs page, plus `SIDE`, the side menu.
- `content/faq.mjs`: every FAQ answer (home, FAQ page, JSON-LD and llms-full.txt all read it).
- `content/extensions.mjs`: the Extensions page (MCP, A2A, x402, AP2, UCP, ACP, webhooks) and its status lines.
- `content/press.mjs`: the press kit (`press.html`). Logos are in `assets/press/`, made by `tools/press-logos.py`.
- `content/aeo.mjs`: short Q&A blocks for pages without an FAQ, also emitted as FAQPage JSON-LD.
- `content/posts*.mjs`: blog posts. `__CODE:name:a-b__` inlines lines of `content/code/<name>`.
- `content/code/`: the code shown on the site. Each file imports `./src/vernot/...`, so copy it to the
  repo root to run it: `cp site/content/code/getting-started.mts . && npx tsx getting-started.mts`.
- `content/compare.mjs`: the format comparison page, drawn from `content/data/format-bench.json`, which
  `content/code/format-bench.ts` writes.

Paid VERNOT Cloud pages (pricing, integration review, early access) are on
cipherandrow.com. Old links to them are rewritten to `CLOUD_URL` at build time.

## Checker

`checker.html` verifies a pasted or dropped message in the browser: format,
signer key, signature, key status, recipient, freshness, repeats and an
optional receipt. Only the key ID is looked up; the message is never uploaded.

`assets/checker.js` is a build of `checker/core.ts` with the library in
`src/vernot`. Rebuild it after a library change (needs `npm ci` and esbuild):

    node site/checker/build.mjs

The preview build uses a sample registry built into the page (keys from fixed
public seeds).

## Site stats (off by default)

`STATS=1 node site/build.mjs` adds `assets/stats.js` to every page. It sends
three events to `/api/e` (`functions/api/e.js`), which forwards them to
PostHog: page views (path and referrer host only), `checker_run` (the verdict
and how the message arrived, never the message) and `waitlist_signup` (the
interest boxes, never the email). No cookies, no storage, no PostHog script on
the page. Do Not Track and Global Privacy Control turn it off in the browser
and again in the function. The visitor IP is never forwarded; a daily HMAC id
counts visitors and can't be joined across days. Without the `STATS_SALT`
secret the function answers 204 and sends nothing.

## Phone and click checks

Serve `dist/` on port 8765 (`cd site/dist && python3 -m http.server 8765`), then:

```sh
P=$(cd site/dist && find . -name "*.html" | sed 's|^\./||' | paste -sd,)
NODE_PATH=$(npm root -g) node site/qa/mobile-check.cjs "$P" 360,375,390,430,768 "" /tmp/mobile.json
NODE_PATH=$(npm root -g) node site/qa/click-check.cjs
```

Every page must fit a 360 px screen with no sideways scroll, in light and dark.
