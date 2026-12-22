# Translating the VERNOT blog

Languages: `langs.mjs`. One language = `i18n/<code>.mjs` (frame words, `ui`, same keys as `ui.mjs`)
plus one `i18n/<code>/<slug>.json` per translated post.

## Make or refresh a translation

1. `node i18n/source.mjs --stale <code>` lists posts missing or stale in that language.
   `--stale all` checks every language and fails if anything is stale; the unit tests workflow runs it with the live sites' flags.
2. `node i18n/source.mjs <slug>` prints the English (launch build, launch features on) as JSON,
   with `src`, its fingerprint.
3. Write `i18n/<code>/<slug>.json` with the same keys, translated, and `src` copied unchanged.
   Leave out `draft` (draft notes are never published).
4. `node build.mjs && node --test test/i18n.nodetest.mjs`.

A launch build leaves out any translation whose `src` no longer matches the English.

## Rules

- Translate `title`, `seoTitle`, `description`, `summary`, `tldr`, `body` and each `faq` pair.
- Keep every HTML tag and attribute exactly. Translate only the text between tags.
  `<pre>` blocks, `__CODE:…__` placeholders, `href` values and `<code>` contents stay byte for byte.
  Table cells' `data-l="…"` and `aria-label` values may be translated.
- Keep untranslated: VERNOT, VERNOT-J, VERNOT-N, VERNOT Cloud, Cipher & Row, ML-DSA(-44/65/87), ML-KEM,
  X-Wing, MCP, A2A, x402, NIST, FIPS numbers, RFC numbers, SHA-256, error codes, product and company
  names, law and standard names (give a local name in brackets only if one is official).
- Same meaning, no new claims, no dropped caveats. Every "not yet", "planned", "draft", "no outside
  audit", "does not prove" stays. Numbers, dates, prices and currencies stay as in English.
- "Tamper-evident", never "immutable" (a signature shows a change; it does not stop one).
  "Will need", not "must have". Non-repudiation means what the agent signed, nothing more.
- Plain, direct business writing for developers and security buyers. Formal address where the
  language has one (Sie, vous, usted, U, Вы, etc.). Use the term developers in that language really
  use; keep English tech terms (agent, prompt, API key, webhook) where locals keep them.
- SEO: `title`/`seoTitle`/`description` should read like what a local developer would search for.
  Keep `description` under about 160 characters.
- Dates in running text may use the language's own form ("6. Dezember 2026"). Numbers keep the
  English digits and separators, so measured figures match the code and charts.
- Quoted sample messages, UI strings and file headings that the text measures or points at
  ("Approved. Book the load at $2.41/mile.", "For agents") stay in English.

# Translating site pages (both sites)

Translated pages: vernot.dev `TRANSLATED_PAGES` in `source.mjs` (home, industries, use cases; docs
stay English) and every cipherandrow.com page except `legal.html`. One file per page:
`<site>/i18n/<code>/pages/<key>.json`, key = path without `.html`, `/` as `--`
(`industries/freight.html` -> `industries--freight.json`). Shared code: `i18n/pages.mjs`.

1. List: `node i18n/source.mjs --stale <code>` (vernot.dev, lines `page:<path>`) or
   `node ../cipherandrow/i18n/source.mjs --stale <code>` (run from `site/cipherandrow`).
2. English: `node i18n/source.mjs --page <path>` (same in `site/cipherandrow`), with `src`.
3. Write the JSON: same keys, translated, `src` copied unchanged. `crumbs` is a list of names;
   `faq` a list of [question, answer] pairs.
4. cipherandrow.com frame words: `site/cipherandrow/i18n/<code>.mjs` exporting
   `export default { ui: { ... } }` with the keys of `site/cipherandrow/i18n/ui.mjs`. Keep `<a>` tags
   and `__PROTOCOL__` / `__FREIGHT__` exactly.
5. Check: `node build.mjs && node --test test/i18n.nodetest.mjs` in each site folder.

Same rules as posts (above), plus: keep every `<script>`, `<svg>`, `id`, `name` and form attribute
exactly; `h1`/`h2`/`h3` counts must match; `__CRUMBS__`, `__FAQ__` and other `__X__` placeholders stay.
Button labels, placeholders and `aria-label` text are translated. Prices, plan quotas and dates stay
as in English; "Planned pricing", waitlist and "not yet" wording keeps its meaning exactly.
