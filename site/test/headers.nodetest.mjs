// node --test test/headers.nodetest.mjs (after node build.mjs): the built _headers sends CSP and HSTS,
// and the CSP allows exactly what the built pages load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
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
    for (const m of t.matchAll(/<script(?![^>]*\bsrc=)(?![^>]*type="application\/ld\+json")[^>]*>([\s\S]*?)<\/script>/g)) {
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
    if (t.includes("fonts.googleapis.com/css")) assert.ok(dir("font-src").includes("https://fonts.gstatic.com"), "font-src");
  }
});
