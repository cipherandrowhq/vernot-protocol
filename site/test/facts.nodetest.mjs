// node --test test/facts.nodetest.mjs (after node build.mjs): facts the copy must keep in step with sources.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
// Strips tags until none are left (one pass can leave a tag made by joined pieces).
const stripTags = s => { for (let p; p !== s;) { p = s; s = s.replace(/<[^>]+>/g, ""); } return s; };

const dist = new URL("../dist/", import.meta.url);
const pages = [...readdirSync(dist).filter(f => f.endsWith(".html")), ...readdirSync(new URL("blog/", dist)).filter(f => f.endsWith(".html")).map(f => "blog/" + f)];
const html = Object.fromEntries(pages.map(p => [p, readFileSync(new URL(p, dist), "utf8")]));
const text = p => html[p].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("IR 8547 is cited as the final report, not the 2024 draft", () => {
  for (const [p, h] of Object.entries(html)) {
    assert.ok(!h.includes("pubs/ir/8547/ipd"), `${p} links the IR 8547 draft`);
    assert.ok(!/draft (plan|transition guidance) \(?<?[^)]*IR 8547/i.test(text(p)), `${p} calls IR 8547 a draft`);
  }
});

test("the hosted log is not promised for launch day (VERNOT Cloud is waitlist only)", () => {
  for (const p of pages) assert.ok(!/hosted (log|one)[^.]{0,30}opens at launch/i.test(text(p)), `${p}`);
});

test("the VERNOT-N post quotes the sizes in format-side.json", () => {
  const side = JSON.parse(readFileSync(new URL("../content/data/format-side.json", import.meta.url), "utf8"));
  const size = n => side.formats.find(f => f.name === n).bytes;
  const t = text("blog/vernot-n-smaller-agent-messages.html");
  assert.match(t, new RegExp(`pretty JSON it is ${size("JSON (pretty)")} bytes, minified ${size("JSON (minified)")}, as VERNOT-N ${size("VERNOT-N")}`));
});

test("the format comparison measures TOON for size and tokens from format-bench.json, with no speed chart", () => {
  const R = JSON.parse(readFileSync(new URL("../content/data/format-bench.json", import.meta.url), "utf8"));
  assert.ok(R.formats.includes("TOON"));
  for (const m of R.messages) {
    assert.equal(m.round_trip.TOON, true, `${m.key} TOON round trip`);
    assert.ok(m.encode_us.TOON > 0 && m.decode_us.TOON > 0 && m.tokens_o200k.TOON > 0, m.key);
  }
  const t = text("format-comparison.html");
  // John, 10 Dec 2026: the speed comparison between formats comes off the sites.
  assert.doesNotMatch(t, /How fast is each format|Is VERNOT-N always slower|µs/);
});

test("the home page shows a real VERNOT-N message first, with compare buttons and charts", () => {
  const side = JSON.parse(readFileSync(new URL("../content/data/format-side.json", import.meta.url), "utf8"));
  const h = html["index.html"];
  assert.match(h, /id="see-it"/);
  assert.match(h, /data-fmt="n" aria-pressed="true"/, "VERNOT-N is the default");
  for (const id of ["nq", "j", "json", "toon", "pb", "cbor", "mp"]) assert.match(h, new RegExp(`data-fmt="${id}"`));
  for (const c of ["size", "signed"]) assert.match(h, new RegExp(`data-chart="${c}"`));
  assert.doesNotMatch(h, /data-chart="speed"|data-show="speed"/, "no format speed chart on the home page");
  const nPanel = h.slice(h.indexOf('data-panel="n"'), h.indexOf('data-panel="nq"'));
  const shown = nPanel.match(/<pre class="mx-hex mx-ann"[^>]*><code>([\s\S]*?)<\/code><\/pre>/)[1];
  const shownBytes = stripTags(shown).replace(/\s+/g, "");
  assert.equal(shownBytes, side.formats.find(f => f.name === "VERNOT-N").full, "VERNOT-N bytes shown are the measured bytes");
});

test("examples by industry come from the signed and tampered run, one per industry Jack listed", () => {
  const D = JSON.parse(readFileSync(new URL("../content/data/industry-examples.json", import.meta.url), "utf8"));
  // insurance, legal and supply-chain feed the Cloud site's industry pages only.
  const shown = ["finance", "freight", "healthcare", "defense", "crypto", "robotics"];
  assert.deepEqual(D.examples.map(e => e.key), ["finance", "freight", "healthcare", "defense", "crypto", "insurance", "legal", "supply-chain", "robotics"]);
  const t = text("industries.html");
  for (const e of D.examples) {
    assert.ok(e.verified && e.n_round_trip && e.tampered === "bad_signature" && e.wrong_recipient === "recipient_mismatch", e.key);
    if (shown.includes(e.key)) assert.ok(t.includes(e.nq_bytes.toLocaleString("en-US") + " B"), `${e.key} signed size shown`);
  }
  assert.match(t, /not for classified or national security systems/);
  assert.match(t, /does not make a system HIPAA compliant/);
  assert.match(t, /does not replace the chain.s own signatures/);
});

