#!/usr/bin/env node
// Packs dist/server.js as an MCP bundle (dist/vernot.mcpb) for directories that take bundles,
// such as Smithery. Run `npm run build` first. Version comes from package.json.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const stage = join(here, "dist/mcpb");
rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, "server"), { recursive: true });
cpSync(join(here, "dist/server.js"), join(stage, "server/server.js"));
cpSync(join(here, "assets/logo-400.png"), join(stage, "icon.png"));
cpSync(join(here, "LICENSE"), join(stage, "LICENSE"));
const manifest = JSON.parse(readFileSync(join(here, "mcpb/manifest.json"), "utf8"));
manifest.version = pkg.version;
// Settings a person fills in when they install the bundle.
const settings = join(here, "mcpb/agreements.json");
if (existsSync(settings)) {
  const { env, user_config } = JSON.parse(readFileSync(settings, "utf8"));
  Object.assign(manifest.server.mcp_config.env, env);
  manifest.user_config = user_config;
}
writeFileSync(join(stage, "manifest.json"), JSON.stringify(manifest, null, 2));
// The bundle carries its own runtime dependencies, at the versions the package pins.
writeFileSync(join(stage, "package.json"), JSON.stringify({ name: "vernot-mcpb", private: true, type: "module", dependencies: pkg.dependencies }, null, 2));
const npm = (args) => execFileSync("npm", args, { cwd: stage, stdio: "inherit", shell: process.platform === "win32" });
npm(["install", "--omit=dev", "--no-fund", "--no-audit", "--ignore-scripts"]);
const mcpb = ["-y", "@anthropic-ai/mcpb@2.1.2"];
execFileSync("npx", [...mcpb, "validate", "manifest.json"], { cwd: stage, stdio: "inherit" });
execFileSync("npx", [...mcpb, "pack", ".", join(here, "dist/vernot.mcpb")], { cwd: stage, stdio: "inherit" });
console.log(`packed ${pkg.name}@${pkg.version} as kit/vernot-mcp/dist/vernot.mcpb`);
