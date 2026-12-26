// Two small passes over finished pages, shared by both sites' builds.

// Cloudflare rewrites every address it finds in a page as "[email protected]", example addresses in code
// included, and a copied example then fails. These comments switch that off inside code.
const ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
export const keepCodeAddresses = html => html.replace(/<(script|style|textarea)\b[\s\S]*?<\/\1>|<!--email_off-->[\s\S]*?<!--\/email_off-->|<(pre|code)\b[\s\S]*?<\/\2>/g,
  (m, raw, code) => code && ADDRESS.test(m) ? `<!--email_off-->${m}<!--/email_off-->` : m);

// Contract and spec text is quoted by paragraph, so its paragraphs stay as written.
const AS_WRITTEN = /(?:^|\/)(?:[\w-]*terms|legal|privacy|dpa|sla|spec|security-packet)\.html$/;
const LONG = 70, TARGET = 50, SHORTEST = 18;
const segmenters = new Map();
const segmenter = (lang, granularity) => {
  const k = `${lang}|${granularity}`;
  if (!segmenters.has(k)) segmenters.set(k, new Intl.Segmenter(lang, { granularity }));
  return segmenters.get(k);
};
const words = (text, lang) => {
  if (!/^(ja|zh|th)/.test(lang)) return text.split(/\s+/).filter(Boolean).length;
  // These languages have no spaces between words, and run about 1.4 segments to an English word.
  return Math.round([...segmenter(lang, "word").segment(text)].filter(s => s.isWordLike).length / 1.4);
};
// A dot after one of these, a single letter or a number is not the end of a sentence.
const NOT_AN_END = /(?:^|[\s(])(?:\p{L}|\d+|EE|e\.g|i\.e|z\.B|u\.a|bzw|vs|etc|No|Nr|art|Art|approx|ca|Inc|Dr|Mr|Ms|St|p\.ej|p\.ex|т\.е|т\.д|напр|např|np|tj|örn|vb|bijv)\.$/u;

const openBrackets = s => (s.match(/[(（[]/g) || []).length - (s.match(/[)）\]]/g) || []).length;

// Splits one paragraph's HTML at sentence ends into pieces of about TARGET words. A cut never falls inside a tag.
export function splitParagraph(inner, lang = "en") {
  let text = "", depth = 0;
  const at = [];   // at[i] = [offset in inner, tag depth] of text[i]
  for (const m of inner.matchAll(/<!--[\s\S]*?-->|<(\/?)([a-z][\w-]*)[^>]*>|[\s\S]/gi)) {
    if (m[2]) { if (!/^(br|img|wbr|input)$/i.test(m[2]) && !m[0].endsWith("/>")) depth += m[1] ? -1 : 1; continue; }
    if (m[0].length > 1) continue;
    at.push([m.index, depth]); text += m[0];
  }
  const total = words(text, lang);
  if (total <= LONG) return [inner];
  const ends = [], spaced = !/^(ja|zh|th)/.test(lang);
  for (const s of segmenter(lang, "sentence").segment(text)) {
    const i = s.index;
    if (!i || at[i][1] || at[i - 1][1] || !/[.!?।。！？]["”»」)]?\s*$/.test(text.slice(0, i)) || NOT_AN_END.test(text.slice(0, i).trimEnd())) continue;
    // The segmenter also stops inside ".NET", and before a closing mark that French sets after a space.
    if ((spaced && !/\s$/.test(text.slice(0, i))) || /\s\.\s*$/.test(text.slice(0, i)) || /^\s*[»”’)\]」』]/.test(text.slice(i))) continue;
    if (openBrackets(text.slice(0, i)) > 0) continue;
    ends.push({ i, words: words(text.slice(0, i), lang) });
  }
  const cuts = [], parts = Math.max(2, Math.round(total / TARGET));
  for (let k = 1; k < parts; k++) {
    const want = total * k / parts, from = cuts.length ? cuts.at(-1).words : 0;
    const best = ends.filter(e => e.words - from >= SHORTEST && total - e.words >= SHORTEST)
      .sort((a, b) => Math.abs(a.words - want) - Math.abs(b.words - want))[0];
    if (best) cuts.push(best);
  }
  // The cut goes right after the space that ends the sentence, before any tag that opens the next one.
  const offs = cuts.map(c => at[c.i - 1][0] + 1);
  return [0, ...offs].map((o, n) => inner.slice(o, offs[n] ?? inner.length).trim());
}

const langOf = path => /^([a-z]{2}(?:-Han[st])?)\//.exec(path)?.[1] ?? "en";
export const splitLongParagraphs = (html, path = "", lang = langOf(path)) => AS_WRITTEN.test(path) ? html
  : html.replace(/<(script|style|pre|svg)\b[\s\S]*?<\/\1>|<p((?: class="small")?)>([\s\S]*?)<\/p>/g, (m, raw, attrs, inner) => {
    if (raw || inner.includes("<!--")) return m;
    const parts = splitParagraph(inner, lang);
    return parts.length < 2 ? m : parts.map(s => `<p${attrs}>${s}</p>`).join("\n");
  });

// A wide table hides its last columns on a phone. Each cell carries its column's name, so the stylesheet can
// turn every row into a short labelled list there. Tables styled by name (any other class) are left alone.
const plain = html => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().replace(/"/g, "&quot;");
const cellsOf = row => [...row.matchAll(/<(t[hd])\b([^>]*)>([\s\S]*?)<\/\1>/g)];
export const labelTables = html => html.replace(/<(script|style|pre)\b[\s\S]*?<\/\1>|<table( class="(?:hc-table|stack)")?>([\s\S]*?)<\/table>/g, (m, raw, cls, inner) => {
  if (raw || /<table|colspan|rowspan/.test(inner)) return m;
  inner = inner.replace(/ data-l="[^"]*"/g, "");
  const rows = [...inner.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)].map(r => r[0]);
  const head = cellsOf(rows[0] ?? "");
  if (rows.length < 2 || head.length < 3 || head.some(c => c[1] !== "th") || rows.some(r => cellsOf(r).length !== head.length)) return m;
  const names = head.map(c => plain(c[3]));
  let n = -1;
  const body = inner.replace(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/g, (row, attrs, cells) => {
    if (++n === 0) return /<thead/.test(inner) ? row : `<tr class="row-head"${attrs}>${cells}</tr>`;
    let k = -1;
    return `<tr${attrs}>${cells.replace(/<(t[hd])\b([^>]*)>([\s\S]*?)<\/\1>/g, (c, tag, a, v) =>
      ++k === 0 || !names[k] ? c : `<${tag}${a} data-l="${names[k]}"><div>${v}</div></${tag}>`)}</tr>`;
  });
  return `<table class="${cls?.includes("hc") ? "hc-table " : ""}rows">${body}</table>`;
});

// "ML-DSA" and "ML-KEM-768" stay on one line in a heading.
export const keepNames = html => html.replace(/<(h[1-3])\b([^>]*)>([\s\S]*?)<\/\1>/g, (m, tag, attrs, inner) =>
  /ML-(?:DSA|KEM)/.test(inner) && !/nowrap/.test(inner)
    ? `<${tag}${attrs}>${inner.replace(/(<[^>]+>)|\bML-(?:DSA|KEM)(?:-\d+)?/g, (x, t) => t ? x : `<span style="white-space:nowrap">${x}</span>`)}</${tag}>` : m);

export const readable = (html, path) => keepNames(labelTables(keepCodeAddresses(splitLongParagraphs(html, path))));
