// SPDX-License-Identifier: Apache-2.0
// Runs the built nodes inside the real flowise-components: the chatflow Tool Agent with a scripted model on a local
// server, and the agentflow Tool node.  FLOWISE_DIR=/folder/with/flowise-components/installed node test/live/run.mjs
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { cpSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const kit = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fc = join(process.env.FLOWISE_DIR ?? process.cwd(), "node_modules/flowise-components");
cpSync(join(kit, "dist"), join(fc, "dist"), { recursive: true });
const require = createRequire(join(fc, "dist/nodes/index.js"));
process.env.FLOWISE_VERNOT_DIR = mkdtempSync(join(tmpdir(), "flowise-vernot-"));
const check = (ok, what, extra = "") => { console.log(ok ? "PASS" : "FAIL", what, ok ? "" : extra); if (!ok) process.exitCode = 1; };
const load = (p) => new (require(join(fc, "dist", p)).nodeClass)();

let turns = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; }).on("end", () => {
    turns.push(body);
    const first = turns.length === 1;
    const message = first
      ? { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "issue_refund", arguments: '{"orderId":"A-1042"}' } }] }
      : { role: "assistant", content: "Refunded." };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "c", object: "chat.completion", created: 1, model: "scripted", choices: [{ index: 0, message, finish_reason: first ? "tool_calls" : "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

const { DynamicStructuredTool } = require("@langchain/core/tools");
const { ChatOpenAI } = require("@langchain/openai");
const { z } = require("zod");
const ran = [];
const refund = new DynamicStructuredTool({ name: "issue_refund", description: "Refund an order", schema: z.object({ orderId: z.string() }), func: async (a) => { ran.push(a); return `refunded ${a.orderId}`; } });
const options = { chatflowid: "f1", chatId: "c1", sessionId: "s1", logger: { info() {}, error() {}, warn() {}, verbose() {}, debug() {} } };

const signed = await load("nodes/tools/Vernot/VernotSignedTools.js").init({ inputs: { tools: [refund] } }, "", options);
check(signed[0] instanceof DynamicStructuredTool, "a signed tool is still a Flowise tool");
const model = new ChatOpenAI({ model: "scripted", apiKey: "test", streaming: false, maxRetries: 0, configuration: { baseURL: `http://127.0.0.1:${server.address().port}/v1` } });
const memory = { memoryKey: "chat_history", inputKey: "input", getChatMessages: async () => [], addChatMessages: async () => {}, clearChatMessages: async () => {} };
const agent = load("nodes/agents/ToolAgent/ToolAgent.js");
const nodeData = { id: "toolAgent_0", inputs: { tools: signed, model, memory, systemMessage: "You refund orders." } };
const answer = await agent.run(nodeData, "Refund A-1042", options).catch((e) => e);
check(ran.length === 1 && turns.at(-1)?.includes("refunded A-1042"), "the chatflow agent ran the tool and the model saw its result", String(answer?.stack ?? JSON.stringify(answer)));
const { parseTrail, publicRecord, verifyTrail, loadOrCreateIdentity } = await import("@vernotprotocol/sdk").catch(() => import(process.env.VERNOT_SDK));
const me = [publicRecord(await loadOrCreateIdentity(join(process.env.FLOWISE_VERNOT_DIR, "vernot-agent.json")))];
const dir = join(process.env.FLOWISE_VERNOT_DIR, "vernot-trails");
const recs = parseTrail(readFileSync(join(dir, readdirSync(dir)[0]), "utf8"));
check((await verifyTrail(recs, me)).ok && recs.map((r) => r.kind).join() === "tool_call,tool_result", "its trail file verifies");

const step = await load("nodes/agentflow/Tool/Tool.js").run({
  id: "tool_0", inputs: {
    toolAgentflowSelectedTool: "vernotSign", toolAgentflowSelectedToolConfig: {},
    toolInputArgs: [{ inputArgName: "toolName", inputArgValue: "issue_refund" }, { inputArgName: "toolArguments", inputArgValue: '{"orderId":"A-1042"}' }, { inputArgName: "toolResult", inputArgValue: "refunded" }],
  },
}, "", { ...options, agentflowRuntime: { state: {} }, componentNodes: { vernotSign: { filePath: join(fc, "dist/nodes/tools/Vernot/VernotSign.js"), label: "x", name: "vernotSign" } } }).catch((e) => e);
let out = {};
try { out = JSON.parse(step.output.content); } catch { /* reported below */ }
check(out.verified && out.answered && (await verifyTrail(out.records ?? [], me)).ok, "the agentflow Tool node signs a call and hands on the records", String(step?.stack ?? JSON.stringify(step)).slice(0, 800));

const refused = await load("nodes/tools/Vernot/VernotSignedTools.js").init({ inputs: { tools: [refund], requireStamp: true } }, "", options).catch((e) => e);
check(refused instanceof Error && ran.length === 1, "requiring stamps without an API key is refused before any tool runs");
server.close();
