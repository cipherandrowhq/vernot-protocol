// Message scoring is priced on both sites but not built in VERNOT Cloud yet (Louis, 11 Dec 2026: hide it until it exists).
// SCORING=1 shows it again. Hiding works on the rendered page, in English and in every translation, using hooks that
// translations keep (section id, details id, the calculator checkbox, tip tokens), so no translation goes stale.
import { hideScoringLang } from "./scoring-lang.mjs";
export const SCORING = process.env.SCORING === "1";

// Before tips are rendered: drop the blocks that describe or sell scoring.
export function hideScoring(s) {
  if (SCORING || !s) return s;
  return s
    .replace(/<section class="band" id="scoring">[\s\S]*?<\/section>\s*/g, "")
    .replace(/<details id="message-scoring">[\s\S]*?<\/details>/g, "")
    .replace(/<li>(?:(?!<\/?li>)[\s\S])*?__TIP:scoring__<\/li>/g, "")
    .replace(/<p[^>]*><label class="check"><input type="checkbox" id="calc-scoring">[\s\S]*?<\/p>\n?/g, "")
    .replace(/\s*<a [^>]*href="[^"]*#(?:message-)?scoring"[^>]*>[\s\S]*?<\/a>\.?/g, "")
    .replace(/__(?:TIP|MORE):scoring__/g, "");
}

// After rendering: English passing mentions in lists of what VERNOT Cloud does.
const PHRASES = [
  [/, and optional message scoring/g, ""],
  [/ and optional message scoring/g, ""],
  [/, the hosted revocation feed and message scoring/g, " and the hosted revocation feed"],
  [/, optional message scoring(?=[.<"\n])/g, ""],
  [/, message scoring(?=[ ]?[|"<,.\n])/g, ""],
  [/ and message scoring cannot/g, " cannot"],
  [/Content rules and message scoring cannot/g, "Content rules cannot"],
  [/content rules or message scoring/g, "content rules"],
  [/content rules or scoring/g, "content rules"],
  [/; content scored(?=<|$)/gm, ""], // also the .md copies and llms-full.txt, where no tag follows
  [/ a month before scoring,/g, " a month,"], // the Enterprise hint in the pricing calculator (draft PR 457)
  [/<li>Flags on suspicious instructions in gathered content<\/li>/g, ""], // Fraud and AML "what you can show": that flag is message scoring
  [/^- Flags on suspicious instructions in gathered content\n/gm, ""],
  [/; content scored(?= - |\n|$)/g, ""],
  [/, and message scoring flags injected instructions in content pulled from outside sources/g, ""],
];
export function hideScoringText(s, path = "") {
  if (SCORING || !s) return s;
  for (const [re, to] of PHRASES) s = s.replace(re, to);
  return hideScoringLang(s, path);
}

// FAQ lists ([question, answer, anchor?] or { id, ... }): drop the scoring question.
export function hideFaq(items) {
  if (SCORING || !Array.isArray(items)) return items;
  return items.filter(x => Array.isArray(x) ? x[2] !== "message-scoring" && !/#(?:message-)?scoring"/.test(x[1] || "") : x?.id !== "message-scoring");
}
