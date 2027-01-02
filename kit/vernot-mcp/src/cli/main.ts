// SPDX-License-Identifier: Apache-2.0
/** Subcommands of the vernot-mcp binary. With no subcommand the binary is the MCP server. */
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { run } from "./run.js";
import { demo } from "./demo.js";
import { startViewer } from "./viewer.js";
import { checkTrace, listTrails, makeTrace, trailsDir, type Trace } from "./store.js";
import { signingIdentity, publicKeyJson, vernotHome, type KeyOptions } from "./keys.js";
import { keyId, unb64any } from "../vernot.js";
import * as cloud from "../cloud.js";
import { install, terminal } from "./install.js";
import { update } from "./update.js";
import { change } from "./change.js";
import { add, check, hostKeys, receipt, setup } from "./setup.js";
import { gateway } from "./gateway.js";
import { custodyChallenge, custodyCheck, registerKey } from "../registerKey.js";
import { agreementCommand, printVerified } from "../agreements.js";
import type { CustodyClaim } from "./ref.js";

/** Reads a JSON file, or returns `fallback` when it does not exist (no exists-then-read gap). */
function readJsonOr<T>(file: string, fallback: T): T {
  try { return JSON.parse(readFileSync(file, "utf8")) as T; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return fallback; throw e; }
}

/** Replaces `file` in one step: a private temp file in the same folder, then a rename. */
function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: "wx" });
  renameSync(tmp, file);
}

/** Creates a new private file and fails with EEXIST if anything is already there. */
function writeJsonNew(file: string, text: string): void {
  const fd = openSync(file, "wx", 0o600);
  try { writeFileSync(fd, text); } finally { closeSync(fd); }
}

const COMMANDS = new Set(["run", "trail", "export", "verify", "agreement", "demo", "key", "peer", "cloud", "setup", "add", "check", "host", "renew", "live", "test", "update", "receipt", "gateway", "help", "--help", "-h"]);
export const isCliCommand = (a: string | undefined) => a !== undefined && COMMANDS.has(a);

