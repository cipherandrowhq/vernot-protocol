// The launch build says nothing is "at launch", names the real npm scope, and drops claims we can't back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, statSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const here = new URL("..", import.meta.url).pathname;
const out = mkdtempSync(join(tmpdir(), "vernot-launch-"));
execFileSync(process.execPath, ["build.mjs"], { cwd: here, env: { ...process.env, LAUNCH: "1", LAUNCH_DATE: "2026-12-08", OUT_DIR: out }, stdio: "ignore" });
const files = [];
const walk = d => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(html|md|txt|json|xml)$/.test(f) || f === "_redirects") files.push(p); } };
walk(out);
assert.ok(files.length > 50, `launch build wrote only ${files.length} files`);
const text = files.map(p => [p.slice(out.length), readFileSync(p, "utf8")]);
rmSync(out, { recursive: true, force: true });

const hits = re => text.filter(([, t]) => re.test(t)).map(([p]) => p);

test("no 'at launch' line in the launch build", () => assert.deepEqual(hits(/at launch/i), []));
test("packages use the @vernotprotocol scope", () => assert.deepEqual(hits(/@vernot\/(sdk|mcp)/), []));
test("no unbacked fuzz count or stale proofs line", () => {
  assert.deepEqual(hits(/100,000 runs/), []);
  assert.deepEqual(hits(/proofs v2 will/i), []);
});
test("no vernot_ros2 until it ships", () => assert.deepEqual(hits(/vernot_ros2|signed-ros2-commands/), []));
test("no 'private preview' line in the launch build", () => assert.deepEqual(hits(/private preview/i), []));
test("the header button is the Quickstart and VERNOT Cloud is one plain link (John, 17 Dec audit)", () => {
  const home = text.find(([p]) => p === "/index.html")[1];
  const nav = home.match(/<nav class="nav" id="site-nav"[\s\S]*?<\/nav>/)[0];
  assert.match(nav, /class="btn" href="\/?quickstart\.html">Quickstart</);
  assert.match(nav, /<a href="https:\/\/\S+\/">VERNOT Cloud<\/a>/);
  assert.ok(!/pricing|early-access|waitlist/i.test(nav), "no pricing or waitlist in the protocol header");
});
test("no status link while the status page does not exist", () => {
  if (process.env.STATUS_URL) return;
  assert.deepEqual(hits(/>System status<|\[System status\]/).filter(p => !p.startsWith("/account/")), []);
});
test("old vernot.dev links to the moved waitlist page redirect to the Cloud site", () => {
  const r = text.find(([p]) => p === "/_redirects")?.[1] ?? "";
  assert.match(r, /^\/early-access\.html https:\/\/\S+\/early-access\.html 301$/m);
});
test("the launch build links the open repo", () => {
  const home = text.find(([p]) => p === "/index.html")[1];
  assert.match(home, /href="https:\/\/github\.com\/[^"]+\/vernot-protocol"/);
  assert.match(text.find(([p]) => p === "/llms.txt")[1], /github\.com\/\S+\/vernot-protocol/);
});

test("llms.txt carries the install lines and a sign/verify snippet, and is not cut short", () => {
  const llms = text.find(([p]) => p === "/llms.txt")[1];
  for (const s of ["npm install @vernotprotocol/sdk", "pip install vernot", "claude mcp add --scope user vernot", "sender.sign(", "receiver.verify(", "/llms-full.txt", "## Optional"]) assert.ok(llms.includes(s), `llms.txt lacks ${s}`);
  assert.ok(llms.trimEnd().endsWith(")") || llms.trimEnd().length > 20000);
});
