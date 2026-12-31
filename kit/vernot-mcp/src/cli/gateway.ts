// SPDX-License-Identifier: Apache-2.0
/** `gateway`: sets up a VERNOT Cloud gateway on this computer with one approval in the browser. The work is in ../gateway.ts. */
import { apiUrl } from "../cloud.js";
import { join } from "node:path";
import { DEFAULT_NAME, FULL_PROTECTION, GatewayError, ONLY_WATCHING, RECEIPTS_COST, WHAT_ON_DOES, runProgram, askApproval, awaitApproval, checkPlan, commands, gatewaysDir, headline, install, isAddress, nodeProblem, toolFrom, type GatewayDeps, type GatewayPlan } from "../gateway.js";
import { openBrowser, terminal } from "./install.js";

export const GATEWAY_USAGE = `usage: gateway [--name <name>] [--tool <name>=<url or command>] [--key <tool>:<VARIABLE>] [--env <tool>:<VARIABLE>] [--agent <name>] [--receipts] [--no-browser]
  With no --tool it asks a few questions. --tool, --key and --env can be given more than once.
  --receipts: make a receipt in VERNOT Cloud for each call through the gateway. It uses receipts of your plan.
  Example: npx @vernotprotocol/mcp gateway --name "Office" --tool bank=http://localhost:9100/mcp`;

export interface GatewayIo extends GatewayDeps { say?: (s: string) => void; ask?: ((q: string) => Promise<string>) | null; open?: (url: string) => void }

const stopHere = (m: string): never => { throw new GatewayError("bad_option", m); };

