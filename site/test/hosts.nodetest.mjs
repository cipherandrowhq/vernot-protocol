// node --test test/hosts.nodetest.mjs: a build with other addresses keeps its translations and points them at itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const run = (env, code) => execFileSync(process.execPath, ["--input-type=module", "-e",
  `const { liveText, hereText } = await import(${JSON.stringify(fileURLToPath(new URL("../i18n/hosts.mjs", import.meta.url)))});${code}`],
  { env: { ...process.env, PORTAL_URL: "", CLOUD_URL: "", PROTOCOL_URL: "", API_URL: "", ...env }, encoding: "utf8" });
const staging = { PORTAL_URL: "https://staging.vernot.dev/account", PROTOCOL_URL: "https://staging.vernot.dev" };

test("the live addresses are put back, the dashboard's before the site's, and bare host names too", () => {
  assert.equal(run(staging, `process.stdout.write(liveText('<a href="https://staging.vernot.dev/account/">x</a> <a href="https://staging.vernot.dev/">staging.vernot.dev</a>'))`),
    '<a href="https://dash.vernot.dev/account/">x</a> <a href="https://vernot.dev/">vernot.dev</a>');
});

test("a translation gets this build's address only where the English has it", () => {
  const code = `process.stdout.write(hereText({ body: 'Los <a href="https://dash.vernot.dev/account/">x</a>. https://vernot.dev/ext/a' }, { body: 'Go <a href="https://staging.vernot.dev/account/">x</a>. https://vernot.dev/ext/a' }).body)`;
  assert.equal(run(staging, code), 'Los <a href="https://staging.vernot.dev/account/">x</a>. https://vernot.dev/ext/a');
  assert.match(run({}, code), /dash\.vernot\.dev/);
});

test("a site that answers its API at its own address: the API's address is put back where it is the API's", () => {
  const cloud = { CLOUD_URL: "https://staging.cipherandrow.com", API_URL: "https://staging.cipherandrow.com" };
  const code = `process.stdout.write(liveText(JSON.stringify('<a href="https://staging.cipherandrow.com/faq">x</a><p data-api="https://staging.cipherandrow.com"></p>GET https://staging.cipherandrow.com/api/vernot/registry')))`;
  assert.equal(JSON.parse(run(cloud, code)), '<a href="https://cipherandrow.com/faq">x</a><p data-api="https://api.vernot.dev"></p>GET https://api.vernot.dev/api/vernot/registry');
});
