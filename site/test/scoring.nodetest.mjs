// node --test test/scoring.nodetest.mjs
// Message scoring is not built yet, so both sites hide it unless SCORING=1 (Louis, 11 Dec 2026).
import test from "node:test";
import assert from "node:assert/strict";
import { SCORING, hideScoring, hideScoringText, hideFaq } from "../lib/scoring.mjs";
import { FAQ } from "../content/faq.mjs";

test("scoring is hidden by default", () => {
  assert.equal(SCORING, process.env.SCORING === "1");
  if (SCORING) return;
  const page = `<ul><li>Stamps__TIP:stamp__</li><li>Nachrichtenbewertung, +$0.50 pro 1,000__TIP:scoring__</li></ul>
<section class="band" id="scoring"><div>Message scoring $0.50</div></section>
<p style="margin:14px 0 0"><label class="check"><input type="checkbox" id="calc-scoring"> Add message scoring</label> __MORE:scoring__</p>
<div class="faq"><details id="stamp"><summary>Stamp</summary></details><details id="message-scoring"><summary>What is message scoring?</summary></details></div>`;
  const out = hideScoring(page);
  assert.doesNotMatch(out, /scoring|Nachrichtenbewertung|\$0\.50/i);
  assert.match(out, /__TIP:stamp__/);
  assert.match(out, /<details id="stamp">/);
  assert.equal(hideScoringText("A registry, a receipt log kept at least 7 years, and optional message scoring. Run by us."), "A registry, a receipt log kept at least 7 years. Run by us.");
  assert.equal(hideScoringText("- **Enrichment agent adds context**Bound to the alert; content scored\n- next"), "- **Enrichment agent adds context**Bound to the alert\n- next", "markdown and llms-full.txt copies");
  assert.equal(hideScoringText("Bound to the alert; content scored</p>"), "Bound to the alert</p>");
  assert.equal(hideScoringText('costs less: <b id="calc-ent-cost"></b> a month before scoring, with keys in KMS'), 'costs less: <b id="calc-ent-cost"></b> a month, with keys in KMS');
  assert.equal(hideScoringText("<ul><li>A</li><li>Flags on suspicious instructions in gathered content</li><li>B</li></ul>"), "<ul><li>A</li><li>B</li></ul>");
  assert.equal(hideScoringText("- A\n- Flags on suspicious instructions in gathered content\n- B\n"), "- A\n- B\n");
  assert.deepEqual(hideFaq([["Q", "A", "stamp"], ["What is message scoring?", "B", "message-scoring"]]).map(x => x[2]), ["stamp"]);
  assert.ok(!FAQ.some(f => f.id === "message-scoring"), "vernot.dev FAQ drops the scoring question");
});