test("ML-DSA levels post quotes the sizes and timings in ml-dsa-levels.json and says 65/87 keys are optional, as the SDK has them", () => {
  const data = JSON.parse(readFileSync(new URL("../content/data/ml-dsa-levels.json", import.meta.url), "utf8"));
  const t = text("blog/ml-dsa-44-vs-65-vs-87.html");
  for (const r of data.rows) {
    assert.ok(t.includes(r.signature.toLocaleString("en-US") + " B"), `${r.name} signature`);
    assert.ok(t.includes(r.signMs.toFixed(1) + " ms"), `${r.name} sign time`);
  }
  const levels = readFileSync(new URL("../../src/vernot/mlDsaLevels.ts", import.meta.url), "utf8");
  assert.match(levels, /HIGHER_ML_DSA[^=]*= \["ML-DSA-65", "ML-DSA-87"\]/, "the SDK has both optional levels");
  assert.match(t, /ML-DSA-44 by default\. ML-DSA-65 and ML-DSA-87 keys are optional in the SDKs\./);
  assert.ok(!/planned but not built/.test(t), "stale: both levels are in the published SDK");
  assert.ok(!/VERNOT (supports|signs with) ML-DSA-(65|87)/.test(t));
});

test("post-quantum JWT post states RFC 9964's alg values, AKP, seed and empty context", () => {
  const t = text("blog/post-quantum-jwt-ml-dsa.html");
  for (const s of ["RFC 9964", "ML-DSA-44", "AKP", "32-byte seed", "-48, -49 and -50"]) assert.ok(t.includes(s), s);
  assert.match(t, /context to the empty string|Always empty/);
});

test("industry posts: built, dated facts present, no CNSA/FIPS/admissibility overclaims", () => {
  const slugs = ["ai-generated-evidence-in-court", "aba-formal-opinion-512-ai-review-record", "ai-agents-insurance-claims-naic-bulletin", "supply-chain-ai-agents-purchase-orders", "ai-agents-defense-contractors-post-quantum"];
  for (const s of slugs) {
    const t = text(`blog/${s}.html`);
    assert.ok(!/—/.test(t), `${s}: em dash`);
    assert.ok(!/(?<!not )immutable|tamper-proof|must have/i.test(t), `${s}: wording`);
    assert.ok(!/(VERNOT|it) (meets|is compliant with|complies with) CNSA|FIPS[ -]validated (VERNOT|module)/i.test(t.replace(/does not meet CNSA 2\.0|No FIPS 140-3 validated module|no FIPS 140-3 validated module/g, "")), `${s}: CNSA/FIPS`);
    assert.match(t, /Nothing here is legal advice/);
  }
  assert.match(text("blog/ai-generated-evidence-in-court.html"), /not law/);
  assert.match(text("blog/ai-generated-evidence-in-court.html"), /Admissibility is for the court/);
  assert.match(text("blog/ai-agents-defense-contractors-post-quantum.html"), /does not meet CNSA 2\.0/);
  assert.match(text("blog/aba-formal-opinion-512-ai-review-record.html"), /does not prove the lawyer read the draft/);
});

test("ML-DSA Node post targets 'ML-DSA JavaScript' and answers the TypeScript/browser question", () => {
  assert.match(html["blog/sign-ai-agent-messages-ml-dsa.html"], /<title>ML-DSA in JavaScript and TypeScript/);
  assert.match(text("blog/sign-ai-agent-messages-ml-dsa.html"), /Does it work in TypeScript and in the browser\?/);
});

test("EU AI Act post gives the Digital Omnibus dates for the high risk duties", () => {
  const t = text("blog/eu-ai-act-logging-agent-receipts.html");
  assert.match(t, /2026\/1744/);
  assert.match(t, /2 December 2027/);
  assert.match(t, /2 August 2028/);
});

test("A2A post targets A2A security and says Agent Cards can be signed but messages are not", () => {
  const t = text("blog/sign-a2a-agent-messages.html");
  assert.match(html["blog/sign-a2a-agent-messages.html"], /<title>[^<]*A2A protocol security/);
  assert.match(t, /Is the A2A protocol secure\?/);
});
