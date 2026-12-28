// SPDX-License-Identifier: MIT
// Runs our example workflow, and one saved with version 1 of the node, in the real n8n, from its command line, with the built node installed the way n8n installs
// a community node.  N8N_DIR=/folder/with/n8n/installed node test/live/run.mjs   (Node 24, and run build.mjs first)
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const kit = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const cli = join(process.env.N8N_DIR ?? process.cwd(), "node_modules/n8n/bin/n8n");
const home = mkdtempSync(join(tmpdir(), "n8n-live-")), mod = join(home, ".n8n/nodes/node_modules/n8n-nodes-vernot");
mkdirSync(mod, { recursive: true });
writeFileSync(join(home, ".n8n/nodes/package.json"), '{"name":"installed-nodes","private":true,"dependencies":{"n8n-nodes-vernot":"*"}}');
for (const f of ["dist", "package.json"]) cpSync(join(kit, f), join(mod, f), { recursive: true });

const env = { PATH: process.env.PATH, HOME: home, N8N_USER_FOLDER: home, N8N_ENCRYPTION_KEY: "test-only", N8N_DIAGNOSTICS_ENABLED: "false", N8N_VERSION_NOTIFICATIONS_ENABLED: "false", N8N_RUNNERS_ENABLED: "false" };
const n8n = (...a) => {
  try { return execFileSync(process.execPath, [cli, ...a], { env, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 26 }); }
  catch (e) { throw new Error(`n8n ${a[0]} failed\n${String(e.stdout).slice(-3000)}\n${String(e.stderr).slice(-2000)}`); }
};
const save = (name, o) => { const p = join(home, name); writeFileSync(p, JSON.stringify(o)); return p; };
const check = (ok, what, extra = "") => { console.log(ok ? "PASS" : "FAIL", what, ok ? "" : extra); if (!ok) process.exitCode = 1; };

try {
  const agentKey = JSON.stringify({ vernot_identity: 1, alg: "ML-DSA-44", seed: "5a".repeat(32) });
  n8n("import:credentials", `--input=${save("cred.json", [{ id: "vernotcred000001", name: "VERNOT", type: "vernotApi", data: { agentKey, apiKey: "", apiUrl: "https://api.vernot.dev" } }])}`);
  const example = readFileSync(join(kit, "examples/refund-agent-workflow.json"), "utf8");
  const execute = (id, change = () => undefined) => {
    const wf = JSON.parse(example), node = wf.nodes.find((n) => n.name === "Vernot");
    node.credentials = { vernotApi: { id: "vernotcred000001", name: "VERNOT" } };
    change(node);
    n8n("import:workflow", `--input=${save(`${id}.json`, [{ ...wf, id }])}`);
    const out = n8n("execute", `--id=${id}`, "--rawOutput");
    const { resultData } = JSON.parse(out.slice(out.indexOf("\n{") + 1 || out.indexOf("{"))).data;
    check(resultData.lastNodeExecuted === "Vernot" && !resultData.error, `${id}: the workflow ran to the Vernot node`, out.slice(-1500));
    const s = JSON.stringify(resultData.runData.Vernot?.[0]?.data?.main?.[0]?.[0]?.json ?? {});
    check(/"verified":true/.test(s) && /"answered":true/.test(s), `${id}: the node signed the call and its result, and they verify`, s.slice(0, 1500));
  };
  execute("vernotflow000001");
  // As 0.1.3 saved it: the options sat beside the other fields.
  execute("vernotflow000002", (node) => {
    node.typeVersion = 1;
    Object.assign(node.parameters, node.parameters.additionalOptions);
    delete node.parameters.additionalOptions;
  });
} finally { rmSync(home, { recursive: true, force: true }); }
