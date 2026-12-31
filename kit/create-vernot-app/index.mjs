#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// npx create-vernot-app [folder] [--python] [--grok] [--no-install] [--cloud] [--offline] [--no-sign-in] [--no-browser] [--email <address>]: a working VERNOT agent in one command.
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help")) {
  console.log("Usage: npx create-vernot-app [folder] [--python] [--grok] [--no-install] [--cloud] [--offline] [--no-sign-in] [--no-browser] [--email <address>]\n\n  --python      Python starter (pip install vernot) instead of TypeScript\n  --grok        starter for an agent on the xAI / Grok API (signs model calls and tool calls; runs without a key)\n  --no-install  write the files only\n  --cloud       sign in to VERNOT Cloud in the browser and save the API key for this user, outside the project\n                (reused by later projects; never printed). Works without a terminal, so agents can run it\n  --offline     send nothing to VERNOT Cloud, even with a saved key: sign and check on this computer only\n  --no-sign-in  skip the browser sign in. A key you already have is still used\n  --no-browser  print the sign in link instead of opening a browser (SSH, VDI)\n  --email       email this address its VERNOT Cloud sign up link first (for agents setting up for a person)\n  --login       sign in even without a terminal (an agent prints the code for the person)");
  process.exit(0);
}
const emailAt = args.indexOf("--email");
const email = emailAt >= 0 ? args[emailAt + 1] : undefined;
if (emailAt >= 0 && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email ?? "")) {
  console.error("create-vernot-app: --email needs an address, e.g. --email you@company.com");
  process.exit(1);
}
// The sign in hands back an API key, so the API must be https (plain http only on this machine, for tests).
function httpsOnly(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  return u.protocol === "https:" || (u.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname));
}
if (process.env.VERNOT_API_URL && !httpsOnly(process.env.VERNOT_API_URL)) {
  console.error("create-vernot-app: VERNOT_API_URL must be https (http only for localhost). Unset it to use https://api.vernot.dev.");
  process.exit(1);
}
// `--cloud` with no name inside a starter already made here: sign in for that one, do not make a second one in it.
const given = args.find((a, i) => !a.startsWith("-") && !(emailAt >= 0 && i === emailAt + 1));
const holds = (file, text) => { try { return readFileSync(file, "utf8").includes(text); } catch { return false; } };
const madeHere = !args.includes("--cloud") || given ? "" : existsSync("agent.ts") && holds("package.json", "@vernotprotocol/sdk") ? "ts" : existsSync("agent.py") && holds("requirements.txt", "vernot") ? "python" : "";
const python = madeHere ? madeHere === "python" : args.includes("--python");
const grok = args.includes("--grok");
const cloud = args.includes("--cloud");
const offline = args.includes("--offline"), noSignIn = args.includes("--no-sign-in");
const online = ["--cloud", "--login", "--email"].find((a) => args.includes(a));
if (online && (offline || noSignIn)) {
  console.error(`create-vernot-app: ${online} contacts VERNOT Cloud and ${offline ? "--offline sends nothing there" : "--no-sign-in skips signing in"}. Pick one.`);
  process.exit(1);
}
const install = !args.includes("--no-install");
const name = madeHere ? "." : given ?? "vernot-quickstart";
const dir = resolve(name);
if (!madeHere && existsSync(dir) && readdirSync(dir).length) {
  console.error(`create-vernot-app: ${name} is not empty. Pick a new folder name.`);
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
if (madeHere) console.log("You are in a starter you already made, so this only signs you in.");
else {
  cpSync(join(here, "templates", `${grok ? "grok-" : ""}${python ? "python" : "ts"}`), dir, { recursive: true });
  renameSync(join(dir, "gitignore"), join(dir, ".gitignore")); // npm drops .gitignore from packages
  if (offline) { // the starter reads this, so every later run stays offline too
    mkdirSync(join(dir, ".vernot"), { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, ".vernot", "offline"), "Nothing from this folder goes to VERNOT Cloud. Delete this file to get hosted receipts.\n");
  }
  console.log(`Made ${relative(process.cwd(), dir) || "."} (${grok ? "Grok, " : ""}${python ? "Python" : "TypeScript"}).`);
}

// --cloud keeps the key for this user, outside any project, so no repo ever holds it and an agent
// has no need to copy it (one with shell access as the user can still read the file): VERNOT_CONFIG_DIR, else %APPDATA%\vernot on Windows, else
// $XDG_CONFIG_HOME/vernot or ~/.config/vernot. The SDK starters, vernot-mcp and `vernot link` read it.
function userKeyFile(env = process.env) {
  const base = env.VERNOT_CONFIG_DIR
    || (process.platform === "win32" && env.APPDATA ? join(env.APPDATA, "vernot") : join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "vernot"));
  return join(base, "api-key");
}
const savedUserKey = () => { try { return readFileSync(userKeyFile(), "utf8").trim(); } catch { return ""; } };
// A damaged key would be printed by the error of whatever uses it next.
const badKey = (k) => /[^\x21-\x7e]/.test(k);
const home = homedir();
const shown = (f) => (home && f.startsWith(home + sep) ? "~" + f.slice(home.length) : f);

