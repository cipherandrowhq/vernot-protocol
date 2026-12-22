# @vernotprotocol/chat

A signed, checkable record of a chat or support agent's conversation with a customer: each message, **what the agent was
given before it answered**, and what it said. One hash-chained trail per conversation, signed with ML-DSA-44, optionally
stamped by Vernot Cloud. Redactable: share a copy with no text that still verifies, or show one turn and hide the rest.

Guide: [Sign chatbot and support agent conversations](https://vernot.dev/blog/signed-chat-agent-conversations-customer-support.html)

It signs and stamps. It does not hold, approve or block anything (those are Vernot Cloud
agent controls).

## Try it

```sh
npm install @vernotprotocol/chat @vernotprotocol/sdk
```

Runs as is, with no account and no network: it signs, checks and prints.

```js
import { createIdentity, publicRecord } from "@vernotprotocol/sdk";
import { ChatRecorder, verifyConversation } from "@vernotprotocol/chat";

const agent = await createIdentity();
const chat = new ChatRecorder({ agent, conversationId: "conv-1", model: { provider: "example", model: "my-model" } });

chat.attach({ kind: "document", source: "kb/returns", text: "Refunds within 30 days." });   // what the agent was given
const turn = await chat.begin([{ kind: "user_message", source: "customer", text: "Can I get a refund?" }], { system: "You are Acme support." });
await turn.reply("Yes, you are inside 30 days.");
const { report, records } = await chat.end();

console.log("trail ok:", report.ok, "| verifies:", (await verifyConversation(records, [publicRecord(agent)])).ok);
```

## What is signed

| Record | Signed in the clear | In the digest (kept beside the record, removable) |
|---|---|---|
| Model call, **before** it answers | trail id, sequence, time, model provider and name, SHA-256 of the system prompt, SHA-256 of the full prompt | conversation id, turn number, each input: kind, source, SHA-256, size, and the text for the kinds you keep |
| Answer | pairing with the call above | role, text, time, finish reason, token counts |
| Customer or human agent message | trail id, sequence, time | role, text, platform message id |
| Closing record | record count | |

Inputs are: the customer's message, retrieved documents (RAG chunks, with source and hash), fetched web pages, and tool
results. By default the text of customer messages and tool results is kept in the record and documents and pages keep
source, hash and size only, so a receipt proves which page the agent saw without carrying it (`keepText` changes this).
The system prompt is only ever hashed.

## Use it

```ts
const chat = new ChatRecorder({ agent, conversationId: "conv-1042", model: { provider: "anthropic", model: "claude-sonnet-5-5" } });
const model = wrapLanguageModel({ model: anthropic("claude-sonnet-5-5"), middleware: vernotChat(chat) });   // Vercel AI SDK
chat.attach({ kind: "document", source: "kb/returns-2", text });     // retrieval: goes into the next model call's record
// ... generateText / streamText as usual ...
const { report, records } = await chat.end();                         // seal, check
```

Without the Vercel AI SDK: `const t = await chat.begin(inputs, { system, prompt }); ... await t.reply(text)`.
Help desk platforms: `chatWebhook({ agent, model, store, parse })` signs customer and human agent messages as they arrive
(`examples/helpdesk-webhook.ts`). Examples: `examples/`.

`verifyConversation(records, peers)` checks signatures, chain, pairing and the closing record. `redactConversation` drops
text. `discloseTurns(records, seqs)` keeps text for the records you name. `transcript(records)` reads the kept text.

## Red-team changes (see `test/adversarial.spec.ts`)

- **Per-input redaction.** Text is kept beside the call's record, one entry per input, not inside its signed digest. `discloseInputs(records, seq, [0])` shows one input and hides the rest; `discloseTurns` still shows a whole record. A call's record always shows every input's kind, size, source and meta: keep secrets out of `source` and `meta`.
- **Salted hashes.** Customer text and tool results are signed as a salted commitment; documents and pages keep a plain SHA-256 so a receipt identifies them. The prompt hash is salted per turn (`saltSystem: true` salts the system prompt hash too). A copy without text no longer lets someone confirm a guessed "yes", OTP or last four digits.
- **Conversation binding.** The trail id carries a short hash of the conversation id; `verifyConversation(records, peers, { conversationId })` checks it, also on redacted copies. Two trails can still share an id: pin the `head` you were given.
- **Webhooks.** A request is checked whole before anything is signed (unknown role, oversized message, too many events refuse all of it). A message id already in the store is not signed again, also after a restart. Events for one conversation run one at a time inside a process; several processes need a lock. `verifyHmacSignature` checks HMAC-SHA256 and a timestamp in constant time.
- **Streams.** An abort or a broken stream signs the partial answer as `incomplete`; `end()` signs any call still open the same way.
- **Limits** (`limits`): inputs per call, input size, hashed bytes per call, calls per conversation, message and answer size. Over the limit is a `ChatLimitError`; a big input is hashed and its text dropped.
- **Checks.** Inputs not found in the prompt the model received are flagged (`in_prompt: false`, `unseenInputs`); images and files are counted (`non_text_parts`); text that does not match its signed hash fails `verifyConversation`. `failClosed` stops the model call when it cannot be signed.

## What this does not prove

- The time inside a record is the agent's own clock. Only a Vernot Cloud receipt gives a time someone else witnessed.
- It proves what was sent to the model and what came back, not that the answer was true or that the model "understood".
- Not inside the record: retrieval you did not `attach`, anything the model fetched itself, and what the customer saw on
  screen. Only what you hand to the kit is signed. Stamping an old export later proves only that it existed then.
- Tested with the real `ai` package's mock models (v7) and with SDK-shaped events. Not run against a live model, Intercom
  or Zendesk. The webhook payload in the example is illustrative.
- A retrieved document pasted into the customer's message looks like customer text: the kit labels what you hand it, not what is inside a string.
- Events with no platform id are not deduplicated. Two processes handling one conversation at once can fork its chain.
- Not run against a live model, Intercom, Zendesk or Help Scout; no Python mirror; redaction is per input only for the kit's own records, not for text inside `source` or `meta`.
- Voice audio is not recorded here (see `@vernotprotocol/voice`).
