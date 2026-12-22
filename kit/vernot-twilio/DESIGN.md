# Vernot for Twilio voice agents: design

## Goal
Anyone building a voice agent on Twilio adds a few lines and gets a signed, checkable record of each call: what the agent did, what it was allowed to do, and which steps a person approved. No raw phone number or tool value has to leave their server.

## What Twilio gives us to plug into (checked 13 Dec 2026)
- **ConversationRelay**: Twilio does speech-to-text and text-to-speech and streams text to your WebSocket. First message is `setup` (callSid, from, to, customParameters); then `prompt`, `interrupt`, `dtmf`. Your code runs the LLM and the tools. Twilio publishes no server SDK for it; every tutorial hand-writes a Fastify WebSocket handler. Our hook is the handler, so a tiny wrapper fits.
- **Twilio Agent Connect (npm `twilio-agent-connect` 2.7.0, MIT)**: `defineTool(name, description, schema, implementation)`; `implementation` is `(params) => result`, with no call context in its signature. So a wrapper that takes `(params) => result` fits, but the per-call trail has to be looked up by the app (a map from conversationId). A real TAC adapter needs a look at how tool context is passed; not built.
- **Media Streams**: raw audio. Nothing to wrap at the tool level. Out of scope.

## Options
1. **Wrap the tool function (built).** `call.tool(name, fn, {approval})` returns the same-shape function. Works in ConversationRelay, TAC and any LLM loop. Smallest surface, framework-neutral.
2. **A ConversationRelay server helper** (owns the WebSocket, LLM loop, barge-in). More "seamless" but is a framework; competes with TAC and duplicates what witness-line already does. Not recommended now.
3. **TAC adapter (built, Jack asked for both options).** `vernotTool(tac tool)`, `vernotConfirmTool(defineTool)`, `withCall(call, fn)`. Checked in twilio-agent-connect 2.7.0: tools run as `implementation(parsedArgs)` with no conversation id, so the call is found through AsyncLocalStorage. Works for app-run LLM loops; not for provider-run tools (GPT Live, Realtime).
4. **Hosted proxy** between Twilio and the app. Heavy, needs Cloud work. No.

## Recommendation
Ship option 1 as `@vernotprotocol/twilio`, a small package built on `@vernotprotocol/sdk` (Trail, signApproval, blind Stamper). Source of truth in `kit/vernot-twilio` next to `kit/vernot-mcp` (same repo, same release flow, SDK is one import away). Public home is the vernot-protocol export, added to the export manifest on Jack's go. witness-line then depends on it instead of its own copy of the ledger, which keeps the hackathon repo honest about what was written during the contest. A new repo only if Twilio-side listing (e.g. a Twilio Labs submission) wants one.

## What is built in this PR
Option 1 and option 3. `VernotLine` (per server), `VernotCall` (per phone call), `call.tool`, `confirm`, `deny`, `close`, `cloudStamper`, `isRelaySetup`. 8 tests (6 for the wrapper; 2 run a real TAC `defineTool` through the adapter, gated, two calls at once): signed call/result, approval gating, forged trail without approval fails, no phone number or values in the shared copy, edited copy fails, tool errors recorded.

## Not done, not claimed
- No live Twilio call or live Cloud stamp has been run with this package.
- No latency numbers: unmeasured. No npm publish, public export or site deploy.
- Python version: `vernot.twilio` in kit/vernot-py (PR 576).
- Approver is a server key unless the line has a `proof` (src/proof.ts: `OneTimeCode`, `PasskeyProof`). Tested with a software authenticator only; no real phone, no live SMS.

## Website and article (plan, nothing deployed)
- **Page** `vernot.dev/integrations/twilio` (vernot.dev site, behind the same flag as other integration pages): headline "A signed record of every voice-agent call"; the 5-line quickstart; a screenshot of the witness-line record page; the "what leaves your server" box; the honest limits. Link from the integrations index and sdks page. Needs 25 languages per site rule before shipping.
- **Article** "Prove what your voice agent did: signed call records for Twilio ConversationRelay". Outline: the dispute (agent said it transferred, caller says they never agreed); the trail; the approval step; what blind stamping shares; tamper demo (edit one step, check fails); the 5 lines; limits. Uses witness-line as the worked example and the contest entry as the hook. Wording rules: post-quantum signatures, never "NIST certified" or "quantum safe"; no latency claims.