// Sign in when someone is at the keyboard (or --login / --cloud), unless a key is already set, --offline or --no-sign-in.
const wantLogin = !process.env.VERNOT_API_KEY && !offline && !noSignIn && (cloud || args.includes("--login") || Boolean(process.stdin.isTTY && process.stdout.isTTY));
if (cloud && process.env.VERNOT_API_KEY) console.log("VERNOT_API_KEY is set, so no sign in: the starter uses that key.");
const run = (cmd, argv, env = process.env) => spawnSync(cmd, argv, { cwd: dir, stdio: "inherit", env, shell: process.platform === "win32" }).status === 0;

// Browser sign in (device code): the dashboard makes an API key for this project, so nothing is
// copied or pasted. The key goes in .vernot/api-key (git ignored), or with --cloud in the user's
// config folder (userKeyFile), and never on the command line or in the output.
const API_URL = (process.env.VERNOT_API_URL || "https://api.vernot.dev").replace(/\/+$/, "");
const savedKeyOk = new URL(API_URL).origin === "https://api.vernot.dev" || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(API_URL).hostname);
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
function saveKey(key) {
  const f = cloud ? userKeyFile() : join(dir, ".vernot", "api-key");
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  writeFileSync(f, key + "\n", { mode: 0o600 });
  try { chmodSync(f, 0o600); } catch {}
  return cloud ? `Key saved for this user in ${shown(f)}, outside the project. Later projects reuse it.` : "Key saved in .vernot/api-key (git ignored).";
}
async function signIn() {
  if (cloud) {
    const saved = savedUserKey();
    if (saved && badKey(saved)) { console.log(`\nThe key file ${shown(userKeyFile())} is damaged. Delete it and sign in again: npx create-vernot-app --cloud, from this project's folder.`); return ""; }
    // A saved key goes only to VERNOT Cloud or this computer.
    if (saved && !savedKeyOk) { console.log("\nVERNOT_API_URL is set to another address, so your saved key is not used. Set VERNOT_API_KEY for that address, or unset VERNOT_API_URL."); return ""; }
    if (saved) { console.log(`\nUsing your VERNOT Cloud key in ${shown(userKeyFile())}. Delete that file to sign in again.`); return saved; }
  }
  const start = await portal("cli/device", { client: `create-vernot-app ${version}`, os: { darwin: "macOS", win32: "Windows", linux: "Linux" }[process.platform] ?? process.platform }).catch((e) => ({ why: e.cause?.code || e.message }));
  if (start.status !== 200 || !start.body.device_code) {
    console.log(`\nCould not ${start.why ? "reach" : "sign in to"} VERNOT Cloud (${start.why || (start.status === 200 ? "the answer could not be read" : `http ${start.status}`)}). Carrying on offline: signing and checking still work.\nTo try again: npx create-vernot-app --cloud, from this project's folder. Or make a key under API keys at https://dash.vernot.dev/account/#keys`);
    return "";
  }
  const { device_code, user_code, verification_uri_complete: url, interval = 5, expires_in = 600 } = start.body;
  const noBrowser = args.includes("--no-browser");
  console.log(`\nSign in to VERNOT Cloud for hosted receipts (Ctrl+C or --no-sign-in to skip).\n  Your code: ${user_code}\n  ${noBrowser ? "Open" : "Opening"} ${url}${noBrowser ? " in any browser" : ""}\n  Check that the page shows this same code, then press Approve.\n  Waiting for approval (the code expires in ${Math.round(expires_in / 60)} minutes)...`);
  if (!noBrowser) openBrowser(url);
  let wait = interval * 1000;
  for (const end = Date.now() + expires_in * 1000; Date.now() < end;) {
    await sleep(wait);
    const r = await portal("cli/token", { device_code }).catch(() => null);
    if (!r) continue;
    if (r.body.api_key) {
      console.log(`Signed in${r.body.team ? ` to ${r.body.team}` : ""}. ${saveKey(r.body.api_key)}`);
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
if (madeHere) {
  if (process.env.VERNOT_API_KEY || await signIn()) rmSync(join(dir, ".vernot", "offline"), { force: true }); // signing in here asks for receipts
  console.log(`\nNext: ${python ? "python agent.py" : "npm start"}\n`);
} else if (python) {
  if (wantLogin && (cloud || args.includes("--login"))) await signIn();
  console.log(`\nNext:\n  ${cd}\n  python -m venv .venv && . .venv/bin/activate\n  pip install -r requirements.txt\n  python agent.py\n`);
} else if (install && run("npm", ["install", "--no-fund", "--no-audit"])) {
  const key = wantLogin ? await signIn() : "";
  console.log("\nRunning it once:");
  run("npm", ["start", "--silent"], key ? { ...process.env, VERNOT_API_KEY: key } : process.env);
  console.log(`Run it again: ${cd} && npm start`);
} else {
  if (wantLogin && (cloud || args.includes("--login"))) await signIn();
  console.log(`\nNext:\n  ${cd}\n  npm install\n  npm start\n`);
}
