// Agents can find and call the open endpoints: /openapi.json, /.well-known/api-catalog and llms.txt agree with the worker.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { AGENT_KEY_PATHS, STAMP_PATHS, STAMP_MANY_PATH, PATHS_070, MANAGE_PATHS, PROOF_INPUTS_PATH } from "../content/openapi.mjs";

const dist = p => readFileSync(new URL(`../dist/${p}`, import.meta.url), "utf8");
const spec = JSON.parse(dist("openapi.json"));

test("OpenAPI lists only open routes the worker rate limits", () => {
  assert.equal(spec.openapi, "3.1.0");
  const worker = new URL("../../../src/index.ts", import.meta.url);
  if (!existsSync(worker)) return; // the open export has no worker source
  const src = readFileSync(worker, "utf8");
  const open = src.slice(src.indexOf("const IP_LIMITED_PUBLIC_PATHS"), src.indexOf("]);", src.indexOf("const IP_LIMITED_PUBLIC_PATHS")));
  for (const p of Object.keys(spec.paths)) {
    if (p.startsWith("/api/vernot/public-keys/")) { assert.match(src, /PUBLIC_KEY_LOOKUP_PREFIX = "\/api\/vernot\/public-keys\/"/); continue; }
    if (STAMP_PATHS.includes(p)) { const legacy = p.replace(/^\/v1\//, "/api/vernot/"); assert.ok(src.includes(`path === "${legacy}"`), `${p} is not a worker route`); assert.match(readFileSync(new URL("../../../src/vernot/apiVersion.ts", import.meta.url), "utf8"), new RegExp(`"${p.split("/")[2]}"`), `${p} is not a public /v1 segment`); continue; }
    if (AGENT_KEY_PATHS.includes(p) || p.startsWith("/api/vernot/enterprise/") || p.startsWith("/api/vernot/sandbox/")) continue; // checked below
    if (MANAGE_PATHS.includes(p)) { assert.ok(src.includes(`path === "${p}"`), `${p} is not a worker route`); continue; }
    if (PATHS_070.includes(p)) { assert.ok(src.includes(p === PROOF_INPUTS_PATH ? `path === "${p}"` : "\\/custody-evidence$/.exec(path)"), `${p} is not a worker route`); continue; }
    if (p === STAMP_MANY_PATH) { assert.ok(src.includes(`path === "${p}"`), `${p} is not a worker route`); continue; }
    if (p === "/api/vernot/monitor/checkpoint") { assert.match(open, /MONITOR_SUBMIT_PATH/); assert.match(src, /MONITOR_SUBMIT_PATH = "\/api\/vernot\/monitor\/checkpoint"/); continue; }
    if (p === "/api/vernot/monitor/evidence") { assert.match(open, /MONITOR_EVIDENCE_PATH/); assert.match(src, /MONITOR_EVIDENCE_PATH = "\/api\/vernot\/monitor\/evidence"/); continue; }
    if (p === "/api/vernot/trust-keys") { assert.match(open, /TRUST_KEYS_PATH/); assert.match(src, /TRUST_KEYS_PATH = "\/api\/vernot\/trust-keys"/); continue; }
    if (p === "/api/vernot/health") { assert.match(open, /HEALTH_PATH/); assert.match(src, /HEALTH_PATH = "\/api\/vernot\/health"/); continue; }
    if (p === "/api/vernot/verify") { assert.match(open, /PUBLIC_VERIFY_PATH/); assert.match(src, /PUBLIC_VERIFY_PATH = "\/api\/vernot\/verify"/); continue; }
    if (p.startsWith("/api/vernot/grant-revocations")) { assert.match(src, /path === GRANT_REVOCATIONS_PATH \|\| path\.startsWith\(GRANT_REVOCATIONS_PATH \+ "\/"\)/); assert.match(src, /GRANT_REVOCATIONS_PATH = "\/api\/vernot\/grant-revocations"|GRANT_REVOCATIONS_PATH.*grantRevocationRoutes/); continue; }
    assert.ok(open.includes(`"${p}"`), `${p} is not an open, rate limited route`);
  }
});

// CLOUD_API_LIVE=1 builds list the live endpoints; the default (Cloud on a waitlist) labels them as not live yet.
const live = existsSync(new URL("../dist/.well-known/api-catalog", import.meta.url));

test("before the Cloud API is live: no api-catalog, and nothing tells agents to call it", { skip: live }, () => {
  const llms = dist("llms.txt");
  assert.match(llms, /## For agents/);
  assert.match(llms, /available when VERNOT Cloud opens/);
  assert.doesNotMatch(llms, /(GET|POST) https:\/\/api\./);
  assert.match(llms, /an agent never accepts terms or pays/);
  assert.equal(spec["x-status"], "not-live");
  assert.match(spec.servers[0].description, /available when VERNOT Cloud opens/);
  assert.doesNotMatch(dist("_headers"), /api-catalog/);
});

test("api-catalog points at the description, and llms.txt tells agents how to call", { skip: !live }, () => {
  const cat = JSON.parse(dist(".well-known/api-catalog"));
  assert.equal(cat.linkset[0]["service-desc"][0].href, "https://vernot.dev/openapi.json");
  assert.match(dist("_headers"), /\/\.well-known\/api-catalog\n  Content-Type: application\/linkset\+json/);
  const llms = dist("llms.txt");
  assert.match(llms, /## For agents/);
  assert.match(llms, /POST https:\/\/api\.vernot\.dev\/api\/vernot\/verify/);
  assert.match(llms, /never authorizes an action/);
});

test("agent sign-up routes match the worker, key routes need a key, and the rule is stated", () => {
  const agent = Object.keys(spec.paths).filter(p => AGENT_KEY_PATHS.includes(p) || /^\/api\/vernot\/(enterprise|sandbox)\//.test(p));
  assert.deepEqual(agent.sort(), ["/api/vernot/drafts", "/api/vernot/drafts/current", "/api/vernot/enterprise/prices", "/api/vernot/enterprise/quote", "/api/vernot/sandbox/request"]);
  for (const p of AGENT_KEY_PATHS) for (const op of Object.values(spec.paths[p])) assert.deepEqual(op.security, [{ apiKey: [] }], p);
  assert.match(dist("llms.txt"), /an agent never accepts terms or pays/);
  const src = new URL("../../../src/vernot/portal/agentDrafts.ts", import.meta.url);
  if (!existsSync(src)) return; // open export, or before the agent sign-up PR lands
  const code = readFileSync(src, "utf8");
  const open = code.slice(code.indexOf("AGENT_PUBLIC_PATHS"), code.indexOf("];", code.indexOf("AGENT_PUBLIC_PATHS")));
  for (const p of agent) {
    if (AGENT_KEY_PATHS.includes(p)) assert.ok(code.includes(`"${p}"`), p);
    else assert.ok(open.includes(`"${p}"`), `${p} is not public in the worker`);
  }
});

test("the vernot.dev launch build leaves the Cloud dashboard and staff console out", { skip: process.env.LAUNCH !== "1" || process.env.CLOUD_PAGES === "1" }, () => {
  for (const d of ["account", "admin"]) assert.ok(!existsSync(new URL(`../dist/${d}/index.html`, import.meta.url)), d);
});

test("stamping routes are listed, need a key, and point at the guide", () => {
  for (const p of STAMP_PATHS) for (const op of Object.values(spec.paths[p])) {
    assert.deepEqual(op.security, [{ apiKey: [] }], p);
  }
  for (const op of Object.values(spec.paths[STAMP_MANY_PATH])) assert.deepEqual(op.security, [{ apiKey: [] }], STAMP_MANY_PATH);
  assert.match(spec.paths["/v1/keys"].post.description, /scope_required/);
  assert.match(spec.paths["/v1/stamp"].post.description, /key_unknown/);
  assert.match(spec.paths["/v1/stamp"].post.description, /stamping\.html/);
});
