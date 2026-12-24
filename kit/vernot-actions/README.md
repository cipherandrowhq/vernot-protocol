# @vernotprotocol/actions

Signs what a hosted service asked your server to do. Chatbase and Attio run on their own servers, so there is nothing to
wrap there. These handlers sit at the point where they call yours, and leave tamper-evident records made with a key you
hold (ML-DSA-44). With a VERNOT Cloud key each record also gets a receipt that it existed at a given time.

```sh
npm install @vernotprotocol/actions @vernotprotocol/sdk
```

## Try it

Runs as is, with no account and no network: it plays the part of Chatbase, then checks what was signed.

```js
import { createIdentity, publicRecord, verifyTrail } from "@vernotprotocol/sdk";
import { chatbaseActions } from "@vernotprotocol/actions";

const identity = await createIdentity(), records = [], secret = "a-long-made-up-secret";
const handle = chatbaseActions({
  identity, secret, onRecord: (r) => { records.push(r); },
  actions: { issue_refund: async ({ orderId }) => ({ refunded: orderId }) },
});
const answer = await handle(new Request("https://you.example/actions/issue_refund", {
  method: "POST", headers: { authorization: `Bearer ${secret}` }, body: '{"orderId":"A-1042","conversationId":"c1"}',
}));
const report = await verifyTrail(records, [publicRecord(identity)]);
console.log(await answer.json(), "| trail ok:", report.ok, "| records:", records.length);
```

## Chatbase custom actions

`chatbaseActions` takes a standard `Request` and returns a `Response`, so it drops into Workers, Next.js route handlers,
Bun and Deno. In Chatbase, make a custom action per function:

- URL `https://you.example/actions/issue_refund`, method POST
- headers `Content-Type: application/json` and `Authorization: Bearer <your secret>`
- body `{"orderId": "{{orderId}}", "conversationId": "{{conversationId}}"}`

The call is signed **before** your function runs. With `stamp: "required"` and a `stamper`, a call that could not be
stamped is refused and your function never runs. Your own API keys stay in your function; Chatbase only holds the secret.

## Attio webhooks

`attioWebhook({ identity, secret, onRecord })` checks Attio's `Attio-Signature`, then signs the event as it arrived. A
repeat of the same delivery is signed once. It answers 503 when it could not sign, so Attio sends the event again. It
records changes to your CRM; it cannot stop one. To sign what your own agent does to Attio, wrap the agent's tools.

Attio waits 5 seconds. If you run several servers, pass `seen` so they share which deliveries are done.

## Good to know

- Save what `onRecord` gives you: it is the proof. If your save throws, the request is refused. With a
  `stamper`, the handler waits for each stamp before it goes on, so a slow stamp makes a slow answer.
- Each call or event is its own trail. A record can't be changed unseen, but a whole missing one doesn't show unless you
  stamp them.
- Records hold the arguments and answers in the clear, on your side. VERNOT Cloud gets a digest and a signature.

## Tested

With requests built from Chatbase's and Attio's public documentation (December 2026), including Attio's signature. Not
tested with a live Chatbase or Attio account.
