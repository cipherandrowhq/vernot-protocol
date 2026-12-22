# @vernotprotocol/email

A tamper-evident record of what an AI drafted, who approved or edited it, and what was sent. Three signed steps in
one hash-chained trail (ML-DSA-44), optionally stamped blind by Vernot Cloud, with adapters for the Gmail API and SMTP.

Guides: [all quickstarts](https://vernot.dev/quickstarts.html)

It signs and records. It does not hold, block or approve anything: it shows when a send
had no approval, and holds and blocks are a Cloud gateway feature.

## Try it

```sh
npm install @vernotprotocol/email @vernotprotocol/sdk
```

Runs as is, with no account and no network: it signs, checks and prints.

```js
import { createIdentity, publicRecord } from "@vernotprotocol/sdk";
import { EmailTrail, composeMessage, verifyEmail } from "@vernotprotocol/email";

const agent = await createIdentity(), jane = await createIdentity();
const draft = { subject: "Your refund", text: "Hi Sam, your refund is on its way." };
const to = ["sam@example.com"];

const trail = EmailTrail.start({ agent });
await trail.drafted(draft, { model: "my-model", prompt: "reply to refund request", to });
await trail.reviewed({ approver: jane, decision: "approved", draft, final: draft });
const { raw } = composeMessage(draft, { from: "help@acme.com", to });
await trail.send(raw, async () => ({ id: "provider-id" }), { to });   // swap in gmailSender(gmail, raw) or smtpSender(...)
const { report, records } = await trail.close();

const check = await verifyEmail(records, [publicRecord(agent), publicRecord(jane)], { approvers: [jane.keyId], draft, final: draft, sent: raw });
console.log("trail ok:", report.ok, "| approved send:", check.ok);
```

```ts
const t = EmailTrail.start({ agent, stamper });
await t.drafted(draft, { model, prompt, to });                                   // 1. AI draft: hashes only
await t.reviewed({ approver: janesKey, decision: "approved", draft, final });    // 2. person's key signs; diff hash recorded
const { raw } = composeMessage(final, { from, to });
await t.send(raw, gmailSender(gmail, raw), { to });                              // 3. RFC 5322 hash + Message-ID, then provider answer
const record = await t.close();                                                  // sealed and checked

const v = await verifyEmail(record.records, [agentKey, janesKey], { approvers: [janesKey.key_id], draft, final, sent: raw });
```

| Step | Signed | Not in the trail |
|---|---|---|
| Draft | hash of draft, hash of prompt, model name, hash of recipients | draft text, prompt, addresses |
| Review | hash of the AI draft, hash of the final, hash of the line diff, the person's signed approval (hash of their note) | texts, note |
| Send | SHA-256 of the RFC 5322 bytes, Message-ID, size, hash of the approved final; then the provider's id and answer | the message |

Checks beyond the chain, signatures, stamps and approval: a send with no prior approved review, a send that is not the
approved final, the agent approving itself (refused at signing, flagged at checking), hashes you hold that do not match
what was signed, a different Message-ID, and (for single-part UTF-8 text/plain) a body that differs from the approved final.
Other message shapes are reported as not checked, never as a match. A shared copy without values verifies the chain only.

## Slack and Teams

Same chain, named `slack.*` or `teams.*`: `chatTrail("slack", { agent, stamper })`, `chatPayload(final, { channel })` for the
exact JSON to sign and send, `slackSender(webClient, payload)` (`chat.postMessage`, keeps `ts`; `ok:false` is signed as a failure),
`teamsSender(graph, payload)` (Microsoft Graph chat or channel messages), `verifyChat(channel, ...)`. Not run against a live
workspace or tenant. Support-ticket replies belong to the chat-agent kit; this core is what it can plug into.

## Passkey approvals (optional)

`reviewed({ sign })` takes your own approval maker, for example one that checks a WebAuthn passkey first (draft PR 717's
`signPasskeyApproval`) and returns the signed approval. The trail refuses an approval that names another call. Default stays: sign with the approver's key.

## Honest limits

- Proves what was drafted, approved and sent, by these keys, in this order. Not delivery, reading, or that the content is true.
- "Accepted" from SMTP means the server took it. Gmail may rewrite headers: the record is of the bytes handed over and Gmail's returned id.
- The approval is as strong as how the approver's key is protected and the person is signed in.
- Tested with stand-ins shaped like the Gmail client and nodemailer, not a live account or server. No latency numbers.
- About eight receipts per email when every record is stamped; stamp mode `ends` stamps the first and closing record only.
- TypeScript only. The site page and post build with `EMAIL_PAGE=1` until the kit is published.

## Hardening and red-team tests

`composeMessage` refuses CR/LF, NUL, bidi and zero-width characters, non-ASCII addresses (use punycode), display names that hold another address, and oversize bodies, subjects or recipient lists. `EmailTrail.send` refuses bytes that differ from the approved final, and a second send or second review on the same draft. `verifySlackSignature`, `ReplayGuard`, `verifyBotToken` and the passkey helpers (`verifyAssertion`, `passkeyApprovalSigner`) run offline. Tests: `test/adversarial.spec.ts`, `webhook.spec.ts`, `passkey.spec.ts`; simulators in `test/sim/`; `BENCH=1 npx vitest run test/bench` for timings.
