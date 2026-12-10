// security.txt (RFC 9116) names the disclosure policy, not only the contact.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const txt = readFileSync(new URL("../dist/.well-known/security.txt", import.meta.url), "utf8");

test("security.txt carries Contact, Expires and a Policy link to the security page", () => {
  assert.match(txt, /^Contact: mailto:\S+@\S+$/m);
  assert.match(txt, /^Expires: \d{4}-\d{2}-\d{2}T00:00:00Z$/m);
  assert.match(txt, /^Policy: https?:\/\/\S+\/security\.html$/m);
});
