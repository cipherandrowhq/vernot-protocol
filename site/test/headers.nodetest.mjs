// node --test test/headers.nodetest.mjs (after node build.mjs): the built _headers sends CSP and HSTS,
// and the CSP allows exactly what the built pages load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const walk = d => readdirSync(d).flatMap(f => statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]);
const html = walk(dist).filter(f => f.endsWith(".html")).map(f => [f.slice(dist.length), readFileSync(f, "utf8")]);
const headers = readFileSync(join(dist, "_headers"), "utf8");
const csp = (headers.match(/^\s*Content-Security-Policy: (.+)$/m) || [])[1] || "";
const dir = name => (csp.split(";").map(s => s.trim().split(/\s+/)).find(([n]) => n === name) || []).slice(1);

test("every page gets HSTS, CSP and the other security headers", () => {
  assert.match(headers, /^\/\*$/m);
  assert.match(headers, /Strict-Transport-Security: max-age=31536000/);
  assert.ok(csp, "no Content-Security-Policy");
  for (const h of ["X-Content-Type-Options: nosniff", "Referrer-Policy: strict-origin-when-cross-origin", "X-Frame-Options: DENY"]) assert.ok(headers.includes(h), h);
  for (const d of ["default-src", "script-src", "object-src", "base-uri", "frame-ancestors", "form-action"]) assert.ok(dir(d).length, `missing ${d}`);
  assert.deepEqual(dir("frame-ancestors"), ["'none'"]);
  assert.deepEqual(dir("object-src"), ["'none'"]);
});

test("scripts: no unsafe-inline or unsafe-eval, and every inline script is allowed by hash", () => {
  const src = dir("script-src");
  assert.ok(!src.includes("'unsafe-inline'") && !src.includes("'unsafe-eval'"), src.join(" "));
  for (const [f, t] of html) {
    for (const m of t.matchAll(/<script(?![^>]*\bsrc=)(?![^>]*type="application\/(?:ld\+)?json")[^>]*>([\s\S]*?)<\/script>/g)) {
      const h = `'sha256-${createHash("sha256").update(m[1]).digest("base64")}'`;
      assert.ok(src.includes(h), `${f}: inline script not in script-src (${m[1].slice(0, 60)})`);
    }
    assert.ok(!/\son[a-z]+=["']/i.test(t), `${f}: inline event handler is blocked by CSP`);
    for (const m of t.matchAll(/<script[^>]*\bsrc="(https?:\/\/[^/"]+)/g)) assert.ok(src.includes(m[1]), `${f}: ${m[1]} not in script-src`);
  }
});

test("styles and fonts the pages load are allowed", () => {
  for (const [f, t] of html) {
    for (const m of t.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="(https?:\/\/[^/"]+)/g)) assert.ok(dir("style-src").includes(m[1]), `${f}: ${m[1]} not in style-src`);
  }
});

test("fonts are self-hosted: no page or CSP directive reaches Google", () => {
  assert.deepEqual(dir("font-src"), ["'self'"]);
  assert.ok(!/googleapis|gstatic/.test(headers), "_headers still allows Google Fonts");
  for (const [f, t] of html) assert.ok(!/fonts\.(googleapis|gstatic)\.com/.test(t), `${f}: loads Google Fonts`);
});

test("Paddle checkout origins are allowed on /account/ only, and the strict CSP stays on every other page", () => {
  const blocks = headers.split(/\n(?=\S)/);
  const accountBlock = blocks.find(b => b.startsWith("/account/*"));
  assert.ok(accountBlock, "no /account/* block");
  assert.match(accountBlock, /^\s*! Content-Security-Policy$/m, "must detach the inherited CSP");
  const acct = (accountBlock.match(/^\s*Content-Security-Policy: (.+)$/m) || [])[1] || "";
  const adir = name => (acct.split(";").map(s => s.trim().split(/\s+/)).find(([n]) => n === name) || []).slice(1);
  assert.ok(adir("script-src").includes("https://cdn.paddle.com"), "script-src");
  for (const [f, t] of html.filter(([f]) => f.startsWith("account/"))) for (const m of t.matchAll(/<script(?![^>]*\bsrc=)(?![^>]*type="application\/(?:ld\+)?json")[^>]*>([\s\S]*?)<\/script>/g))
    assert.ok(adir("script-src").includes(`'sha256-${createHash("sha256").update(m[1]).digest("base64")}'`), `${f}: inline script not in the /account/ script-src`);
  assert.ok(adir("frame-src").includes("https://buy.paddle.com"), "frame-src");
  assert.ok(adir("connect-src").includes("https://checkout-service.paddle.com"), "connect-src");
  assert.ok(adir("script-src").includes("'self'") && !adir("script-src").includes("'unsafe-inline'"), "still strict");
  assert.deepEqual(adir("frame-ancestors"), ["'none'"]);
  // the global CSP never mentions Paddle
  assert.ok(!/paddle/i.test(csp), "global CSP must not allow Paddle");
});

// The open repo has no calendar pages.
const CALL = existsSync(new URL("../content/call.mjs", import.meta.url));
test("the booking calendars may be framed on their own pages only", { skip: !CALL }, () => {
  const blocks = headers.split(/\n(?=\S)/).filter(b => /leadconnectorhq/.test(b));
  assert.deepEqual(blocks.map(b => b.split("\n")[0]), ["/call-with-louis", "/call-with-louis.html", "/startup-call", "/startup-call.html"]);
  for (const b of blocks) {
    assert.match(b, /^\s*! Content-Security-Policy$/m, "must detach the inherited CSP");
    assert.match(b, /frame-src https:\/\/api\.leadconnectorhq\.com;/);
    assert.doesNotMatch(b.match(/script-src[^;]*/)[0], /https:/, "no script from another site");
  }
  for (const [f, calendar] of [["call-with-louis.html", "vernot-call"], ["startup-call.html", "vernot-startup-call"]]) {
    const page = html.find(([n]) => n === f)[1];
    assert.ok(page.includes(`src="https://api.leadconnectorhq.com/widget/bookings/${calendar}"`), `${f} shows its own calendar`);
    assert.match(page, /<header class="bare-head">/);
    assert.match(page, /id="call-done" hidden>/, "the confirmation waits for the calendar's booked message");
    assert.match(page, /id="call-next" hidden>/);
    assert.doesNotMatch(page, /class="(site-head|foot foot-a)"/, "one job: no menu, search or link columns");
  }
  const john = html.find(([f]) => f === "call-with-john.html")[1];
  assert.match(john, /<h2>Booking opens soon<\/h2>/);
  assert.doesNotMatch(john, /leadconnectorhq|<iframe|assets\/call\.js/, "nobody can book John until his own calendar is connected");
  for (const f of ["search.json", "help-index.json", "llms.txt", "llms-full.txt", "sitemap.xml"]) assert.ok(!readFileSync(join(dist, f), "utf8").includes("call-with-john"), `${f} does not list John's page yet`);
});

// Cloudflare drops a _headers line over 2,000 characters, and refuses the deploy on a Worker.
test("every line of _headers fits Cloudflare's limit", () => {
  assert.deepEqual(headers.split("\n").filter(l => l.length > 2000).map(l => `${l.length}: ${l.slice(0, 60)}`), []);
});
