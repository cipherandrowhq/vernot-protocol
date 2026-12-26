import { writeFileSync } from "node:fs";
import express from "express";
import Retell from "retell-sdk";
import { loadOrCreateIdentity } from "@vernotprotocol/sdk";
import { VoiceHub, retellFunction, retellWebhook } from "@vernotprotocol/voice";

const apiKey = process.env.RETELL_API_KEY;
if (!apiKey) throw new Error("set RETELL_API_KEY");

const hub = new VoiceHub({
  // the agent's signing key, made on the first run
  agent: await loadOrCreateIdentity(),
  tools: {
    refund_order: {
      run: async ({ order, amount }) => ({ order, refunded: amount }),
    },
  },
  // your own limit, checked before the tool runs
  beforeTool: ({ name, args }) => {
    if (name === "refund_order" && !(args.amount <= 50))
      throw new Error("over the 50 dollar limit");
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

// Retell signs each request. Its own SDK checks that, over the raw body.
const verify = async (body, signature) =>
  !!signature && (await Retell.verify(body, apiKey, signature));
const fn = retellFunction(hub, { verify });
const events = retellWebhook(hub, { verify });

const app = express();
const raw = express.text({ type: "*/*", limit: "10mb" });
const route = (handler) => async (req, res) => {
  const reply = await handler(req.body, req.headers["x-retell-signature"]);
  res.status(reply.status).json(reply.body);
};
app.post("/retell/function", raw, route(fn));
app.post("/retell/events", raw, route(events));
app.listen(3000);
