#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// npx create-vernot-app [folder] [--python] [--no-install]: a working VERNOT agent in one command.
import { cpSync, existsSync, readdirSync, renameSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help")) {
  console.log("Usage: npx create-vernot-app [folder] [--python] [--no-install]\n\n  --python      Python starter (pip install vernot) instead of TypeScript\n  --no-install  write the files only");
  process.exit(0);
}
const python = args.includes("--python");
const install = !args.includes("--no-install");
const name = args.find((a) => !a.startsWith("-")) ?? "vernot-quickstart";
const dir = resolve(name);
if (existsSync(dir) && readdirSync(dir).length) {
  console.error(`create-vernot-app: ${name} is not empty. Pick a new folder name.`);
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
cpSync(join(here, "templates", python ? "python" : "ts"), dir, { recursive: true });
renameSync(join(dir, "gitignore"), join(dir, ".gitignore")); // npm drops .gitignore from packages
console.log(`Made ${relative(process.cwd(), dir) || "."} (${python ? "Python" : "TypeScript"}).`);

const run = (cmd, argv) => spawnSync(cmd, argv, { cwd: dir, stdio: "inherit", shell: process.platform === "win32" }).status === 0;
const cd = `cd ${relative(process.cwd(), dir) || "."}`;
if (python) {
  console.log(`\nNext:\n  ${cd}\n  python -m venv .venv && . .venv/bin/activate\n  pip install -r requirements.txt\n  python agent.py\n`);
} else if (install && run("npm", ["install", "--no-fund", "--no-audit"])) {
  console.log("\nRunning it once:");
  run("npm", ["start"]);
  console.log(`Run it again: ${cd} && npm start`);
} else {
  console.log(`\nNext:\n  ${cd}\n  npm install\n  npm start\n`);
}
