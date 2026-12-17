#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// npx create-vernot-app [folder] [--python] [--no-install] [--offline] [--no-browser] [--email <address>]: a working VERNOT agent in one command.
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help")) {
  console.log("Usage: npx create-vernot-app [folder] [--python] [--no-install] [--offline] [--no-browser] [--email <address>]\n\n  --python      Python starter (pip install vernot) instead of TypeScript\n  --no-install  write the files only\n  --offline     skip the browser sign in (sign and check locally only)\n  --no-browser  print the sign in link instead of opening a browser (SSH, VDI)\n  --email       email this address its VERNOT Cloud sign up link first (for agents setting up for a person)\n  --login       sign in even without a terminal (an agent prints the code for the person)");
  process.exit(0);
}
const emailAt = args.indexOf("--email");
const email = emailAt >= 0 ? args[emailAt + 1] : undefined;
if (emailAt >= 0 && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email ?? "")) {
  console.error("create-vernot-app: --email needs an address, e.g. --email you@company.com");
  process.exit(1);
}
const python = args.includes("--python");
const install = !args.includes("--no-install");
const name = args.find((a, i) => !a.startsWith("-") && !(emailAt >= 0 && i === emailAt + 1)) ?? "vernot-quickstart";
const dir = resolve(name);
if (existsSync(dir) && readdirSync(dir).length) {
  console.error(`create-vernot-app: ${name} is not empty. Pick a new folder name.`);
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
cpSync(join(here, "templates", python ? "python" : "ts"), dir, { recursive: true });
renameSync(join(dir, "gitignore"), join(dir, ".gitignore")); // npm drops .gitignore from packages
console.log(`Made ${relative(process.cwd(), dir) || "."} (${python ? "Python" : "TypeScript"}).`);

// Sign in when someone is at the keyboard (or --login), unless a key is already set or --offline.
const wantLogin = !process.env.VERNOT_API_KEY && !args.includes("--offline") && (args.includes("--login") || Boolean(process.stdin.isTTY && process.stdout.isTTY));
const run = (cmd, argv, env = process.env) => spawnSync(cmd, argv, { cwd: dir, stdio: "inherit", env, shell: process.platform === "win32" }).status === 0;

// Browser sign in (device code): the dashboard makes an API key for this project, so nothing is
// copied or pasted. The key goes in .vernot/api-key (git ignored) and never on the command line.
const API_URL = (process.env.VERNOT_API_URL || "https://api.vernot.dev").replace(/\/+$/, "");
const { version } = createRequire(import.meta.url)("./package.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function portal(route, body) {
  const res = await fetch(`${API_URL}/api/vernot/portal/${route}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Vernot-Portal": "1" }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
function openBrowser(url) {
  const [cmd, argv] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try { spawnSync(cmd, argv, { stdio: "ignore", timeout: 5000 }); } catch {}
}
// An agent setting up for a person: the API emails them a sign up (or sign in) link. Only they can click it.
async function emailSignup() {
  const res = await fetch(`${API_URL}/api/vernot/sandbox/request`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, agent_name: `create-vernot-app ${version}` }) }).catch(() => null);
  const body = res ? await res.json().catch(() => ({})) : {};
  if (res && res.ok) console.log(`\nEmailed ${email} a VERNOT Cloud sign up link. They click it to open their account (free, no card).`);
  else console.log(`\nCould not email ${email} a sign up link${body.message ? `: ${body.message}` : "."} They can sign up at https://dash.vernot.dev/account instead.`);
}
async function signIn() {
  const start = await portal("cli/device", { client: `create-vernot-app ${version}`, os: { darwin: "macOS", win32: "Windows", linux: "Linux" }[process.platform] ?? process.platform }).catch(() => null);
  if (!start || start.status !== 200 || !start.body.device_code) { console.log("\nCould not reach VERNOT Cloud. Carrying on offline: signing and checking still work."); return ""; }
  const { device_code, user_code, verification_uri_complete: url, interval = 5, expires_in = 600 } = start.body;
  const noBrowser = args.includes("--no-browser");
  console.log(`\nSign in to VERNOT Cloud for hosted receipts (Ctrl+C or --offline to skip).\n  Your code: ${user_code}\n  ${noBrowser ? "Open" : "Opening"} ${url}${noBrowser ? " in any browser" : ""}\n  Type this code into the page, then press Approve.\n  Waiting for approval (the code expires in ${Math.round(expires_in / 60)} minutes)...`);
  if (!noBrowser) openBrowser(url);
  let wait = interval * 1000;
  for (const end = Date.now() + expires_in * 1000; Date.now() < end;) {
    await sleep(wait);
    const r = await portal("cli/token", { device_code }).catch(() => null);
    if (!r) continue;
    if (r.body.api_key) {
      mkdirSync(join(dir, ".vernot"), { recursive: true });
      const f = join(dir, ".vernot", "api-key");
      writeFileSync(f, r.body.api_key + "\n", { mode: 0o600 });
      try { chmodSync(f, 0o600); } catch {}
      console.log(`Signed in${r.body.team ? ` to ${r.body.team}` : ""}. Key saved in .vernot/api-key (git ignored).`);
      return r.body.api_key;
    }
    if (r.body.error === "slow_down") wait += 5000;
    else if (r.body.error === "access_denied") { console.log("Sign in was declined. Carrying on offline."); return ""; }
    else if (r.body.error === "expired_token") break;
  }
  console.log("The code expired. Carrying on offline; run again to sign in.");
  return "";
}
if (email) await emailSignup();
const cd = `cd ${relative(process.cwd(), dir) || "."}`;
if (python) {
  console.log(`\nNext:\n  ${cd}\n  python -m venv .venv && . .venv/bin/activate\n  pip install -r requirements.txt\n  python agent.py\n`);
} else if (install && run("npm", ["install", "--no-fund", "--no-audit"])) {
  const key = wantLogin ? await signIn() : "";
  console.log("\nRunning it once:");
  run("npm", ["start", "--silent"], key ? { ...process.env, VERNOT_API_KEY: key } : process.env);
  console.log(`Run it again: ${cd} && npm start`);
} else {
  if (!install && args.includes("--login")) await signIn();
  console.log(`\nNext:\n  ${cd}\n  npm install\n  npm start\n`);
}
