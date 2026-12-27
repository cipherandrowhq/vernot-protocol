import { writeFileSync } from "node:fs";
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import {
  keyRecordToJson,
  loadOrCreateIdentity,
  publicRecord,
  Trail,
  vernotMastraTools,
} from "@vernotprotocol/sdk";
import { z } from "zod";

// the agent's signing key, made on the first run
const identity = await loadOrCreateIdentity();
const peers = [publicRecord(identity)];
const trail = new Trail({ identity, peers });

const cancelBooking = createTool({
  id: "cancelBooking",
  description: "Cancel one booking.",
  inputSchema: z.object({ booking: z.string() }),
  execute: async ({ booking }) => ({ booking, cancelled: true }),
});

const agent = new Agent({
  id: "bookings",
  name: "Bookings",
  instructions: "You manage bookings. Use the tools.",
  model: "openai/gpt-4.1-mini",
  tools: vernotMastraTools({ cancelBooking }, trail),
});

const answer = await agent.generate("Cancel booking B-310.");
// the final answer, signed too
await trail.output(answer.text);
// a closing record, so a missing ending shows
await trail.seal();

writeFileSync(
  "record.json",
  JSON.stringify({ records: trail.records, keys: peers.map(keyRecordToJson) }),
);
console.log(answer.text);
