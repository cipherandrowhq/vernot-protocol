// Phone-first helpers shared by pages that use the paper layout (assets/paper.css, assets/paper.js).
//
// fold(): a <details data-fold> that is OPEN in the HTML, so wide screens and no-JS readers see
// everything. paper.js closes it below 900px, so a phone reads headlines first and opens what it
// wants; on wider screens its summary is hidden and not a control. Links into it open it.
export const fold = (label, html, cls = "") => `<details class="fold${cls ? " " + cls : ""}" data-fold open><summary>${label}</summary>\n${html}\n</details>`;

// readMore(): the home page's "Read more". Closed at every width; `about` says what opens, for screen readers.
export const readMore = (about, html) => `<details class="fold" data-fold data-shut><summary>Read more<span class="sr">: ${about}</span></summary>\n${html}\n</details>`;

// phoneFolds(): markup-only folds applied at render time to English AND translated pages, using
// only text the page already has, so translations need no new strings and keep their fingerprint.
// - FAQ-style answers (faqBlock open): the question becomes a row, the answer opens on tap.
// - Industry examples: the JSON message folds behind its own type name.
export const phoneFolds = body => body
  .replace(/<section class="qa" id="([^"]+)">(<h3>[\s\S]*?<\/h3>)<div class="a">([\s\S]*?)<\/div><\/section>/g,
    (m, id, h3, a) => `<details class="qa rowf" id="${id}" data-fold open><summary>${h3}</summary><div class="a">${a}</div></details>`)
  .replace(/(<figure class="ind-msg"><figcaption><b>([^<]*)<\/b>[\s\S]*?<\/figcaption>)(<pre>[\s\S]*?<\/pre>)/g,
    (m, cap, type, pre) => `${cap}<details class="fold ind-code" data-fold open><summary><code>{ }</code> ${type}</summary>${pre}</details>`);
