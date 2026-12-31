// node --test test/jwt-sample.nodetest.mjs: the JWT post's sample says false to a cut signature. It must not throw.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

test("the ML-DSA JWT sample refuses a cut signature", async () => {
  const code = new URL("../content/code/", import.meta.url), copy = new URL(`_jwt-sample-${process.pid}.mjs`, code);
  writeFileSync(copy, readFileSync(new URL("jws-ml-dsa.mjs", code), "utf8") + "\nexport { sign, verify, jwk };\n");
  try {
    const { sign, verify, jwk } = await import(copy), jws = sign({ sub: "agent:billing" });
    assert.equal(verify(jws, jwk), true);
    assert.equal(verify(jws.slice(0, -8), jwk), false);
  } finally { rmSync(copy); }
});
