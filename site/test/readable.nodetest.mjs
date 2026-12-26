import test from "node:test";
import assert from "node:assert/strict";
import { keepCodeAddresses, keepNames, labelTables, splitParagraph, splitLongParagraphs } from "../lib/readable.mjs";

const sentence = "The agent signs each message before it leaves and the partner checks it on arrival. ";
const long = sentence.repeat(8).trim();

test("an example address inside code is kept from Cloudflare's rewriting, once", () => {
  const html = '<p>Use <code>spiffe:ops@acme.example</code></p><pre><code>to: "a@b.co"</code></pre><a href="mailto:x@y.com">x@y.com</a><code>npm i</code>';
  const out = keepCodeAddresses(html);
  assert.equal(out.match(/<!--email_off-->/g).length, 2);
  assert.match(out, /<!--email_off--><pre><code>to: "a@b\.co"<\/code><\/pre><!--\/email_off-->/);
  assert.match(out, /<code>npm i<\/code>$/);
  assert.equal(keepCodeAddresses(out), out);
  const script = '<script>const x = "<code>a@b.co</code>"</script>';
  assert.equal(keepCodeAddresses(script), script);
});

test("a long paragraph splits at sentence ends and keeps every word", () => {
  const parts = splitParagraph(long);
  assert.ok(parts.length >= 2);
  assert.equal(parts.join(" "), long);
  for (const p of parts) assert.match(p, /\.$/);
});

test("a short paragraph is left alone", () => assert.deepEqual(splitParagraph("One. Two."), ["One. Two."]));

test("a cut never falls inside a tag, or after an abbreviation or a version", () => {
  const linked = `<b>${long}</b>`;
  assert.deepEqual(splitParagraph(linked), [linked]);
  const abbr = `${"word ".repeat(40)}e.g. Node ${"word ".repeat(40)}end.`;
  assert.deepEqual(splitParagraph(abbr), [abbr]);
});

test("a cut never falls inside a name that starts with a dot, before a closing quote, or in EE. UU.", () => {
  const cut = (text, lang) => splitParagraph(text, lang).join("|");
  const fill = "word ".repeat(33);
  assert.doesNotMatch(cut(`${fill}for Java, Go, .NET and other languages ${fill}end.`), /\.\|/);
  assert.doesNotMatch(cut(`${fill}la police « CG-2207. » Un expert ${fill}fin.`, "fr"), /\|\s*»/);
  assert.doesNotMatch(cut(`${fill}gobierno de EE. UU.: intercambio ${fill}fin.`, "es"), /EE\.\s*\|/);
  assert.doesNotMatch(cut(`${fill}the limit (an operator token. Default 100) applies here. ${fill}end.`), /token\.\s*\|/);
  const icon = `Read <span><svg><path d="M0"/></svg></span> this. ${long}`;
  assert.ok(splitParagraph(icon).length >= 2, "an icon does not stop later cuts");
});

test("Japanese splits without spaces", () => {
  const ja = "エージェントは送信前にすべてのメッセージに署名し、相手はそれを受信時に確認します。".repeat(10);
  const parts = splitParagraph(ja, "ja");
  assert.ok(parts.length >= 2);
  assert.equal(parts.join(""), ja);
});

test("contracts, the spec and code are left as written", () => {
  const html = `<p>${long}</p>`;
  for (const p of ["vernot-terms.html", "de/legal.html", "spec.html", "startups-terms.html"]) assert.equal(splitLongParagraphs(html, p), html);
  assert.equal(splitLongParagraphs(`<pre>${html}</pre>`, "a.html"), `<pre>${html}</pre>`);
  assert.ok(splitLongParagraphs(html, "a.html").match(/<p>/g).length >= 2);
});

test("a wide table names each cell's column for phones; two columns and named tables stay as they are", () => {
  const t = '<table><thead><tr><th>Code</th><th>HTTP</th><th>Next "step"</th></tr></thead><tbody><tr id="a"><td><code>x</code></td><td>400</td><td>Fix it</td></tr></tbody></table>';
  const out = labelTables(t);
  assert.match(out, /^<table class="rows">/);
  assert.match(out, /<tr id="a"><td><code>x<\/code><\/td><td data-l="HTTP"><div>400<\/div><\/td><td data-l="Next &quot;step&quot;"><div>Fix it<\/div><\/td><\/tr>/);
  assert.equal(labelTables(out), out);
  const two = "<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>";
  assert.equal(labelTables(two), two);
  assert.equal(labelTables(t.replace("<table>", '<table class="stack">')), out);
  const named = t.replace("<table>", '<table class="stack cmp-map">');
  assert.equal(labelTables(named), named);
  const bare = "<table><tr><th>A</th><th>B</th><th>C</th></tr><tr><th>1</th><td>2</td><td>3</td></tr></table>";
  assert.match(labelTables(bare), /<tr class="row-head"><th>A<\/th>/);
});

test("algorithm names stay on one line in headings only", () => {
  assert.equal(keepNames("<h1>HMAC vs ML-DSA</h1><p>ML-DSA</p>"), '<h1>HMAC vs <span style="white-space:nowrap">ML-DSA</span></h1><p>ML-DSA</p>');
  assert.equal(keepNames('<h2 id="ML-DSA-44">Why <a href="/ML-DSA">it</a></h2>'), '<h2 id="ML-DSA-44">Why <a href="/ML-DSA">it</a></h2>');
});
