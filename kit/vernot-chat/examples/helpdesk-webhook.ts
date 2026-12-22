// SPDX-License-Identifier: Apache-2.0
// Sign the messages of a help desk conversation (Intercom, Zendesk and similar) as they arrive by webhook.
// `parse` is YOURS: it checks the platform's request signature and maps its payload to ChatEvent. The payload below is
// an ILLUSTRATIVE shape, not a copy of any platform's. Check each field against the platform's webhook docs.
import { createServer } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createIdentity } from "@vernotprotocol/sdk";
import { chatWebhook, MemoryConversationStore, type ChatEvent } from "@vernotprotocol/chat";

const SECRET = process.env.WEBHOOK_SECRET ?? "dev-secret";
const store = new MemoryConversationStore();     // use a database in real life: load() and append() are all it needs

const hook = chatWebhook({
  agent: await createIdentity(),
  model: { provider: "anthropic", model: "claude-sonnet-5-5" },
  store,
  parse: (body, headers) => {
    const raw = JSON.stringify(body);            // real code: verify against the RAW request body
    const want = createHmac("sha256", SECRET).update(raw).digest("hex");
    const got = headers["x-signature"] ?? "";
    if (got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) return undefined;
    const b = body as { conversation: { id: string; state: string }; message: { id: string; author: "user" | "admin" | "bot"; text: string; created_at: string } };
    const role: ChatEvent["role"] = b.message.author === "user" ? "customer" : b.message.author === "admin" ? "human_agent" : "bot";
    return [{ conversationId: b.conversation.id, role, text: b.message.text, id: b.message.id, ts: b.message.created_at, closed: b.conversation.state === "closed" }];
  },
  onClosed: (id, records, ok) => console.log(`conversation ${id} sealed, ${records.length} records, verified: ${ok}`),
});

createServer((req, res) => {
  let data = "";
  req.on("data", (c) => (data += c));
  req.on("end", async () => {
    const r = await hook(JSON.parse(data || "null"), { "x-signature": req.headers["x-signature"] as string | undefined });
    res.writeHead(r.status, { "content-type": "application/json" }).end(JSON.stringify(r.body));
  });
}).listen(8787);
