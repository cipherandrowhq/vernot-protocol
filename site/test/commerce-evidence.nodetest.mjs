// The UCP and ACP spec pages and schemas are at the addresses the code puts in a shop's profile, with the headers UCP asks for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = p => fileURLToPath(new URL(p, import.meta.url));
const dist = at("../dist/");
const headers = existsSync(dist + "_headers") ? readFileSync(dist + "_headers", "utf8") : "";
const rule = path => headers.split(/\n(?=\S)/).find(b => b.split("\n")[0] === path) || "";

for (const p of ["ucp", "acp"]) {
  const spec = `/${p}/commerce-evidence`, schema = `/${p}/schemas/commerce_evidence.json`;
  test(`${p}: the page and schema are built at the addresses in the code`, { skip: !headers && "build the site first" }, () => {
    const code = at(`../../src/vernot/commerce/${p}.ts`);
    if (existsSync(code)) {
      const src = readFileSync(code, "utf8");
      assert.ok(src.includes(`\${VERNOT_DOMAIN}${spec}\``) && src.includes(`\${VERNOT_DOMAIN}${schema}\``), "addresses in the code moved");
    }
    assert.match(readFileSync(`${dist}${spec.slice(1)}.html`, "utf8"), /<html/);
    assert.equal(JSON.parse(readFileSync(dist + schema.slice(1), "utf8")).$id, `https://vernot.dev${schema}`);
    assert.ok(!readFileSync(dist + "_redirects", "utf8").includes(`/${p}/`), "UCP platforms do not follow redirects");
  });
  test(`${p}: both can be cached for at least 60 seconds`, { skip: !headers && "build the site first" }, () => {
    for (const path of [spec, schema]) {
      const m = /^ {2}Cache-Control: public, max-age=(\d+)$/m.exec(rule(path));
      assert.ok(m && Number(m[1]) >= 60, path);
    }
    assert.match(rule(schema), /Content-Type: application\/schema\+json/);
  });
}