export async function gateway(argv: string[], io: GatewayIo = {}): Promise<number> {
  const say = io.say ?? console.log, ask = io.ask !== undefined ? io.ask : process.stdin.isTTY && process.stdout.isTTY ? terminal : null;
  let name = "", browser = true, wait = false, receipts = false;
  const tools: string[] = [], more: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--no-browser") browser = false;
    else if (a === "--wait") wait = true;
    else if (a === "--receipts") receipts = true;
    else if (["--name", "--tool", "--key", "--env", "--agent"].includes(a) && argv[i + 1] && !argv[i + 1].startsWith("--")) {
      const v = argv[++i];
      if (a === "--name") name = v; else if (a === "--tool") tools.push(v); else more.push(a, v);
    } else { say(a === "--help" || a === "-h" ? GATEWAY_USAGE : `vernot: ${a} is not an option here, or needs a value\n${GATEWAY_USAGE}`); return a === "--help" || a === "-h" ? 0 : 2; }
  }
  try {
    const old = nodeProblem();
    if (old) { say(old); return 1; }
    if (!ask && !(wait && tools.length)) {
      say(`A person runs this in a terminal window: npx @vernotprotocol/mcp gateway\nFrom a chat, use the tool vernot_gateway_setup of the VERNOT MCP server. In a script, add --wait and at least one --tool.`);
      return 2;
    }
    say(`This sets up a VERNOT Cloud gateway on this computer. Your agent's calls to a tool then go through it,
so you can set rules, approve a call, and stop an agent.

  1. You approve once in your browser.
  2. The gateway is downloaded from ${apiUrl(io.env)} and checked.
  3. It goes in a new folder in ${gatewaysDir(io.home)}.${tools.length ? "" : " Your agent's app is changed only if you say yes."}
  4. It starts, shows in your dashboard, and a made up agent is stopped once to check that Stop works.
`);
    const plan: GatewayPlan = { name: name.trim(), tools: tools.map(toolFrom), more, guided: !tools.length, client: "VERNOT gateway command" };
    // Said now, not after the approval.
    const signed = new Set<string>();
    for (let i = 0; i < more.length; i += 2) {
      const [flag, v] = [more[i], more[i + 1]], m = /^([a-z0-9_-]+):([A-Za-z_][A-Za-z0-9_]*)(:[A-Za-z0-9-]+)?$/.exec(v), t = plan.tools.find((x) => x.name === m?.[1]);
      if (flag === "--agent") { if (v.length > 256 || /[\p{C}\p{Zl}\p{Zp}]/u.test(v)) stopHere("--agent: a name has at most 256 characters and no invisible ones."); continue; }
      if (!plan.tools.length) stopHere(`${flag} goes with --tool. Without one the gateway asks its questions here.`);
      if (!m || !t || (flag === "--env" && (m[3] ))) return stopHere(`Write ${flag} as <tool>:<VARIABLE>, with a tool you named, for example ${flag} bank:BANK_KEY`);
      if (/^(VERNOT_.*|PORT|HOST)$/i.test(m[2])) stopHere(`${flag} ${t.name}:${m[2]}: the gateway uses ${m[2]} itself. Give the variable another name.`);
      if (isAddress(t.run) !== (flag === "--key")) stopHere(flag === "--key" ? `${t.name} runs on this computer, so it gets its key with --env ${t.name}:${m[2]}` : `${t.name} is an address. To sign in there, write --key ${t.name}:${m[2]}`);
      if (flag === "--key" && new URL(t.run).protocol === "http:" && !/^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(new URL(t.run).hostname)) stopHere(`${t.name} has a plain http address, so anyone on the way could read the key. Use its https address.`);
      if (!(io.env ?? process.env)[m[2]]) stopHere(`${t.name} needs ${m[2]}, and it is not set here. Set it, then run this again.`);
      if (flag === "--env") continue;
      if (signed.has(t.name)) stopHere(`--key: ${t.name} has a key already.`);
      signed.add(t.name);
      if (m[3] && (m[3].length > 65 || /^:(accept|connection|content-.*|cookie|host|mcp-.*|te|trailer|transfer-encoding|upgrade|vernot-.*)$/i.test(m[3]))) stopHere(`--key ${v}: a key can't go in that header. Name one such as x-api-key.`);
      if (!/^[\x21-\x7e]+$/.test((io.env ?? process.env)[m[2]]!)) stopHere(`${m[2]} holds a space or a character a key can't have. Copy the key again.`);
    }
    if (!plan.name) plan.name = (ask ? (await ask(`Name this gateway (${DEFAULT_NAME}): `)).trim() : "") || DEFAULT_NAME;
    checkPlan(plan);
    if (ask && !receipts) receipts = /^y(es)?$/i.test((await ask(`Calls through a gateway get no receipt unless you want one. ${RECEIPTS_COST}\nMake a receipt for each call? You can turn it on later. (y/N): `)).trim());
    if (receipts) plan.receipts = true;
    const w = await askApproval(plan, io);
    say(`\n  ${browser ? "Opening" : "Open"} ${w.link}\n  Your code: ${w.code}\n\nSign in as an owner or admin, and approve if the page shows this same code.`);
    if (browser) (io.open ?? openBrowser)(w.link);
    const a = (await awaitApproval(w, w.until, io))!;
    say(`\nApproved.${a.name.replace(/\W+/g, "") === plan.name.replace(/\W+/g, "") ? "" : ` Another gateway has that name, so this one is called ${a.name}.`}`);
    const r = await install(plan, w, a, (s) => say(`${s} ...`), io), c = commands(r);
    say(`\n${headline(r)}.`);
    say(r.stop.ok ? `The gateway refused a test agent ${r.stop.seconds} ${r.stop.seconds === 1 ? "second" : "seconds"} after it was stopped in VERNOT Cloud.` : r.stop.why!);
    if (!plan.guided) say(`
Put it in front of your agent. For Claude Code, in place of the tool's own entry:
${c.connect.map((l) => `  ${l}`).join("\n")}`);
    if (r.receipts !== null) say(r.receipts ? `\nEach call through it gets a receipt in your dashboard. ${RECEIPTS_COST}` : `\nCalls through it get no receipt. ${RECEIPTS_COST}\nTo turn them on: ${c.receipts}`);
    else if (receipts) say("\nThis version of the gateway can't turn receipts on by itself, so calls through it get none.");
    if (!r.on) {
      say(`\n${ONLY_WATCHING}\n${WHAT_ON_DOES}`);
      let on = false;
      if (ask && c.on && r.linked) {
        if (/^y(es)?$/i.test((await ask("Turn protection on now? (y/N): ")).trim())) {
          const over = c.askOver && !plan.guided ? (await ask("Ask you before payments over how many dollars? Type a number such as 500, or press Enter to be asked every time: ")).trim().replace(/^\$|[,\s]|dollars?$/gi, "") : "";
          const t = await (io.run ?? runProgram)([join(r.dir, "gateway.mjs"), "rules", r.dir, "--on", ...(over ? ["--ask-over", over] : []), "--yes"], { env: io.env ?? process.env, cwd: r.dir, show: true, ms: 60_000 });
          on = t.code === 0;
          say(on ? "Protection is on." : "Protection is not on.");
        } else say("Not turned on: it only watches.");
      }
      if (!on) say(c.on ? `To turn it on later:\n  ${c.on}${c.askOver && !plan.guided ? `\nEvery payment then waits for your yes. To be asked only over 500 dollars:\n  ${c.askOver}` : ""}` : `To turn it on, add the line "Turn the rules on" to ${r.dir}/rules.txt, then run:\n  ${c.rules}`);
    }
    say(`
To say yes from your phone or the dashboard, with a passkey:
  ${c.phone}
Or in a terminal:          ${c.approve}
To close the gateway:      ${c.close}

Only calls sent through the gateway are covered. ${FULL_PROTECTION}`);
    return r.linked && r.stop.ok ? 0 : 1;
  } catch (e) {
    if (!(e instanceof GatewayError)) throw e;
    say(e.message);
    return 1;
  }
}
