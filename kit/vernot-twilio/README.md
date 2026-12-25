# @vernotprotocol/twilio

A signed, checkable record of what your Twilio voice agent did on each call. Wrap your tools; every
call, result and caller approval is signed with a post-quantum signature (ML-DSA-44) into one
hash-chained trail per phone call. Optionally stamp it blind with Vernot Cloud.

Guide: [60-second voice agent quickstart](https://vernot.dev/quickstart-voice.html)

It works with Twilio ConversationRelay today; the wrapper is plain
`(params) => result`, so it also fits the tool functions in Twilio Agent Connect and any LLM tool loop.

## Try it

```sh
npm install @vernotprotocol/twilio @vernotprotocol/sdk
```

Runs as is, with no account and no network: it signs, checks and prints.

```js
import { createIdentity } from "@vernotprotocol/sdk";
import { VernotLine } from "@vernotprotocol/twilio";

const line = new VernotLine({ agent: await createIdentity(), approver: await createIdentity() });
const call = line.call({ type: "setup", callSid: "CA123", direction: "inbound", from: "+14155550123", to: "+14155550000" });
const transfer = call.tool("transfer_funds", ({ amount }) => ({ ref: "TX-1", amount }), { approval: true });

console.log((await transfer({ amount: 40 })).status);   // needs_confirmation: nothing ran yet
console.log((await call.confirm()).status);             // the caller said yes: signed approval, then it runs
const { report } = await call.close();
console.log("trail ok:", report.ok);
```

## 5-minute quickstart

```sh
npm install @vernotprotocol/twilio @vernotprotocol/sdk
```

```ts
import { createIdentity } from "@vernotprotocol/sdk";   // or loadOrCreateIdentity() to keep the key
import { VernotLine, cloudStamper, isRelaySetup, type VernotCall } from "@vernotprotocol/twilio";

const agent = await createIdentity(), approver = await createIdentity();
const { stamper } = await cloudStamper(agent, `my-voice-agent-${agent.keyId.slice(0, 8)}`);   // VERNOT_API_KEY; none = signed, not stamped
const line = new VernotLine({ agent, approver, stamper });

// In your ConversationRelay WebSocket handler:
let call: VernotCall, transfer, lookup;
ws.on("message", async (raw) => {
  const m = JSON.parse(raw.toString());
  if (isRelaySetup(m)) {
    call = line.call(m);                                            // the phone number becomes a one-way label
    transfer = call.tool("transfer_funds", doTransfer, { approval: true });
    lookup   = call.tool("lookup_balance", doLookup);
  }
  // ... your LLM loop calls transfer(args) / lookup(args)
  // when the caller clearly says yes:   await call.confirm();
});
ws.on("close", async () => {
  const { report, id, url } = await call.close();                   // sealed, verified, stored (no values, no salts)
  // mount recordRoute(line.store, path) in any server: GET /r/:id is the page, /r/:id.json the download
});
```

A tool marked `approval: true` is recorded, then waits. It runs only after `call.confirm()` signs an
approval that names that one call. An auditor check fails if it ran without one.

## Twilio Agent Connect (TAC)

Four lines on top of an agent you already have:

```ts
import { VernotLine, protectTac, vernotTool, vernotConfirmTool } from "@vernotprotocol/twilio";

const line = new VernotLine({ agent: await createIdentity(), approver: await createIdentity() });
protectTac(tac, line);                                          // 1. before your tac.onMessageReady(...)
const transfer = vernotTool(transferTool, { approval: true });  // 2. wrap each tool you want signed
const confirm  = vernotConfirmTool(defineTool);                 // 3. the model calls it after the caller says yes
// 4. use `transfer` / `confirm` in your tool list instead of the originals. Nothing else changes.
```

`protectTac` runs every `onMessageReady` handler inside its call and, when the conversation ends, seals
and checks the trail (pass `{ onClosed }` to get the record link). TAC runs a tool as
`implementation(args)` with no conversation id, so the active call is found with AsyncLocalStorage.
This covers LLM loops your code runs. Tools that the model provider runs itself (GPT Live, OpenAI Realtime)
are not inside that chain: they need TAC to pass the conversation id to the tool.

Tested against `twilio-agent-connect` 2.7.0, including a real `TACServer` with a ConversationRelay-style
WebSocket client (`test/e2e-tac-server.spec.ts`; the model is scripted). Not yet run on a live phone call.

## Stamp what was said (optional)

By default a call stamps its tool trail only. Choose more with `stamp: { scope }`:

```ts
const line = new VernotLine({ agent, approver, stamper, stamp: { scope: "conversation" } });
// in the WebSocket handler, for every ConversationRelay message:
call.relay(m);                       // each final caller prompt becomes a turn
call.say("agent", replyText);        // what your agent said
const { record } = await call.close();
await save(record.bundle, record.files); // keep both; a later check re-hashes the files

// scope "everything": stamp the audio from Twilio's recording status callback
const sig = req.headers["x-twilio-signature"];
const r = await line.recording(req.body, { accountSid, authToken, twilioSignature: { url: RECORDING_CALLBACK_URL, signature: sig } }); // its own bundle, so a second stamp
// or let the kit answer 401 for you (construction throws without `url`):
const onRecording = recordingCallback(line, { accountSid, authToken, url: RECORDING_CALLBACK_URL });
// POST /twilio/recording  ->  const out = await onRecording(req.body, sig); res.status(out.status).json(out.body)
```

- `"tools"` (default): trail only. `"conversation"`: plus turns and transcript, one bundle at `close()`. `"everything"`: plus recordings.
- The bundle holds names and SHA-256 hashes, never what was said. The stamp is blind.
- The recording callback must prove it came from Twilio: `X-Twilio-Signature` (HMAC-SHA1 of the exact callback URL plus the sorted form fields, keyed with your auth token, compared in constant time; `verifyTwilioSignature` and `twilioSignature` are exported). Without `twilioSignature` (or `recordingCallback`'s `url`), `line.recording` and `stampRecording` throw. A wrong signature is a 401 (`recordingCallback`) or a `TwilioSignatureError`, and nothing is downloaded or stamped. For local tests only, `unsafeSkipVerify: true` skips the check; never set it on a public endpoint. Python: `recording_callback(line, ...)`, `callback_url=` / `signature=`, `unsafe_skip_verify=True`.
- Twilio sends the recording status callback after hang-up, so a recorded call costs two receipts.
- Any speech is a caller turn, even "hello" or a noise, and by default callers can talk over the greeting. Act on what `voicePrompt` says, not on the first turn, and set `welcomeGreetingInterruptible="none"` in your TwiML if the greeting must be heard.
- Check later with `verifyRecord(bundle, files, keys)` or `vernot verify record`.
- It proves the text and audio are unchanged since the stamp, not that the transcript matches the audio. Message shapes follow Twilio's ConversationRelay and recording docs, and one live call passed on 22 Dec 2026.

## Proving who approved: one-time code or passkey

By default `call.confirm()` signs whenever your code calls it. To make the approval depend on the person on the
call, give the line a `proof`:

```ts
import { OneTimeCode, PasskeyProof, MemoryPasskeyStore, twilioSms } from "@vernotprotocol/twilio";

// 1. A code texted to the number you have on file (never one the caller gives you):
const sms = twilioSms({ accountSid, authToken, from: "+18449602980" });
const proof = new OneTimeCode({ deliver: (code, ctx) => sms(numberOnFile(ctx.principal), `Your approval code: ${code}`) });

// 2. Or a passkey, tapped on their own phone (WebAuthn; the held call's hash is the challenge):
const proof = new PasskeyProof({ rpId: "voice.example.com", origin: "https://voice.example.com", store: new MemoryPasskeyStore(),
  deliver: (url, ctx) => sms(numberOnFile(ctx.principal), `Approve on your phone: ${url}`) });
// serve proof.route({ method, path, body }) from your web server; proof.enrollLink(line.label(number)) adds a passkey

const line = new VernotLine({ agent, approver, proof });
const held = await transfer({ amount: 900 });   // { status: "needs_confirmation", challenge: { say, url? } }
await call.confirm("one two three four five six"); // code: checked, then signed and run. Passkey: call.confirm() after the tap.
```

`confirm()` answers `done`, `waiting` (passkey not tapped yet), `refused` (wrong code, tries left) or `denied`
(three wrong codes or expired: a signed denial is recorded and the tool never runs). The signed approval carries
`method: "one_time_code"` or `"passkey"`. For a passkey it also carries the SHA-256 of the assertion; `Closed.evidence`
holds the assertion itself (keep it with your records, it has no phone number) and `verifyPasskeyEvidence()` lets
an auditor check the passkey signature offline. Python has the same classes in `vernot.twilio_proof`.

## What leaves your server

The signed messages hold salted SHA-256 digests of arguments and results, not the values. A blind
stamp sends Vernot Cloud only the signing key id, a hash of the signed bytes and the signature. The
caller's number is never signed or stored. The caller label is an HMAC keyed with `principalSecret` (a bare hash of a phone number can be reversed by trying every number). The shareable copy has no values and no salts and still verifies.

## Honest limits

- Without a `proof`, the approver is a second key on your server: it proves your agent recorded a confirmation, not who the caller was.
- With a `proof`, the approval means someone who controls the phone (code) or the passkey device approved. It is not an identity check, and your server still holds the approval key, so an auditor needs the evidence you keep to see the passkey signature. A one-time code can be phished in real time; a passkey is bound to your domain and cannot.
- The passkey code is checked against a software authenticator in tests, not yet against a real phone or Twilio account. SMS delivery needs a Twilio number that is approved to send (A2P 10DLC or toll-free verification).
- Not yet run against a live Twilio call (see the PR). No latency numbers: unmeasured.
- "Post-quantum signature" means ML-DSA-44 (FIPS 204). Not a certified product.