const HELP = `VERNOT for MCP: post-quantum signatures for agent tool calls

  npx @vernotprotocol/mcp                   the VERNOT MCP server (sign, verify, encrypt tools)
  npx @vernotprotocol/mcp demo              60 seconds: tampering, replay and a forged reply get caught
  npx @vernotprotocol/mcp run -- <command>  wrap any stdio MCP server; every tool call gets a signed record
  npx @vernotprotocol/mcp trail             open the trail viewer on http://127.0.0.1:4321
  npx @vernotprotocol/mcp export [trail]    write a shareable trace (values removed)
  npx @vernotprotocol/mcp verify <trace>    check a trace someone sent you
  npx @vernotprotocol/mcp key               show this machine's signing key
  npx @vernotprotocol/mcp peer add <key_id> <public_key> [--name <n>]
                                            pin a sender the vernot_verify tool may trust
  npx @vernotprotocol/mcp peer remove <key_id>
                                            stop trusting a pinned sender (lost or stolen key)
  npx @vernotprotocol/mcp peer list         show pinned senders
  npx @vernotprotocol/mcp setup             set up this project's agent: sign in and approve in the
                                            browser once (--name <agent>, --no-browser, --wait)
  npx @vernotprotocol/mcp setup --add       the same, then install the package and add the helper file.
                                            This is the one for a coding agent to run: run it again
                                            after the approval and it finishes
  npx @vernotprotocol/mcp setup <code>      finish a setup your coding agent started in VERNOT Cloud
  npx @vernotprotocol/mcp add               add an agent already set up here to this project
                                            (--agent <name>, --replace)
  npx @vernotprotocol/mcp host <github|vercel|fly|file>
                                            store the agent's two secrets where it runs, unseen
                                            (--agent <name>)
  npx @vernotprotocol/mcp renew             a new key for an agent, under the same name. Keys last 180 days
                                            (--agent <name>)
  npx @vernotprotocol/mcp live              take a test agent live, under the same name (--agent <name>)
  npx @vernotprotocol/mcp test              move a live agent's project to Test, under the same name (--agent <name>)
  npx @vernotprotocol/mcp check             is your own agent sending receipts? (--agent <name>)
  npx @vernotprotocol/mcp@latest update     get the newest VERNOT package for the project in this folder
  npx @vernotprotocol/mcp receipt           send one test receipt (--agent <name>)
  npx @vernotprotocol/mcp gateway           set up a VERNOT Cloud gateway on this computer: approve once in the
                                            browser, and it is downloaded, checked, linked and tested
                                            (--name <name>, --tool <name>=<url or command>, --no-browser)
  npx @vernotprotocol/mcp cloud signup <email>
                                            email a person their VERNOT Cloud sign up link
  npx @vernotprotocol/mcp cloud register <agent-name>
                                            register this machine's signing key, so it can be stamped
  npx @vernotprotocol/mcp cloud challenge <agent-name>
                                            the bytes a phone or TPM must sign to prove it holds the key
  npx @vernotprotocol/mcp cloud custody [key_id]
                                            where a key is held, checked against the public log
  npx @vernotprotocol/mcp cloud prices      plans and prices (--stamps/--agents/--support: Enterprise quote)
  npx @vernotprotocol/mcp cloud upgrade <enterprise|payg|badge|review>
                                            prepare a plan; the account's owners confirm and pay
  npx @vernotprotocol/mcp cloud status      the prepared plan's status
  npx @vernotprotocol/mcp cloud withdraw    withdraw the prepared plan

run options
  --enforce          refuse tool calls without a valid signature from a trusted peer
                     (default: observe only, nothing is refused)
  --peers <file>     trusted peers: JSON list of {key_id, public_key}, as "key" prints
  --kms aws:<key>    sign with an ML-DSA-44 key in AWS KMS (AWS_REGION and AWS_* credentials)
  --name <name>      name for the trail (default: the command's name)
  --trail-dir <dir>  where trails go (default: ~/.vernot/trails, or $VERNOT_HOME/trails)
  --quiet            no status lines on stderr

trail options: [file or dir] --port <n>
export options: [trail file] --with-values -o <out.json>
verify options: <trace.json> --key-id <hex>   (pin the signer you expect)
demo options: --fast --no-save --json
register options: --custody resident|bound|software --custody-kind kms|hsm|secure_enclave|strongbox|tpm2
  --proof <file.json> (the hardware maker's proof), --kms aws:<key>; challenge takes --custody too
cloud options: --name --company --building --agent-name (signup); --stamps <n> --agents <n>
  --support std|pro|crit --billing card|invoice --cap <stamps> --note <text> (upgrade, prices).
  upgrade, status and withdraw use VERNOT_API_KEY or .vernot/api-key. Agents never pay:
  a person confirms in the dashboard.

Your signing key is made on first use in ~/.vernot/identity.json (mode 0600) and is the
same key the MCP tools sign with. Use --kms when the key must live in an HSM.`;

interface Parsed { flags: Map<string, string | true>; rest: string[]; after: string[] }

const VALUED = new Set(["--agent", "--api", "--custody", "--custody-kind", "--proof", "--company", "--building", "--agent-name", "--stamps", "--agents", "--support", "--billing", "--cap", "--note", "--peers", "--kms", "--name", "--trail-dir", "--port", "-o", "--out", "--key-id", "--replay-file"]);

/** Flags, then positionals. With `stopAtCommand`, the first positional and everything after it is `after`. */
function parse(argv: string[], stopAtCommand = false): Parsed {
  const flags = new Map<string, string | true>(), rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") return { flags, rest, after: argv.slice(i + 1) };
    // A base64url public key can start with "-"; no flag is that long.
    if (!a.startsWith("-") || a === "-" || (a.length > 32 && /^-[A-Za-z0-9_-]+$/.test(a))) {
      if (stopAtCommand) return { flags, rest, after: argv.slice(i) };
      rest.push(a);
    } else if (VALUED.has(a)) {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      flags.set(a, v);
    } else flags.set(a, true);
  }
  return { flags, rest, after: [] };
}

const str = (p: Parsed, k: string) => { const v = p.flags.get(k); return typeof v === "string" ? v : undefined; };

