// node --test test/livekit.nodetest.mjs (after node build.mjs): what LiveKit asked for on 24 Dec 2026 stays on both pages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = f => readFileSync(fileURLToPath(new URL("../" + f, import.meta.url)), "utf8");
const text = html => html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const guide = read("dist/livekit.html"), post = read("dist/blog/livekit-agents-signed-tool-calls.html");

test("both pages link to LiveKit, its quickstart and each other, and keep the not endorsed note", () => {
  for (const html of [guide, post]) {
    for (const href of ["https://livekit.com", "https://docs.livekit.io/agents/start/voice-ai"]) assert.ok(html.includes(`href="${href}"`), href);
    assert.match(text(html), /LiveKit has not reviewed or endorsed it/);
  }
  assert.match(guide, /href="blog\/livekit-agents-signed-tool-calls\.html"/);
  assert.match(post, /href="\.\.\/livekit\.html"/);
});

test("both print the agent that the Python test runs", () => {
  const agent = read("content/code/livekit-agent.py").replace(/\s+/g, " ").trim();
  for (const html of [guide, post]) assert.ok(text(html).includes(agent));
});

test("both say the same about the deployed agent test", () => {
  const said = html => text(html).match(/A deployed agent worker is not tested yet|an agent deployed on LiveKit Cloud passed/)?.[0];
  assert.ok(said(guide));
  assert.equal(said(guide), said(post));
});
