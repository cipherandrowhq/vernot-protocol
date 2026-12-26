import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import WebSocket from "ws";
import { loadOrCreateIdentity } from "@vernotprotocol/sdk";
import { VoiceHub, deepgramSession } from "@vernotprotocol/voice";

const hub = new VoiceHub({
  // the agent's signing key, made on the first run
  agent: await loadOrCreateIdentity(),
  tools: {
    add_item: { run: async ({ item, count }) => ({ added: item, count }) },
  },
  // Runs once, when the call has ended and its record is closed.
  onClosed: (callId, call) => {
    // to share: hashes only
    writeFileSync(
      `record-${call.id}.json`,
      JSON.stringify({ records: call.shareable, keys: call.keys }),
    );
    // to keep private: the arguments and results too
    writeFileSync(
      `private-${call.id}.json`,
      JSON.stringify({ records: call.records, keys: call.keys }),
    );
    console.log("saved", call.id, call.report.ok ? "checks out" : "problem");
  },
});

const url =
  process.env.DEEPGRAM_AGENT_URL ??
  "wss://agent.deepgram.com/v1/agent/converse";
const ws = new WebSocket(url, {
  headers: { authorization: `Token ${process.env.DEEPGRAM_API_KEY}` },
});
// your own id: the socket has none
const session = deepgramSession(hub, randomUUID());

ws.on("open", () =>
  ws.send(
    JSON.stringify({
      type: "Settings",
      audio: {
        input: { encoding: "linear16", sample_rate: 16000 },
        output: { encoding: "linear16", sample_rate: 16000, container: "none" },
      },
      agent: {
        listen: { provider: { type: "deepgram", model: "nova-3" } },
        think: {
          provider: { type: "open_ai", model: "gpt-4o-mini" },
          prompt:
            "You take food orders. Use add_item for each thing the caller wants.",
          functions: [
            {
              name: "add_item",
              description: "Add an item to the order.",
              parameters: {
                type: "object",
                properties: {
                  item: { type: "string" },
                  count: { type: "number" },
                },
                required: ["item", "count"],
              },
            },
          ],
        },
        speak: { provider: { type: "deepgram", model: "aura-2-thalia-en" } },
      },
    }),
  ),
);

ws.on("message", async (data, isBinary) => {
  // the agent's voice
  if (isBinary) return playToCaller(data);
  for (const out of await session.handle(JSON.parse(String(data))))
    ws.send(JSON.stringify(out));
});
// closes the record
ws.on("close", () => session.end());

// Connect these to your phone line, browser or speaker.
function playToCaller(audio) {}
export const sendCallerAudio = (audio) => ws.send(audio);
