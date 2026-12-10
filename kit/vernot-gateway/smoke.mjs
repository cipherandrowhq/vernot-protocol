// SPDX-License-Identifier: Apache-2.0
// Two-gateway smoke test: builds the bundle, makes two keys, starts an echo service and
// gateways A and B, then checks a signed round trip and that unsigned traffic is refused.
// Run from the repository root: node kit/vernot-gateway/smoke.mjs
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const dir = mkdtempSync(join(tmpdir(), "vernot-gw-"));
const bundle = join(dir, "gateway.mjs");
execFileSync("npx", ["esbuild", "kit/vernot-gateway/src/server.ts", "--bundle", "--platform=node", "--format=esm", "--target=node20", `--outfile=${bundle}`, "--log-level=warning"], { stdio: "inherit" });

const keygen = (name) => JSON.parse(execFileSync("node", [bundle, "keygen", join(dir, `${name}.key`)], { encoding: "utf8" }));
const a = keygen("a"), b = keygen("b");
assert.throws(() => execFileSync("node", [bundle, "keygen", join(dir, "a.key")], { stdio: "pipe" }), "keygen must not overwrite a key");

// register prints what the dashboard's Gateways page takes: the public key and a proof of possession.
const owner = "3f6c1e0a-8d2b-4c1e-9a77-2b5d0c9e4f11";
const reg = JSON.parse(execFileSync("node", [bundle, "register", join(dir, "a.key"), owner, "gateway:smoke-a"], { encoding: "utf8" }));
assert.equal(reg.agent_id, "gateway:smoke-a");
assert.equal(reg.algorithm, "ML-DSA-44");
assert.equal(Buffer.from(reg.public_key_b64, "base64").toString("base64url"), a.public_key);
assert.ok(Buffer.from(reg.pop.signature_b64, "base64").length === 2420, "ML-DSA-44 proof signature");
assert.throws(() => execFileSync("node", [bundle, "register", join(dir, "a.key")], { stdio: "pipe" }), "register needs the owner id");

const echo = createServer((req, res) => {
  let body = ""; req.on("data", (c) => (body += c));
  req.on("end", () => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ echoed: JSON.parse(body || "null") })); });
}).listen(0, "127.0.0.1");
await new Promise((r) => echo.once("listening", r));
const echoPort = echo.address().port;
const portA = 18000 + Math.floor(Math.random() * 1000), portB = portA + 1;
const token = "smoke-token-0123456789";

writeFileSync(join(dir, "a.json"), JSON.stringify({ format: "binary", peers: [b.peer], routes: [{ name: "quote", kind: "json", direction: "out", url: `http://127.0.0.1:${portB}/in/quote`, peer: b.key_id }] }));
writeFileSync(join(dir, "b.json"), JSON.stringify({ format: "binary", peers: [a.peer], routes: [{ name: "quote", kind: "json", direction: "in", url: `http://127.0.0.1:${echoPort}/`, allow: [a.key_id] }] }));

const procs = [];
const start = (name, port) => new Promise((resolve, reject) => {
  const p = spawn("node", [bundle], { env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", VERNOT_GATEWAY_CONFIG: join(dir, `${name}.json`), VERNOT_GATEWAY_KEY_FILE: join(dir, `${name}.key`), VERNOT_GATEWAY_TOKEN: token } });
  procs.push(p);
  p.stdout.on("data", (d) => { if (String(d).includes('"listening"')) resolve(); });
  p.stderr.on("data", (d) => process.stderr.write(d));
  p.once("exit", (c) => reject(new Error(`gateway ${name} exited ${c}`)));
});
try {
  await Promise.all([start("a", portA), start("b", portB)]);
  const out = await fetch(`http://127.0.0.1:${portA}/out/quote`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ lane: "CHI-DAL", qty: 40 }) });
  assert.equal(out.status, 200, await out.clone().text());
  assert.deepEqual(await out.json(), { echoed: { lane: "CHI-DAL", qty: 40 } });

  const noToken = await fetch(`http://127.0.0.1:${portA}/out/quote`, { method: "POST", body: "{}" });
  assert.equal(noToken.status, 401);

  const unsigned = await fetch(`http://127.0.0.1:${portB}/in/quote`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.ok(unsigned.status >= 400, "unsigned /in must be refused");
  assert.match(await unsigned.text(), /signature_required|invalid/);

  const wk = await (await fetch(`http://127.0.0.1:${portB}/.well-known/vernot-gateway`)).json();
  assert.equal(wk.key_id, b.key_id);
  console.log("gateway smoke: signed round trip, 401 without token, unsigned refused, well-known ok");
} finally {
  for (const p of procs) { p.removeAllListeners("exit"); p.kill(); }
  echo.close();
}
