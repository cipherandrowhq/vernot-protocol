// SPDX-License-Identifier: Apache-2.0
// Runs the packed extension in the real Pi command line with a scripted model on a local server. Needs a folder with
// @earendil-works/pi-coding-agent installed:  PI_DIR=/path/to/folder node test/live/run.mjs
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const kit = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const cli = join(process.env.PI_DIR ?? process.cwd(), "node_modules/@earendil-works/pi-coding-agent/dist/cli.js");
const box = mkdtempSync(join(tmpdir(), "pi-live-"));
const [packed] = JSON.parse(execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", box], { cwd: kit, encoding: "utf8" }));
writeFileSync(join(box, "package.json"), '{"private":true,"type":"module"}');
// The SDK built in this checkout when there is one (on a release day npm does not have it yet), or else npm's.
const npmDir = resolve(kit, "../../npm"), sdk = [];
if (existsSync(join(npmDir, "dist/index.js"))) sdk.push(join(box, JSON.parse(execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", box], { cwd: npmDir, encoding: "utf8" }))[0].filename));
execFileSync("npm", ["install", "--no-audit", "--no-fund", join(box, packed.filename), ...sdk], { cwd: box, stdio: "ignore" });
const ext = join(box, "node_modules/@vernotprotocol/pi");

let turn = 0, second = "";
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; }).on("end", () => {
    const send = (o, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.url === "/v1/account/usage") return send({ company_id: "co_test" });
    if (req.url === "/v1/keys") return send({ ok: true }, 201);
    if (req.url.startsWith("/v1/stamp")) return send({ stamped: false, reject_reason: "key_unknown" }, 403);
    const first = turn++ === 0;
    if (!first) second = body;
    const delta = first
      ? { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "touch ran.txt && echo signed-by-vernot" }) } }] }
      : { role: "assistant", content: "Done." };
    const chunk = (d, fin) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "scripted", choices: [{ index: 0, delta: d, finish_reason: fin }] })}\n\n`;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(chunk(delta, null) + chunk({}, first ? "tool_calls" : "stop") + "data: [DONE]\n\n");
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

async function run(name, env) {
  turn = 0; second = "";
  const home = join(box, name), cwd = join(home, "work"), agent = join(home, "agent"), trails = join(home, "trails");
  mkdirSync(cwd, { recursive: true }); mkdirSync(agent, { recursive: true });
  writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { local: { baseUrl: `${base}/v1`, api: "openai-completions", apiKey: "test", models: [{ id: "scripted" }] } } }));
  const p = spawn(process.execPath, [cli, "-p", "-e", ext, "--provider", "local", "--model", "scripted", "touch a file"], {
    cwd, env: { ...process.env, HOME: home, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", VERNOT_PI_DIR: trails, VERNOT_IDENTITY: join(home, "key.json"), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; });
  const kill = setTimeout(() => p.kill(), 60_000);
  await new Promise((r) => p.on("exit", r));
  clearTimeout(kill);
  return { out, ran: existsSync(join(cwd, "ran.txt")), files: existsSync(trails) ? readdirSync(trails).map((f) => join(trails, f)) : [], key: join(home, "key.json") };
}
const check = (ok, what, extra = "") => { console.log(ok ? "PASS" : "FAIL", what, ok ? "" : extra); if (!ok) process.exitCode = 1; };

const { loadOrCreateIdentity, parseTrail, publicRecord, verifyTrail } = await import(pathToFileURL(join(box, "node_modules/@vernotprotocol/sdk/dist/index.js")));
const a = await run("signed", {});
check(a.ran, "the command ran", a.out);
const recs = a.files.length === 1 ? parseTrail(readFileSync(a.files[0], "utf8")) : [];
const rep = recs.length ? await verifyTrail(recs, [publicRecord(await loadOrCreateIdentity(a.key))]) : { ok: false };
check(rep.ok && rep.sealed && recs.map((r) => r.kind).join() === "tool_call,tool_result,task_result", "one sealed trail with the call and its result, and it verifies", a.out + JSON.stringify(rep));
check(second.includes("signed-by-vernot"), "the model got the tool's output", second.slice(-400));

const b = await run("refused", { VERNOT_API_KEY: "test", VERNOT_API_URL: base, VERNOT_STAMP: "required" });
check(!b.ran, "with a required stamp refused, the command did not run", b.out);
check(second.includes("could not sign this call"), "the model was told why", second.slice(-400) + b.out);
server.close();
