// "Set up with your agent" prompts: every agent gets one, they name real SDK exports and live pages,
// and no prompt hands an agent a live API key. Run after `node build.mjs`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { AGENTS, agentPrompt, cloudPrompts, repoRules } from "../content/agent-setup.mjs";

const dist = p => readFileSync(new URL(`../dist/${p}`, import.meta.url), "utf8");
const repo = p => new URL(`../../../${p}`, import.meta.url);
const all = AGENTS.flatMap(a => [agentPrompt(a.id), agentPrompt(a.id, { launch: true })]);
const cloud = Object.values(cloudPrompts({ api: "https://api.vernot.dev" }));

test("the page has a section and a prompt for every agent, and the docs link to it", () => {
  const html = dist("agent-setup.html");
  for (const a of AGENTS) assert.match(html, new RegExp(`<h2 id="${a.id}">`), a.id);
  assert.equal((html.match(/<pre class="agent-prompt"/g) || []).length, AGENTS.length);
  assert.match(dist("quickstart.html"), /href="\/?agent-setup\.html"/);
  assert.match(dist("index.html"), /href="\/?agent-setup\.html"/);
  assert.match(dist("llms.txt"), /agent-setup\.md/);
});

test("prompts send agents to pages that exist", () => {
  for (const p of [...all, ...cloud.flatMap(c => [c.sandbox, c.live])])
    for (const [, path] of p.matchAll(/https:\/\/vernot\.dev\/([\w./-]+?)(?=[\s,.)]*(?:\s|$))/g)) assert.ok(existsSync(new URL(`../dist/${path}`, import.meta.url)), `${path} is not built`);
});

test("no prompt gives or asks for a key", () => {
  for (const p of all) {
    assert.doesNotMatch(p, /vn_live_|VERNOT_API_KEY/);
    assert.match(p, /Never print, log, commit or paste a secret signing key/);
    assert.match(p, /Do not sign up for anything, accept terms or pay/);
  }
  for (const c of cloud) {
    assert.doesNotMatch(c.live, /VERNOT_API_KEY|Stamper/, "a paid account's agent never stamps");
    assert.match(c.live, /Do not use or ask for a VERNOT API key/);
    assert.match(c.sandbox, /sandbox key I put in the VERNOT_API_KEY environment variable/);
    assert.match(c.sandbox, /Never ask me to paste a key into this chat/);
    for (const p of [c.sandbox, c.live]) { assert.doesNotMatch(p, /vn_live_/); assert.match(p, /owner: "__OWNER__"/); }
  }
});

test("prompts name SDK functions the packages export", () => {
  const ts = repo("src/vernot/index.ts"), py = repo("kit/vernot-py/vernot/__init__.py");
  if (!existsSync(ts) || !existsSync(py)) return; // not in every export
  const tsSrc = readFileSync(ts, "utf8"), pySrc = readFileSync(py, "utf8");
  for (const name of ["loadOrCreateIdentity", "createIdentity", "proveRegistration", "Stamper"]) assert.match(tsSrc, new RegExp(`export \\{[^}]*\\b${name}\\b`), name);
  for (const name of ["load_or_create_identity", "create_identity"]) assert.match(pySrc, new RegExp(`\\b${name}\\b`), name);
  const text = [...all, ...cloud.map(c => c.sandbox)].join("\n");
  for (const name of text.match(/\b(?:[a-z]+[A-Z]\w*|[a-z]+_[a-z_]+)\(\)/g) || []) {
    const fn = name.slice(0, -2);
    assert.ok(tsSrc.includes(fn) || pySrc.includes(fn), `${fn} is not exported`);
  }
});

test("package names and MCP commands match the packages", () => {
  const quick = dist("quickstart.html");
  for (const p of AGENTS.filter(a => a.shell).map(a => agentPrompt(a.id))) {
    assert.match(p, /npm install @vernotprotocol\/sdk/); assert.match(quick, /npm install @vernotprotocol\/sdk/);
    assert.match(p, /pip install vernot/); assert.match(quick, /pip install vernot/);
  }
  const readme = repo("kit/vernot-mcp/README.md");
  if (existsSync(readme)) assert.ok(readFileSync(readme, "utf8").includes(AGENTS.find(a => a.id === "claude-code").mcp));
  const pkg = repo("kit/vernot-mcp/package.json");
  if (existsSync(pkg)) assert.equal(JSON.parse(readFileSync(pkg, "utf8")).name, "@vernotprotocol/mcp");
});

test("the preview says the packages are not published; the launch build does not", () => {
  for (const a of AGENTS.filter(x => !x.mcpOnly)) {
    assert.match(agentPrompt(a.id, { launch: false }), /not published yet: stop and tell me/);
    assert.doesNotMatch(agentPrompt(a.id, { launch: true }), /private preview|not published/);
  }
});

test("the dashboard gets the Cloud prompts in place of its placeholder", () => {
  const src = new URL("../portal/portal.js", import.meta.url);
  if (!existsSync(src)) return; // the open export has no dashboard
  assert.match(readFileSync(src, "utf8"), /\/\*__AGENT_PROMPTS__\*\/\{\}/);
  if (!existsSync(new URL("../dist/account/portal.js", import.meta.url))) return; // vernot.dev launch build leaves the dashboard out
  const built = dist("account/portal.js");
  assert.doesNotMatch(built, /__AGENT_PROMPTS__/);
  const json = JSON.parse(built.match(/const AGENT_PROMPTS = (\{.*\});\n/)[1]);
  assert.deepEqual(Object.keys(json), AGENTS.filter(a => a.shell).map(a => a.id));
});

test("the repo rules name real exports, keep keys out and are on the page", () => {
  const rules = repoRules("https://vernot.dev");
  assert.match(rules, /Never print, log or commit it/);
  assert.match(rules, /VERNOT_API_KEY environment variable/);
  assert.doesNotMatch(rules, /vn_live_/);
  assert.match(dist("agent-setup.html"), /id="repo-rules"/);
  for (const f of ["CLAUDE.md", ".cursor/rules/vernot.mdc", ".github/copilot-instructions.md", "AGENTS.md"]) assert.ok(dist("agent-setup.html").includes(f), f);
  const ts = repo("src/vernot/index.ts"), py = repo("kit/vernot-py/vernot/__init__.py");
  if (!existsSync(ts) || !existsSync(py)) return;
  const tsSrc = readFileSync(ts, "utf8"), pySrc = readFileSync(py, "utf8");
  for (const name of ["withVernot", "vernotFetch", "withVernotA2A", "Trail", "verifyTrail", "registerAgentKey", "publicRecord"]) assert.match(tsSrc, new RegExp(`export \\{[^}]*\\b${name}\\b`), name);
  for (const name of rules.match(/\b[a-z]+_[a-z_]+(?=\(\))/g)) assert.match(pySrc, new RegExp(`\\b${name}\\b`), name);
});
