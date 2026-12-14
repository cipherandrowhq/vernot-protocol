// Phone-first helpers shared by pages that use the paper layout (assets/paper.css, assets/paper.js).
//
// fold(): a <details data-fold> that is OPEN in the HTML, so wide screens and no-JS readers see
// everything. paper.js closes it below 900px, so a phone reads headlines first and opens what it
// wants; on wider screens its summary is hidden and not a control. Links into it open it.
export const fold = (label, html, cls = "") => `<details class="fold${cls ? " " + cls : ""}" data-fold open><summary>${label}</summary>\n${html}\n</details>`;

// dotMatrix(): a phone-only yes / partly / no grid (hidden at 901px and up, where the full table
// shows). Decorative: aria-hidden, because the full table next to it carries the same facts.
// heads: column labels. rows: [name, [level...], highlight?] with level yes | part | no | unk.
const MARK = { yes: "✓", part: "<i></i>", no: "–", unk: "?" };
export const dotMatrix = (heads, rows, { vertical = false } = {}) => `<div class="dotm${vertical ? " dotm-v" : ""}" style="--dotm-cols:${heads.length}" aria-hidden="true"><span></span>${heads.map(h => `<span class="dotm-h"><span>${h}</span></span>`).join("")}
${rows.map(([name, levels, hl]) => `<b${hl ? ' class="hl"' : ""}>${name}</b>${levels.map(k => `<span class="dotm-${k}${hl ? " hl" : ""}">${MARK[k]}</span>`).join("")}`).join("\n")}</div>`;

// phoneFolds(): markup-only folds applied at render time to English AND translated pages, using
// only text the page already has, so translations need no new strings and keep their fingerprint.
// - FAQ-style answers (faqBlock open): the question becomes a row, the answer opens on tap.
// - Industry examples: the JSON message folds behind its own type name.
export const phoneFolds = body => body
  .replace(/<section class="qa" id="([^"]+)">(<h3>[\s\S]*?<\/h3>)<div class="a">([\s\S]*?)<\/div><\/section>/g,
    (m, id, h3, a) => `<details class="qa rowf" id="${id}" data-fold open><summary>${h3}</summary><div class="a">${a}</div></details>`)
  .replace(/(<figure class="ind-msg"><figcaption><b>([^<]*)<\/b>[\s\S]*?<\/figcaption>)(<pre>[\s\S]*?<\/pre>)/g,
    (m, cap, type, pre) => `${cap}<details class="fold ind-code" data-fold open><summary><code>{ }</code> ${type}</summary>${pre}</details>`);
