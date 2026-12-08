// A skip link parked at a negative left widens right-to-left pages (ar, he) to ~1,400 px on phones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../assets/style.css", import.meta.url), "utf8");
test("skip link is hidden without a negative left", () => {
  const rule = css.match(/^\.skip\{[^}]*\}/m)?.[0] ?? "";
  assert.ok(rule, "no .skip rule");
  assert.doesNotMatch(rule, /left:-/);
});
