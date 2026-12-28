// SPDX-License-Identifier: Apache-2.0
// VERNOT recorder for OpenCode 1 and 2. Sends each tool call and its result to `vernot hooks serve`
// on this computer, which signs them. It only records, unless that recorder is linked to VERNOT Cloud
// and someone pressed Stop on this agent there: then the call is refused.
import { Agent, request } from "node:http";

const PORT = Number(process.env.VERNOT_HOOKS_PORT || 4322);
const TOKEN = process.env.VERNOT_HOOKS_TOKEN;
const DIRECT = new Agent(); // its own agent, so HTTP_PROXY is never used: this stays on this computer
let warned = false;

function post(event) {
  return new Promise((resolve) => {
    const failed = (why) => {
      if (!warned) console.error(`vernot: a tool call was not recorded (${why}). Is \`vernot hooks serve\` running?`);
      warned = true;
      resolve();
    };
    try {
      const body = Buffer.from(JSON.stringify({ agent: "opencode", ...event }));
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

// OpenCode loads the plugin once per project, so each load keeps track of its own sessions.
function recorder() {
  const sessions = new Set();
  const pending = new Set();
  const open = new Set(); // calls that have no result yet
  const send = (event) => {
    sessions.add(event.session);
    const sent = post(event).finally(() => pending.delete(sent));
    pending.add(sent);
    return sent;
  };
  return {
    isOpen: (id) => open.has(id),
    async call(session, id, tool, args) {
      open.add(id);
      const stopped = await send({ event: "call", session, id, tool, args });
      if (stopped) throw new Error(stopped); // OpenCode does not run a tool whose "before" hook throws
    },
    result(session, id, tool, args, outcome) {
      open.delete(id);
      return send({ event: "result", session, id, tool, args, ...outcome });
    },
    // OpenCode is closing: let the last records arrive, then seal this load's trails.
    async close() {
      await Promise.all(pending);
      await Promise.all([...sessions].map((session) => post({ event: "end", session })));
      sessions.clear();
    },
  };
}

export default {
  id: "vernot",
  // OpenCode 1
  async server() {
    const r = recorder();
    return {
      "tool.execute.before": (input, output) => r.call(input.sessionID, input.callID, input.tool, output.args),
      "tool.execute.after": (input, output) =>
        r.result(input.sessionID, input.callID, input.tool, input.args, { output: output?.output ?? output }),
      // A call that failed or was refused has no "after" hook; it only shows up as an updated message part.
      event: async ({ event }) => {
        const part = event?.type === "message.part.updated" ? event.properties?.part : undefined;
        if (part?.type === "tool" && part.state?.status === "error" && r.isOpen(part.callID))
          await r.result(part.sessionID, part.callID, part.tool, part.state.input, { error: String(part.state.error) });
      },
      dispose: r.close,
    };
  },
  // OpenCode 2
  async setup(ctx) {
    const r = recorder();
    await ctx.tool.hook("execute.before", (e) => r.call(e.sessionID, e.id, e.tool, e.input));
    await ctx.tool.hook("execute.after", (e) =>
      r.result(e.sessionID, e.id, e.tool, e.input,
        e.status === "error" ? { error: e.error?.message ?? String(e.error) } : { output: e.result }));
    return r.close;
  },
};
