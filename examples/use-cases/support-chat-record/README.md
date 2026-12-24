# Support chat record: sign what the agent was given and what it said

**Problem:** a customer says your support chatbot promised a refund. Your transcript is your own word, and it does not show what the model was given before it answered.
**What this does:** one hash-chained, signed trail per conversation: the customer's message, the system prompt's hash, retrieved documents (source and hash), tool results and the answer. Redactable: share a copy with no text that still verifies.

Status: `@vernotprotocol/chat` 0.1.0 on npm. Tested with the Vercel AI SDK and help desk webhooks, not on a live help desk. It records; it does not block anything.

```ts
const chat = new ChatRecorder({ agent, conversationId: "conv-1042", model: { provider: "anthropic", model: "claude-sonnet-5-5" } });
const model = wrapLanguageModel({ model: anthropic("claude-sonnet-5-5"), middleware: vernotChat(chat) });   // Vercel AI SDK
```

See the package README for the rest (closing the record, redaction, help desk webhooks).

Guide: https://vernot.dev/blog/signed-chat-agent-conversations-customer-support.html
