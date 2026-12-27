#!/usr/bin/env node
// Packs this folder, installs the tarball into an empty project and drives the installed
// `vernot-mcp` binary over stdio with the MCP SDK client: the tool list, sign to ourselves,
// verify, replay refused. A broken bin, missing file or undeclared dependency fails here,
// not on a user's machine. Run after build.mjs.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

const packed = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", tmpdir()], here))[0];
const files = packed.files.map((f) => f.path).sort();
console.log(`packed ${packed.filename}: ${files.length} files, ${packed.size} bytes`);
const want = ["LICENSE", "NOTICE", "README.md", "WRAP-ANY-SERVER.md", "dist/server.js", "dist/server.js.map", "package.json"];
if (JSON.stringify(files) !== JSON.stringify(want)) throw new Error(`tarball holds ${files.join(", ")}; expected ${want.join(", ")}`);

const app = mkdtempSync(join(tmpdir(), "vernot-mcp-smoke-"));
writeFileSync(join(app, "package.json"), JSON.stringify({ name: "smoke", private: true, type: "module" }));
// Only the tarball and the client: the server must bring every dependency it needs.
run("npm", ["install", "--no-audit", "--no-fund", join(tmpdir(), packed.filename), `@modelcontextprotocol/sdk@${pkg.dependencies["@modelcontextprotocol/sdk"]}`], app);

writeFileSync(join(app, "smoke.mjs"), `
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const client = new Client({ name: "smoke", version: "0" });
await client.connect(new StdioClientTransport({
  command: join(process.cwd(), "node_modules/.bin/vernot-mcp"),
  env: { ...process.env, VERNOT_HOME: mkdtempSync(join(tmpdir(), "vernot-home-")), VERNOT_CONFIG_DIR: mkdtempSync(join(tmpdir(), "vernot-config-")), VERNOT_API_KEY: "", VERNOT_CLOUD: "" },
}));
const info = client.getServerVersion();
if (info.name !== "vernot" || info.version !== ${JSON.stringify(pkg.version)}) throw new Error("server says " + JSON.stringify(info));
const tools = (await client.listTools()).tools.map((t) => t.name).sort().join(",");
if (tools !== "vernot_check,vernot_cloud_connect,vernot_cloud_prices,vernot_cloud_signup,vernot_encrypt,vernot_gateway_setup,vernot_sign,vernot_verify") throw new Error("tools: " + tools);
const keys = JSON.parse((await client.readResource({ uri: "vernot://keys/public" })).contents[0].text);
const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }); return { isError: !!r.isError, body: JSON.parse(r.content[0].text) }; };
const signed = await call("vernot_sign", { type: "agent_message", content: "Order 40 units of SKU 1182 at $12.50", recipient_key_id: keys.signing_key_id });
if (signed.isError) throw new Error("sign: " + JSON.stringify(signed.body));
const args = { wire_b64: signed.body.wire_b64, sender_public_key_b64: keys.signing_public_key_b64 };
const first = await call("vernot_verify", args);
const again = await call("vernot_verify", args);
if (!first.body.verified || again.body.verified || again.body.reject_reason !== "replay") throw new Error("verify or replay gave the wrong answer: " + JSON.stringify(again.body));
await client.close();
console.log("smoke: vernot-mcp " + info.version + " started from the tarball, 8 tools, signed, verified, replay refused");
`);
process.stdout.write(run("node", ["smoke.mjs"], app));
