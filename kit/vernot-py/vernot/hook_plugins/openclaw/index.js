// SPDX-License-Identifier: Apache-2.0
// VERNOT recorder for OpenClaw. Sends each tool call and its result to `vernot hooks serve` on this
// computer, which signs them. It only records, unless that recorder is linked
// to VERNOT Cloud and someone pressed Stop on this agent there: then the call is refused.
import { Agent, request } from "node:http";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

const PORT = Number(process.env.VERNOT_HOOKS_PORT || 4322);
const TOKEN = process.env.VERNOT_HOOKS_TOKEN;
const DIRECT = new Agent(); // its own agent, so HTTP_PROXY is never used: this stays on this computer

// Always resolves, within about 5 seconds: OpenClaw blocks the tool when before_tool_call throws or times out.
function send(log, event) {
  return new Promise((resolve) => {
    const failed = (why) => {
      log?.warn?.(`vernot: a tool call was not recorded (${why}). Is \`vernot hooks serve\` running?`);
      resolve();
    };
    try {
      const body = Buffer.from(JSON.stringify({ agent: "openclaw", ...event }));
      const headers = { "Content-Type": "application/json", "Content-Length": body.length };
      if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
      const req = request({ host: "127.0.0.1", port: PORT, path: "/event", method: "POST", headers, agent: DIRECT, timeout: 5000 }, (res) => {
        let text = "";
        res.setEncoding("utf8").on("data", (part) => (text += part));
        res.on("end", () => {
          if (res.statusCode !== 200) return failed(`HTTP ${res.statusCode}`);
          try {
            resolve(JSON.parse(text).deny);
          } catch {
            failed("its answer was not JSON"); // not the parser's message: it can quote what was sent
          }
        });
        res.on("error", (e) => failed(e.message));
      });
      req.on("timeout", () => req.destroy(new Error("timed out")));
      req.on("error", (e) => failed(e.message));
      req.end(body);
    } catch (e) {
      failed(e.message);
    }
  });
}

export default definePluginEntry({
  id: "vernot",
  name: "VERNOT",
  description: "Records tool calls to a signed trail on this computer.",
  register(api) {
    const session = (event, ctx) => ctx?.sessionId ?? event.sessionId ?? ctx?.sessionKey ?? "openclaw";
    const base = (event, ctx) => ({ session: session(event, ctx), id: event.toolCallId, tool: event.toolName, args: event.params });
    api.on("before_tool_call", async (event, ctx) => {
      const stopped = await send(api.logger, { event: "call", ...base(event, ctx) });
      if (stopped) return { block: true, blockReason: stopped };
    });
    api.on("after_tool_call", async (event, ctx) => {
      const outcome = event.error ? { error: String(event.error) } : { output: event.result };
      await send(api.logger, { event: "result", ...base(event, ctx), ...outcome });
    });
    api.on("session_end", async (event, ctx) => {
      await send(api.logger, { event: "end", session: session(event, ctx) });
    });
  },
});
