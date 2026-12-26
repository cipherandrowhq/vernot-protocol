import { writeFileSync } from "node:fs";
import express from "express";
import { loadOrCreateIdentity } from "@vernotprotocol/sdk";
import { VoiceHub, vapiHandler } from "@vernotprotocol/voice";

const token = process.env.VAPI_SERVER_TOKEN;
if (!token) throw new Error("set VAPI_SERVER_TOKEN");

const hub = new VoiceHub({
  // the agent's signing key, made on the first run
  agent: await loadOrCreateIdentity(),
  tools: {
    move_appointment: {
      run: async ({ booking, day }) => ({ booking, moved_to: day }),
    },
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

// verify is required: only requests with your token reach your tools.
const vapi = vapiHandler(hub, {
  verify: (headers) => headers.authorization === `Bearer ${token}`,
});

const app = express();
app.post("/vapi", express.json({ limit: "10mb" }), async (req, res) => {
  const reply = await vapi(req.body, req.headers);
  res.status(reply.status).json(reply.body);
});
app.listen(3000);
