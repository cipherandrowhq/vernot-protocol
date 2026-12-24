// The LiveKit and Pipecat kits are on PyPI since vernot 0.6.0. No guide may say they are still to come.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

for (const [kit, file] of [["livekit", "posts-fw/livekit.mjs"], ["pipecat", "pipecat.mjs"]])
  test(`the ${kit} guide says the kit is on PyPI`, () => {
    const text = readFileSync(new URL(`../content/${file}`, import.meta.url), "utf8");
    assert.match(text, new RegExp(`vernot\\[${kit}\\]`));
    assert.doesNotMatch(text, /not on PyPI yet|This is coming in|the current release, does not have it/);
  });
