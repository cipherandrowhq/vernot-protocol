// Plainer home page: the byte ruler becomes three plain answers, the comparison is with what a team has today, and a
// visitor who doesn't code has a way on from the first screen. Added at build time after live.mjs, so the 24 home
// translations stay valid. Words are in content/words/<lang>.json; a language with one missing keeps its old page.
import { SITE } from "./site.mjs";
import { words } from "./live.mjs";

const COLS = ["Your own logs", "A check in your code", "VERNOT, free", "With VERNOT Cloud"];
const ROWS = [
  ["Shows who sent it", "part", "part", "yes", "yes"],
  ["Shows if it was changed later", "no", "no", "yes", "yes"],
  ["The other company can check it", "no", "no", "yes", "yes"],
  ["Stops your agent's bad call before it goes out", "no", "yes", "no", "yes"],
  ["Holds it until a person says yes", "no", "part", "no", "yes"],
  ["An outside record of when", "no", "no", "no", "yes"],
];
const ANSWERS = [
  ["Who sent it?", "The agent signs with its own key. A repeat of the same message is refused."],
  ["What did it say?", "The exact words. Change one letter and the check fails."],
  ["Who allowed it?", "The person who gave the permission, and the limit they set, travel with the message."],
  ["Whose key is it?", "A signature proves the key. You learn whose it is from the company itself, its web domain or a registry."],
];
const T = {
  small: "No account needed. TypeScript and Python. Quantum safe ML-DSA signatures.",
  other: "Not a developer? Start here", ok: "Signed and checked in your browser in {ms} ms. Now change one character.", bad: "One character changed, so the check failed. It took {ms} ms.",
  dispute: "A signed message can answer for itself:",
  fast: "Or start from a working example, in about a minute:", jws: "Why not JWS? It can sign a message too, but you build the replay check and the record of who allowed it yourself. VERNOT has both built in, and it rides inside MCP and A2A.", full: "Compare with JWS, mTLS, MCP and A2A",
  yes: "Yes", part: "Partly", no: "No",
};
export const STRINGS = [...COLS, ...ROWS.map(r => r[0]), ...ANSWERS.flat(), ...Object.values(T)];

const cut = (body, from, to, make) => {
  const a = body.indexOf(from), b = a < 0 ? -1 : body.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`clear.mjs: the home page has no ${from}`);
  return body.slice(0, a) + make(body.slice(a, b)) + body.slice(b);
};
const table = t => {
  const mark = k => `<span class="cm-${k}" aria-hidden="true">${k === "part" ? "<i></i>" : ""}</span>`;
  return `<table class="cm cm-plain">
<thead><tr><td></td>${COLS.map((c, i) => `<th scope="col"${i > 1 ? ' class="us"' : ""}>${t(c)}</th>`).join("")}</tr></thead>
<tbody>${ROWS.map(([h, ...cells]) => `<tr><th scope="row">${t(h)}</th>${cells.map((k, i) => `<td${i > 1 ? ' class="us"' : ""}>${mark(k)}<span class="sr">${t(T[k])}</span></td>`).join("")}</tr>`).join("\n")}</tbody></table>
<p class="cm-key" aria-hidden="true">${["yes", "part", "no"].map(k => `<span>${mark(k)} ${t(T[k])}</span>`).join("")}</p>\n`;
};

export function withClear(body, lang = "en") {
  const own = lang === "en" ? null : words(lang), t = s => own?.[s] ?? s;
  if (lang !== "en" && !(own && STRINGS.every(s => own[s]))) return body;
  // Four buttons that all said "Read more" now say what is behind them (the words were there for screen readers).
  body = body.replace(/<summary>[^<]*<span class="sr">[^<\p{L}]*([^<]*)<\/span><\/summary>/gu, "<summary>$1</summary>");
  let b = cut(body, '<a class="btn ghost"', "</a>", () => `<a class="btn ghost" href="${SITE.cloud}/">${t(T.other)}`);
  // The first sentence line changes; the link to the source stays.
  b = b.replace(/(<\/p>\s*<p class="small">)[^<]*/, (m, a) => `${a}${t(T.small)} `);
  b = cut(b, '<span data-say="ok">', "</span>", () => `<span data-say="ok">${t(T.ok)}`);
  b = cut(b, '<span data-say="bad">', "</span>", () => `<span data-say="bad">${t(T.bad)}`);
  b = cut(b, '<section class="bk-ruler" id="bytes">', "</section>", s => {
    const at = s.indexOf('<p class="soft">'), more = s.indexOf("<details", at);
    if (at < 0 || more < 0) throw new Error("clear.mjs: the message section changed shape");
    return `${s.slice(0, at)}<p class="soft">${t(T.dispute)}</p>\n<div class="bk-legend bk-says">${ANSWERS.map(([q, a]) => `<div><b>${t(q)}</b><p>${t(a)}</p></div>`).join("")}</div>\n${s.slice(more)}`;
  });
  // The way on for a visitor who doesn't code is now in the first screen.
  b = b.replace(/(<\/ol>\s*)<p>[^<]*<a href="https:\/\/[^"]*">[^<]*<\/a>[^<]*<\/p>\s*/, "$1");
  b = cut(b, '<div class="actions"><a class="btn ghost" href="/agent-setup.html">', "</div>", s => `<p class="bk-fast">${t(T.fast)}</p>\n<pre><code>npx create-vernot-app my-agent</code></pre>\n${s}`);
  return cut(b, '<section class="bk-fit" id="fit">', "</section>", s => {
    const intro = s.match(/<p class="soft">[\s\S]*?<\/p>/)[0], at = s.indexOf(intro), more = s.indexOf("<details", at);
    // The line on MCP and A2A introduces the full table of formats, so it moves in with it.
    return `${s.slice(0, at)}${table(t)}${s.slice(more).replace(/<summary>[^<]*<\/summary>/, () => `<summary>${t(T.full)}</summary>\n<p class="soft">${t(T.jws)}</p>\n${intro}`)}`;
  });
}
