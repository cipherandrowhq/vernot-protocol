# @vernotprotocol/voice

A signed, checkable record of what your voice agent did on each call, for ElevenLabs Agents, Deepgram Voice
Agent, Vapi and Retell. Wrap your tools; every call and result is signed with a post-quantum signature
(ML-DSA-44) into one hash-chained trail per phone call. Optionally stamp it blind with Vernot Cloud.

Guide: [60-second voice agent quickstart](https://vernot.dev/quickstart-voice.html) · [Vapi, Retell, Deepgram, ElevenLabs](https://vernot.dev/blog/signed-voice-agent-calls-vapi-retell-deepgram-elevenlabs.html) · [all kits](https://vernot.dev/field-systems.html)

This package signs and stamps. It does not hold, approve or block anything:
holds, approvals, kill and rollback are Vernot Cloud (the paid gateway) features. The one hook point is
`beforeTool`, which runs after the call is signed and before the tool; if it throws, the tool does not run
and the error is signed as the result.

## Try it

```sh
npm install @vernotprotocol/voice @vernotprotocol/sdk
```

Runs as is, with no account and no network: it signs, checks and prints.

```js
import { createIdentity } from "@vernotprotocol/sdk";
import { VoiceHub, vapiHandler } from "@vernotprotocol/voice";

const hub = new VoiceHub({ agent: await createIdentity(), tools: { lookup_balance: { run: () => ({ balance: 120 }) } } });
const vapi = vapiHandler(hub, { verify: (h) => h["x-vapi-secret"] === "demo" });   // your Vapi server secret

const tool = { id: "t1", type: "function", function: { name: "lookup_balance", arguments: {} } };
const reply = await vapi({ message: { type: "tool-calls", call: { id: "call-1" }, toolCallList: [tool] } }, { "x-vapi-secret": "demo" });
console.log(reply.body.results[0].result);
const closed = await hub.end("call-1");
console.log("trail ok:", closed.report.ok);
```

```ts
import { createIdentity } from "@vernotprotocol/sdk";
import { VoiceHub, vapiHandler } from "@vernotprotocol/voice";

const hub = new VoiceHub({
  agent: await createIdentity(),                       // or loadOrCreateIdentity() to keep the key
  tools: { lookup_balance: { run: ({ acct }) => ({ balance: 120 }) } },
  publicUrl: "https://voice.example.com",              // record links: serve recordRoute(hub.store, path)
  onClosed: (id, c) => save(id, { records: c.records, keys: c.keys }),  // your database: see "Keep the full record"
});
const vapi = vapiHandler(hub, { verify: (h) => h["x-vapi-secret"] === process.env.VAPI_SECRET });
// POST /vapi  ->  const r = await vapi(req.body, req.headers); res.status(r.status).json(r.body)
```

| Platform | How it plugs in | Call id | Call end |
|---|---|---|---|
| Vapi | `vapiHandler(hub, { verify })` on your server URL: `tool-calls` run, `end-of-call-report` closes | `message.call.id` | `end-of-call-report` |
| Retell | `retellFunction(hub, { verify })` as the custom function URL, `retellWebhook(hub, { verify })` as the agent webhook | `call.call_id` | `call_ended` |
| Deepgram Voice Agent | `deepgramSession(hub, sessionId).handle(msg)` for each message on your agent socket; send back what it returns | your session id (the socket has none) | `session.end()` |
| OpenAI Realtime | `openaiRealtimeSession(hub, sessionId).handle(event)` for each parsed server event; send back what it returns (function outputs, then one `response.create`). Works over any transport you own | your session id | `session.end()` |
| ElevenLabs Agents | `elevenLabsClientTools(hub, conversationId)` for `clientTools`, or `elevenLabsWebhookTool(hub, "tool", { verify })` for a webhook tool | conversation id | `hub.end(id)` (client end, or the post-call webhook) |

Checked against each platform's docs on 14 Dec 2026 (see the header of each file in `src/`). One live
session on each platform passed on 21 and 22 Dec 2026 (`kit/live-tests`). Things to know:

- **`verify` is required** on `vapiHandler`, `retellFunction`, `retellWebhook`, `elevenLabsWebhookTool` and `elevenLabsPostCall`. Without it,
  constructing the handler throws, so a forgotten check cannot leave an open endpoint. Retell and Vapi sign or authenticate their requests in
  ways you configure; `verify` returns false (or the handler answers 401, running no tool and stamping nothing) for anything else. Retell
  signs the raw body.
- For local tests only, pass `{ unsafeSkipVerify: true }` instead: it accepts every request unchecked and logs a warning. Never set it where the
  endpoint is reachable from the internet. (`deepgramSession` and `elevenLabsClientTools` take no inbound HTTP, so they have no `verify`.)
- Deepgram's docs show two response shapes across versions; this sends `{type, id, name, content}`.
- ElevenLabs' docs do not say what id a webhook tool sends. You add one as a header or body field and say where with `callId`. ElevenLabs warns client tools can be seen and altered by the user: they are a record, not a control.

## Keep the full record, so you can prove a detail later

The record link and `closed.shareable` hold hashes only. To prove what was behind one, such as the amount of a
refund, you need the value and its salt. From 0.2.0 each ended call gives you both in `closed.records`. Save them:

```ts
const hub = new VoiceHub({ ..., onClosed: (id, c) => save(id, { records: c.records, keys: c.keys, conversation: c.record }) });
```

- **Keep it private.** It holds your tools' arguments and results in full. The kit never stores or sends it.
- **If you don't save it, it is gone.** The kit's own store keeps the shareable copy only.
- **If `save` fails, let it throw.** The kit tries again by itself (from 30 seconds later), and whenever the hang-up is sent again.
  Until a save works the call is only in memory: a restart loses it, and at most 1,000 calls wait. The handler (or `hub.end`) throws too:
  catch that in your route and answer 500.
- **Don't log or send the whole `closed` object.** `hub.end` and `session.end` return it too, values included. Send
  `closed.shareable`.

A hang-up waits up to 5 seconds for tools still running, so their results are in the record. A slower tool shows as
a call with no result. So does a tool that calls `hub.end` itself: end the call after the tool returns.

To prove one step, show its values and leave the rest hidden:

```ts
const step = records.find((r) => r.kind === "tool_call");      // the step in question
const copy = records.map((r) => { if (r === step) return r; const { values, salts, ...rest } = r; return rest; });
await verifyTrail(copy, keys.map(keyRecordFromJson), { requireSealed: true });  // both from @vernotprotocol/sdk
```

The check fails if the amount or its salt was changed. A step's arguments are hashed together, so showing the
amount shows that step's other arguments too.

## Stamp what was said (optional)

`new VoiceHub({ ..., stamp: { scope: "conversation" }, onClosed: (id, c) => save(c.record) })` stamps each call's
turns (`hub.say(callId, "caller" | "agent", text)`) and transcript (`hub.transcript(callId, text)`) as one bundle
when the call ends. With Vapi and Retell, the transcript in the end-of-call report is used when present. The
default scope `"tools"` stamps the tool trail only.

With scope `"everything"`, Vapi's `artifact.messages` and Retell's `transcript_object` become the turns (unless you
already called `hub.say`), and the recording is hashed as it downloads and listed in the same bundle (never kept).
A webhook body is not trusted to name a URL, so nothing is downloaded until you say from where, and
`record.error` says why:

- **Vapi:** recordings are private, so pass `apiKey` to `vapiHandler`. The kit asks Vapi's own download endpoint and
  follows its signed link. The key goes to `api.vapi.ai` only. If you keep recordings in your own bucket, add its
  host to `recording.hosts`.
- **Retell and others:** set `recording: { hosts: ["your-recording-host"] }`. Retell may not have `recording_url` at
  `call_ended`.

The bundle holds hashes, never content; keep `record.files`
with it.

### Deepgram and ElevenLabs (both sides, and the audio)

- **Deepgram:** `ConversationText` messages on your socket give the caller's (`user`) and the agent's (`assistant`)
  turns. Deepgram keeps no recording for you, so call `session.audio("caller", chunk)` for what you send and
  `session.audio("agent", chunk)` for the binary frames you receive. Each side is hashed as it passes (never kept)
  and listed as `<id>-caller.raw` / `<id>-agent.raw`, in the format of your Settings message (`deepgramSession(hub, id,
  caller, { audioMime })`). Scope `"everything"` only. Raw bytes, so keep your own copy if you want to replay them.
- **ElevenLabs:** point the post-call webhook at `elevenLabsPostCall(hub, { verify })`. `post_call_transcription`
  gives both sides' turns; the recording (caller and agent mixed) is downloaded from
  `/v1/convai/conversations/{id}/audio` and hashed, never kept. Set
  `recording: { hosts: ["api.elevenlabs.io"], headers: { "xi-api-key": ... } }`. ElevenLabs' docs name the
  `ElevenLabs-Signature` header but not its format, so pass `verify` using their SDK's `constructEvent`. The
  `post_call_audio` event (base64 audio in the body) is ignored: turn "Send audio data" off.
- A retried end-of-call webhook cannot reopen or re-fetch an ended call.
- Proves the text and audio are unchanged since the stamp. Does not prove the transcription is accurate. One live
  session each on Deepgram and ElevenLabs passed on 21 Dec 2026.

## What leaves your server

Same as `@vernotprotocol/twilio`: signed messages hold salted digests of arguments and results, not the values.
The caller label is an HMAC keyed with `principalSecret`; the number is never signed or stored. The shareable
copy has no values and no salts and still verifies. `closed.records` does have them: the kit hands it to your code only. A blind stamp sends Vernot Cloud only a key id, a hash and a signature.

## Honest limits

- No latency numbers: unmeasured. One live test session passed on each platform in December 2026; no customer calls. "Post-quantum signature" means ML-DSA-44 (FIPS 204); not a certified product.
- Needs `@vernotprotocol/twilio` for the record page and store only.
