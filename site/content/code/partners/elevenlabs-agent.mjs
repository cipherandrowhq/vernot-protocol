import { writeFileSync } from "node:fs";
import express from "express";
import { ElevenLabsClient } from "@elevenlabs/elevenlabs-js";
import { loadOrCreateIdentity } from "@vernotprotocol/sdk";
import {
  VoiceHub,
  elevenLabsPostCall,
  elevenLabsWebhookTool,
} from "@vernotprotocol/voice";

const { TOOL_TOKEN, ELEVENLABS_WEBHOOK_SECRET } = process.env;
if (!TOOL_TOKEN || !ELEVENLABS_WEBHOOK_SECRET)
  throw new Error("set TOOL_TOKEN and ELEVENLABS_WEBHOOK_SECRET");

const hub = new VoiceHub({
  // the agent's signing key, made on the first run
  agent: await loadOrCreateIdentity(),
  tools: {
    order_status: { run: async ({ order }) => ({ order, status: "shipped" }) },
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

// The tool: only requests with your token reach it.
const orderStatus = elevenLabsWebhookTool(hub, "order_status", {
  verify: (headers) => headers.authorization === `Bearer ${TOOL_TOKEN}`,
});

// The post call webhook closes the record. ElevenLabs' SDK checks its signature.
const { webhooks } = new ElevenLabsClient({ apiKey: "not-used-here" });
const postCall = elevenLabsPostCall(hub, {
  verify: (body, signature) =>
    webhooks.constructEvent(body, signature, ELEVENLABS_WEBHOOK_SECRET).then(
      () => true,
      () => false,
    ),
});

const app = express();
app.post("/tools/order_status", express.json(), async (req, res) => {
  const reply = await orderStatus(req.body, req.headers);
  res.status(reply.status).json(reply.body);
});
app.post(
  "/post-call",
  express.text({ type: "*/*", limit: "10mb" }),
  async (req, res) => {
    const reply = await postCall(req.body, req.headers["elevenlabs-signature"]);
    res.status(reply.status).json(reply.body);
  },
);
app.listen(3000);