function latestTrail(dir: string): string {
  const t = listTrails(dir)[0];
  if (!t) throw new Error(`no trails in ${dir} yet. Run: npx @vernotprotocol/mcp run -- <your MCP server>`);
  return join(dir, t.file);
}

export async function cli(argv: string[]): Promise<number> {
  const [cmd, ...args] = argv;
  if (cmd === "help" || cmd === "--help" || cmd === "-h") { console.log(HELP); return 0; }
  // Its --tool may be given more than once, and holds a command.
  if (cmd === "gateway") try { return await gateway(args); } catch (e) { console.error(`vernot: ${(e as Error).message}`); return 1; }
  let p: Parsed;
  try { p = parse(args, cmd === "run"); } catch (e) { console.error(`vernot: ${(e as Error).message}`); return 2; }
  if (cmd !== "guard" && (p.flags.has("--help") || p.flags.has("-h"))) { console.log(HELP); return 0; }
  const key: KeyOptions = { kms: str(p, "--kms") };
  try {
    switch (cmd) {
      case "run": {
        // `run [options] -- cmd args` or `run [options] cmd args`: the rest is the server's.
        const [command, ...cargs] = p.after;
        if (!command) { console.error("vernot: usage: run [options] -- <command> [args]"); return 2; }
        return await run({
          command, args: cargs, enforce: p.flags.has("--enforce"), peersFile: str(p, "--peers"), name: str(p, "--name"), replayFile: str(p, "--replay-file"),
          trailDir: str(p, "--trail-dir"), key, quiet: p.flags.has("--quiet"),
        });
      }
      case "demo": {
        const json = p.flags.has("--json");
        const r = await demo({ fast: json || p.flags.has("--fast"), quiet: json, save: !p.flags.has("--no-save"), key, trailDir: str(p, "--trail-dir") });
        if (json) console.log(JSON.stringify(r));
        return r.trailOk && r.tamperCaught ? 0 : 1;
      }
      case "trail": {
        const target = p.rest[0] ? resolve(p.rest[0]) : str(p, "--trail-dir") ?? trailsDir();
        const dir = target.endsWith(".jsonl") ? dirname(target) : target;
        const { id } = await signingIdentity(key);
        const peersFile = join(vernotHome(), "peers.json");
        const pinned = readJsonOr<Array<{ key_id: string }>>(peersFile, []).map((x) => x.key_id);
        const { url } = await startViewer({ dir, port: Number(str(p, "--port") ?? 4321), trustedKeyIds: [publicKeyJson(id).key_id, ...pinned] });
        const open = target.endsWith(".jsonl") ? `${url}?trail=${encodeURIComponent(basename(target))}` : url;
        console.log(`VERNOT trail viewer: ${open}  (local only; Ctrl+C to stop)`);
        return await new Promise<number>(() => {});
      }
      case "export": {
        const file = p.rest[0] ? resolve(p.rest[0]) : latestTrail(str(p, "--trail-dir") ?? trailsDir());
        const withValues = p.flags.has("--with-values");
        const trace = makeTrace(file, withValues);
        const check = await checkTrace(trace);
        if (!check.ok) { console.error(`vernot: ${basename(file)} does not verify, not exported: ${check.problems.join("; ")}`); return 1; }
        const out = str(p, "-o") ?? str(p, "--out") ?? basename(file).replace(/\.jsonl$/, withValues ? ".trace-full.json" : ".trace.json");
        try { writeJsonNew(out, JSON.stringify(trace, null, 2)); }
        catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") { console.error(`vernot: ${out} exists`); return 1; } throw e; }
        console.log(`wrote ${out}: ${trace.records.length} signed records${withValues ? " with argument and output values" : ", values removed (tool names, order, errors and timing stay)"}`);
        console.log(`check it: npx @vernotprotocol/mcp verify ${out} --key-id ${trace.signer.key_id}`);
        return 0;
      }
      case "verify": {
        if (!p.rest[0]) { console.error("vernot: usage: verify <trace.json> [--key-id <hex>]"); return 2; }
        const trace = JSON.parse(readFileSync(p.rest[0], "utf8")) as Trace;
        if (trace && ("vernot_job_record" in trace || "vernot_job" in trace)) return await printVerified(p.rest[0], str(p, "--key-id")?.split(",") ?? [], (l) => console.log(l));
        const r = await checkTrace(trace, str(p, "--key-id"));
        if (r.ok) {
          console.log(`✓ ${r.records} records verify and chain, signed by ${r.key_id}${trace.redacted ? " (values removed)" : ""}`);
          if (!str(p, "--key-id")) console.log("  This proves the records are intact under that key. Compare the key id with one you got from its owner, or pass --key-id.");
          if (r.unansweredCalls.length) console.log(`  ${r.unansweredCalls.length} call(s) have no result (the run stopped first)`);
          return 0;
        }
        console.log(`✗ does not verify: ${r.problems.join("; ")}`);
        return 1;
      }
      case "agreement": return await agreementCommand(p.rest, (l) => console.log(l));
      case "peer": {
        // Pinning is a person's decision, so it is a command, never an MCP tool a model could call.
        const file = join(vernotHome(), "peers.json");
        const list = readJsonOr<Array<{ key_id: string; public_key: string; name?: string }>>(file, []);
        if (p.rest[0] === "list") { console.log(JSON.stringify(list, null, 2)); return 0; }
        if (p.rest[0] === "remove" && p.rest[1] && !p.rest[2]) {
          // Takes effect on the next vernot_verify call: the server reads peers.json on every call.
          const next = list.filter((x) => x.key_id !== p.rest[1]);
          if (next.length === list.length) { console.error(`vernot: ${p.rest[1]} is not pinned; see: peer list`); return 1; }
          writeJsonAtomic(file, next);
          console.log(`removed ${p.rest[1]} from ${file}; vernot_verify no longer trusts it`);
          return 0;
        }
        if (p.rest[0] !== "add" || !p.rest[1] || !p.rest[2]) { console.error("vernot: usage: peer add <key_id> <public_key> [--name <n>] | peer remove <key_id> | peer list"); return 2; }
        const keyIdHex = p.rest[1], pk = unb64any(p.rest[2]);
        if (!/^[0-9a-f]{64}$/.test(keyIdHex) || (await keyId(pk)) !== keyIdHex) { console.error("vernot: that public key does not hash to that key_id; check both with the sender"); return 1; }
        const entry = { key_id: keyIdHex, public_key: Buffer.from(pk).toString("base64url"), ...(str(p, "--name") ? { name: str(p, "--name")! } : {}) };
        const next = [...list.filter((x) => x.key_id !== keyIdHex), entry];
        mkdirSync(vernotHome(), { recursive: true, mode: 0o700 });
        writeJsonAtomic(file, next);
        console.log(`pinned ${keyIdHex}${entry.name ? ` (${entry.name})` : ""} in ${file}`);
        return 0;
      }
      case "setup": {
        if (p.rest[1]) { console.error("vernot: usage: setup [code]"); return 2; }
        if (!p.rest[0]) return await install(str(p, "--name"), str(p, "--api"), !p.flags.has("--no-browser"), { add: p.flags.has("--add") || undefined, wait: p.flags.has("--wait") });
        return await setup(p.rest[0], str(p, "--api"), { add: p.flags.has("--add"), wait: p.flags.has("--wait") || Boolean(process.stdin.isTTY && process.stdout.isTTY) });
      }
      case "add": return await add(str(p, "--agent"), str(p, "--api"), p.flags.has("--replace"));
      case "check": return await check(str(p, "--agent"), str(p, "--api"));
      case "host": {
        if (!p.rest[0] || p.rest[1]) { console.error("vernot: usage: host <github|vercel|fly|file> [--agent <name>]"); return 2; }
        return await hostKeys(p.rest[0], str(p, "--agent"), str(p, "--api"), { ask: process.stdin.isTTY && process.stdout.isTTY ? terminal : null });
      }
      case "renew": case "live": case "test": {
        if (p.rest[0]) { console.error(`vernot: usage: ${cmd} [--agent <name>]`); return 2; }
        return await change(cmd === "renew" ? "renew" : cmd === "live" ? "go_live" : "go_test", str(p, "--agent"), str(p, "--api"), !p.flags.has("--no-browser"), { wait: p.flags.has("--wait") });
      }
      case "update": {
        if (p.rest[0]) { console.error("vernot: usage: update"); return 2; }
        return await update();
      }
      case "receipt": return await receipt(str(p, "--agent"), str(p, "--api"));
      case "cloud": {
        const [sub, arg] = p.rest;
        const n = (k: string) => { const v = str(p, k); return v === undefined ? undefined : Number(v); };
        const ent = () => {
          const e: Record<string, unknown> = {};
          if (n("--stamps") !== undefined) e.expected_stamps = n("--stamps");
          if (n("--agents") !== undefined) e.protected_agents = n("--agents");
          if (str(p, "--support")) e.support = str(p, "--support");
          return e;
        };
        const billing = str(p, "--billing") === "invoice" ? "invoice" as const : "card" as const;
        let r: cloud.CloudResult;
        if (sub === "signup" && arg) r = await cloud.signup({ email: arg, name: str(p, "--name"), company: str(p, "--company"), building: str(p, "--building"), agent_name: str(p, "--agent-name") });
        else if (sub === "prices") r = Object.keys(ent()).length ? await cloud.quote(ent(), billing) : await cloud.prices();
        else if (sub === "upgrade" && arg) {
          if (!(cloud.PRODUCTS as readonly string[]).includes(arg)) { console.error(`vernot: upgrade takes ${cloud.PRODUCTS.join(", ")}`); return 2; }
          const product = arg as cloud.Product;
          r = await cloud.upgrade({
            product, note: str(p, "--note"), agent_name: str(p, "--agent-name"),
            ...(product === "enterprise" ? { input: ent(), billing } : {}),
            ...(product === "payg" && n("--cap") !== undefined ? { monthly_cap: n("--cap") } : {}),
          });
        } else if (sub === "register" && arg) {
          const cls = str(p, "--custody"), proof = str(p, "--proof");
          if (!cls && (proof || str(p, "--custody-kind"))) { console.error("vernot: --proof and --custody-kind need --custody"); return 2; }
          const custody = cls ? { class: cls, ...(str(p, "--custody-kind") ? { kind: str(p, "--custody-kind") } : {}), ...(proof ? { evidence: JSON.parse(readFileSync(proof, "utf8")) } : {}) } as CustodyClaim : undefined;
          r = await registerKey({ agent_name: arg, kms: str(p, "--kms"), ...(custody ? { custody } : {}) });
        } else if (sub === "challenge" && arg) {
          const cls = str(p, "--custody") ?? "bound";
          if (cls !== "bound" && cls !== "resident") { console.error("vernot: challenge takes --custody bound or resident"); return 2; }
          r = await custodyChallenge({ agent_name: arg, class: cls, kms: str(p, "--kms") });
        } else if (sub === "custody") {
          if (arg && !/^[0-9a-f]{64}$/i.test(arg)) { console.error("vernot: a key_id is 64 hex characters"); return 2; }
          r = await custodyCheck({ key_id: arg, kms: str(p, "--kms") });
        } else if (sub === "status") r = await cloud.upgradeStatus();
        else if (sub === "withdraw") r = await cloud.withdraw();
        else { console.error("vernot: usage: cloud signup <email> | cloud register <agent-name> | cloud challenge <agent-name> | cloud custody [key_id] | cloud prices | cloud upgrade <enterprise|payg|badge|review> | cloud status | cloud withdraw"); return 2; }
        const msg = typeof r.body.message === "string" ? r.body.message : typeof r.body.next === "string" ? r.body.next : null;
        if (msg) console.error(msg);
        if (typeof r.body.review_url === "string") console.error(`The person confirms and pays here: ${r.body.review_url}`);
        console.log(JSON.stringify(r.body, null, 2));
        return r.ok ? 0 : 1;
      }
      case "key": {
        const { id, source } = await signingIdentity(key);
        console.log(JSON.stringify({ ...publicKeyJson(id), source }, null, 2));
        return 0;
      }
    }
  } catch (e) {
    console.error(`vernot: ${(e as Error).message}`);
    return 1;
  }
  console.error(HELP);
  return 2;
}
