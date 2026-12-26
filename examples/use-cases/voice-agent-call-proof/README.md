# Voice agent call proof: signed records for Vapi, Retell, Deepgram, ElevenLabs and Twilio

**Problem:** a caller says your voice agent promised a refund, and your own log is your own word.
**What this does:** signs each tool call, result and spoken turn of a call into one tamper-evident, hash-chained trail (ML-DSA-44), and gives you a record link you can hand over. The shareable copy holds no argument values and still verifies.

Status: `@vernotprotocol/voice` 0.2.0 and `@vernotprotocol/twilio` 0.1.0 on npm; Python `vernot.twilio` in the SDK. Tested on simulated calls, and with one live session each on Vapi, Retell, Deepgram, ElevenLabs and Twilio (December 2026). It records; it does not block a call. Holds and approvals are VERNOT Cloud features.

```sh
npm install @vernotprotocol/sdk @vernotprotocol/voice
```

```ts
import { createIdentity } from "@vernotprotocol/sdk";
import { VoiceHub, vapiHandler } from "@vernotprotocol/voice";

const hub = new VoiceHub({
  agent: await createIdentity(),
  tools: { lookup_balance: { run: ({ acct }) => ({ balance: 120 }) } },
  publicUrl: "https://voice.example.com",
  // your own database: the full record, kept private
  onClosed: (id, call) => save(id, { records: call.records, keys: call.keys }),
});
const vapi = vapiHandler(hub, { verify: (h) => h["x-vapi-secret"] === process.env.VAPI_SECRET });
// POST /vapi  ->  const r = await vapi(req.body, req.headers); res.status(r.status).json(r.body)
```

Check it: open the record link the hub returns when the call ends (`<publicUrl>/r/<id>`), or paste a message on https://vernot.dev/verify.html. Change one character of the stored trail and the check fails.

To prove a detail later, such as an amount, you need what you saved in `onClosed`. It holds the arguments and results in full, so keep it private.

Limits: proves the text and audio hash are unchanged since signing, not that the transcription is right. If the server holding the key is compromised it can sign false records.

Guide: https://vernot.dev/quickstart-voice.html · https://vernot.dev/blog/signed-voice-agent-calls-vapi-retell-deepgram-elevenlabs.html
