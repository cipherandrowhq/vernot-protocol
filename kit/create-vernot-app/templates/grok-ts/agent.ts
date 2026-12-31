// VERNOT + Grok: every model call and tool call is signed, then checked offline.
// npm start runs this file. Set XAI_API_KEY to talk to xAI; without it a built-in stand-in answers.
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import OpenAI from "openai";
import {
  loadOrCreateIdentity, publicRecord, vernot, Trail, TrailFile, verifyTrail, loadTrail, registerAgentKey, Stamper,
  withVernotGrok, runGrokToolCalls, XAI_BASE_URL, type TrailRecord,
} from "@vernotprotocol/sdk";

const env = process.env;
const API_URL = env.VERNOT_API_URL ?? "https://api.vernot.dev";
const MODEL = env.XAI_MODEL ?? "grok-4.7"; // current names: https://docs.x.ai
const short = (s: string) => (s.length > 20 ? `${s.slice(0, 12)}...${s.slice(-6)}` : s);
const userKeyDir = env.VERNOT_CONFIG_DIR
  || (process.platform === "win32" && env.APPDATA ? join(env.APPDATA, "vernot") : join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "vernot"));
const readKey = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim() : "");
// A saved key goes only to VERNOT Cloud or this computer. For any other address, set VERNOT_API_KEY.
const savedKeyOk = new URL(API_URL).origin === "https://api.vernot.dev" || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(API_URL).hostname);
// Made with --offline: nothing goes to VERNOT Cloud from this folder, whatever key is around.
const OFFLINE = existsSync(join(process.cwd(), ".vernot", "offline"));
const API_KEY = OFFLINE ? "" : env.VERNOT_API_KEY || (savedKeyOk ? readKey(join(userKeyDir, "api-key")) || readKey(join(process.cwd(), ".vernot", "api-key")) : "");

// 1. The agent's key, kept in .vernot/identity.json.
const me = await loadOrCreateIdentity(join(process.cwd(), ".vernot", "identity.json"));
console.log(`\n1. Agent key ${me.alg}, key_id ${short(me.keyId)}`);

// 2. Optional: with a VERNOT API key, register the key and stamp each record (hosted receipts).
let stamper: Stamper | undefined;
if (API_KEY) {
  const reg = await registerAgentKey({ apiUrl: API_URL, apiKey: API_KEY, identity: me, agentId: `grok-quickstart-${me.keyId.slice(0, 12)}` });
  if (reg.status === "failed") console.log(`   Could not register the key: ${reg.error}`);
  else stamper = new Stamper({ apiUrl: API_URL, apiKey: API_KEY, signerPublicKey: me.publicKey });
}

// 3. Your Grok client, wrapped. This is the whole change: the client and the trail.
const file = "trail.jsonl";
writeFileSync(file, "");
const saved = new TrailFile(file); // keeps each signed record even if the program stops before its stamp comes back
const trail = new Trail(vernot({ identity: me, peers: [] }), {
  stamper, stamp: stamper ? "required" : "best_effort", onSigned: saved.signed, onRecord: saved.add,
});
const live = Boolean(env.XAI_API_KEY);
const grok = withVernotGrok(new OpenAI({ baseURL: XAI_BASE_URL, apiKey: env.XAI_API_KEY ?? "demo", ...(live ? {} : { fetch: standIn as typeof fetch }) }), trail);

const tools = [{ type: "function" as const, function: { name: "quote", description: "Price a freight lane",
  parameters: { type: "object", properties: { lane: { type: "string" }, miles: { type: "number" } }, required: ["lane", "miles"] } } }];
const handlers = { quote: async ({ lane, miles }: { lane: string; miles: number }) => `${lane}: $${(2.15 * miles).toFixed(2)}` };

const messages: any[] = [{ role: "user", content: "Quote lane CHI-DAL, 1000 miles." }];
console.log(`2. Asking Grok (${live ? MODEL + " on xAI" : "built-in stand-in, no XAI_API_KEY set"})`);
for (let turn = 0; turn < 4; turn++) {
  const res = await grok.chat.completions.create({ model: MODEL, messages, tools });
  const msg = res.choices[0].message;
  messages.push(msg);
  if (!msg.tool_calls?.length) { console.log(`   Grok: ${msg.content}`); break; }
  messages.push(...await runGrokToolCalls(trail, res, handlers));
}
await trail.seal();
await trail.flush();
saved.flush(); // throws if a record could not be saved
console.log(`   Signed ${trail.records.length} records (model calls, tool call, results, close) into ${file}`);

// 4. Check the file offline, the way an auditor would. Only the public key is needed.
const records: TrailRecord[] = loadTrail(file);
const report = await verifyTrail(records, [publicRecord(me)], { requireSealed: true });
console.log(`3. Checked offline: ${report.ok ? "OK" : "FAILED " + report.problems.join("; ")}, ${report.records} records, sealed, signed by ${short(report.signer)}`);

// 5. Change one value in a copy. The check refuses it.
const forged = structuredClone(records);
const wire = Buffer.from((forged[0].envelope as { wire: string }).wire, "base64url");
const at = wire.indexOf(Buffer.from("1000"));
if (at >= 0) wire[at] = "9".charCodeAt(0);
(forged[0].envelope as { wire: string }).wire = wire.toString("base64url");
const bad = await verifyTrail(forged, [publicRecord(me)], { requireSealed: true });
console.log(`4. Changed 1000 miles to 9000 in a copy: ${bad.ok ? "NOT caught" : "rejected, as it should be (" + bad.problems[0] + ")"}`);

const stamped = records.filter((r) => r.stamp?.status === "stamped").length;
console.log(stamped ? `5. Stamped ${stamped} of ${records.length} records with VERNOT Cloud.` : OFFLINE ? "5. Offline: nothing was sent to VERNOT Cloud. For hosted receipts, delete the file .vernot/offline and run this again."
  : "5. No hosted receipts: set VERNOT_API_KEY (free account, no card: https://dash.vernot.dev/account/).");
console.log("\nNext: https://vernot.dev/blog/grok-xai-agents-signed-tool-calls.html\n");
if (!report.ok || bad.ok) process.exit(1);

// The stand-in for xAI used when no XAI_API_KEY is set: first reply asks for the tool, second answers.
async function standIn(_url: unknown, init: { body?: BodyInit | null }): Promise<Response> {
  const body = JSON.parse(String(init.body));
  const done = body.messages.some((m: { role: string }) => m.role === "tool");
  const message = done
    ? { role: "assistant", content: "CHI-DAL for 1000 miles is $2150.00." }
    : { role: "assistant", content: null, tool_calls: [{ id: "call_demo1", type: "function", function: { name: "quote", arguments: '{"lane":"CHI-DAL","miles":1000}' } }] };
  return new Response(JSON.stringify({ id: "demo", object: "chat.completion", created: 1, model: body.model,
    choices: [{ index: 0, message, finish_reason: done ? "stop" : "tool_calls" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }),
    { headers: { "content-type": "application/json" } });
}
