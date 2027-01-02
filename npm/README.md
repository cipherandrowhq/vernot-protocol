# @vernotprotocol/sdk

Signed, and optionally encrypted, messages for AI agents. Post-quantum by
default: ML-DSA-44 (FIPS 204), or ML-DSA-44 with Ed25519 as a hybrid.

When one agent sends another an order, a quote or a tool call, the receiver
can check who sent it, that nobody changed it on the way, that it is fresh,
and that it is not a replay of an earlier message.

This is the TypeScript reference implementation of VERNOT
(draft-cipherandrow-vernot). Spec, test vectors and website:
[vernot.dev](https://vernot.dev).

Source, examples and issues are on [GitHub](https://github.com/cipherandrowhq/vernot-protocol). A star there helps other
developers find it.

## Install

```sh
npm install @vernotprotocol/sdk
```

Node 20.19 or newer. ESM only.

## Sign and verify

```ts
import { createIdentity, publicRecord, vernot, freshId } from "@vernotprotocol/sdk";

const buyer = await createIdentity();               // keep buyer.secretKey in your secret store
const seller = await createIdentity();
const peers = [publicRecord(buyer, "buyer-bot", "acme"), publicRecord(seller, "seller-bot", "globex")];

const order = {
  id: freshId("ord"), type: "task_request", content: "Order 40 units of SKU 1182 at $12.50",
  confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "",
};
const envelope = await vernot({ identity: buyer, peers }).sign(order, seller.keyId);

const result = await vernot({ identity: seller, peers }).verify(envelope, { from: buyer.keyId });
if (!result.actionable) throw new Error(`refused: ${result.rejectReason}`); // "replay", "bad_signature", "sender_mismatch", ...
```

Act only on a result where `actionable` is true: it means verified and sent by the key you
expected (`from`). `verified` alone only says some trusted key signed it. Look up the sender's key by key
id from a source you trust (a pinned record or a registry), never from the
message itself.

## Wrap MCP and A2A in one line

```ts
import { withVernot, vernotFetch, withVernotA2A } from "@vernotprotocol/sdk";

// MCP client and server: unsigned or altered calls never reach your tool code.
await client.connect(withVernot(transport, { identity: me, peers: [serverRecord], to: serverRecord.key_id }));
await server.connect(withVernot(transport, { identity: serverKey, peers: [clientRecord] }));

// A2A
const a2a = new A2AClient(url, { fetchImpl: vernotFetch({ identity: me, peers: [agentRecord], to: agentRecord.key_id }) });
export default { fetch: withVernotA2A(handler, { identity: agentKey, peers: [clientRecord] }) };
```

A changed argument is refused with JSON-RPC error `-32050`
(`vernot: binding_mismatch`); the same call sent twice gets `vernot: replay`.

## Let your agent ask you first

Choose in the [VERNOT Cloud](https://cipherandrow.com) dashboard what each tool may do: do it, ask you, or never. Set an
amount, a limit for a day or a limit for each customer. A new rule works at once, with no new version of your app. Name
your agent on [Get started](https://dash.vernot.dev/#setup) and save its key as `VERNOT_KEY`. No gateway is needed.

```ts
import { connect } from "@vernotprotocol/sdk";
export const vernot = connect(); // reads VERNOT_KEY

export const tools = vernot.tools({ refund_guest, find_booking }, {
  refund_guest: {
    amount: "amount", unit: "dollars",
    says: (a) => `Refund ${a.amount} dollars on booking ${a.booking}`, // what you read before you say yes
    blockIfUnsure: true, // never runs while VERNOT Cloud can't be reached
  },
  find_booking: { reads: true }, // goes on when VERNOT Cloud can't be reached
});
```

A call that needs you waits, and you get an email. After your yes it runs once; the same call asked again is not done
twice. A tool that may not run returns a sentence that starts with `NOT DONE`, for the model to read. Code that shows
"Sent" or "Paid" after a tool has to look for it first.

In a web app, add the address VERNOT Cloud calls after your yes: `connect({ wake: "/api/vernot" })`, and in Next.js
`export const GET = vernot.wake, POST = vernot.wake;`. A script finds the yes by itself while it runs, or the next time it
does. `await vernot.check()` tells you whether it is connected, and does nothing real.

Without `VERNOT_KEY` only tools marked as reads run, and the program says so. Every option: [Ask me first](https://cipherandrow.com/ask-me-first.html).

## Stop your agent from the dashboard

An agent made with `connect()` stops with one press of Stop, and so does one that signs with a `Trail`. Give the trail a
`Stamper` and there is nothing else to add: its next tool call is refused before the tool runs. Press Start and it works
again. The refusal is a `ToolRefusedError` with `code: "agent_stopped"`, and it is in the signed record:
`agent_stopped: This agent was stopped in the VERNOT Cloud dashboard. The call did not run.`
A spending limit throws the same kind of error, so one `catch` covers both.

**What waits.** Before each tool call the trail asks VERNOT Cloud one thing: was this agent stopped? The answer needs no
receipt, so it normally takes well under half a second. If there is none within 2 seconds the tool runs, and the next 30
seconds of calls don't wait. Turn it off with `new Trail(v, { stamper, stopCheck: false })`.

**Block if unsure.** For risky tools, such as payments, that can be the wrong way round. Name them, and they run only once
VERNOT Cloud said that nobody stopped the agent: `new Trail(v, { stamper, blockIfUnsure: ["pay_invoice"] })`, or `true` for
every tool. The agent's signing key has to be in the dashboard, under Agents. The call waits up to 6 seconds, then a
`StopUnknownError` is thrown (`code: "stop_unknown"`) and the tool does not run. The other tools go on as before.

The OpenAI Agents hooks cannot stop a tool, so wrap it: `execute: trail.unlessStopped("pay_invoice", payInvoice)`.

It runs inside your agent's program, so it stops an agent that follows its own code, not one that can edit it. The
[gateway](https://vernot.dev/gateway.html) stops an agent from outside.

## Set a spending limit

Free, on your machine, with no account. A call over the limit is refused before your tool runs.

```ts
import { spendLimit } from "@vernotprotocol/sdk";

const limit = spendLimit({
  name: "refund-agent",                 // the running total is kept under this name
  tools: { refund_order: "amount" },    // the tools that spend, and the argument that holds the amount
  perCall: 100, perDay: 500, perMonth: 5000,
});
const refundOrder = limit.tool("refund_order", async ({ orderId, amount }) => { /* your code */ });
```

Hand the function it returns to any framework as the tool's function, for example as `execute`. Over the limit it throws a
`SpendLimitError` with `code: "spend_limit"`, a `reason` such as `over_day`, and a sentence the model can read:
`spend_limit: refund_order for 120 is over the limit of 100 for one call. The call did not run.`

Some frameworks hide a tool's error from the model or end the run on it. To let the model read the refusal and go on,
catch it and return its text. In the OpenAI Agents SDK, set `errorFunction: (_, e) => String(e)` on the tool.

To keep signed proof of each refusal, give the limit to the trail instead: `new Trail(v, { limit })` with
`vernotTools(tools, trail)` and the other wrappers. Use one of the two for a tool, or it is counted twice. The OpenAI
Agents hooks cannot stop a tool, so use `limit.tool` there.

- Days and months are UTC. Amounts have no currency, so keep to one.
- The total is kept in `~/.vernot/spend` (or `$VERNOT_HOME/spend`), so a restart does not reset it. In a container, put
  that folder on a volume. Agents on the same machine with the same `name` share one total, in Node and Python.
- An amount is counted before the tool runs and stays counted if the tool fails, because the money may have gone out.
- A missing, negative or unreadable amount is refused. So is every call when the saved total is damaged.
- Only the tools you list are limited, by the name the framework gives them. `limit.status()` returns what is spent and
  what is left.
- On Cloudflare Workers and in browsers nothing outlives the request or the page, so use `perCall` there.
- A tool that pauses halfway for a person and starts again (LangGraph's `interrupt()`) is counted each time it starts.
- If a tool asks a person, ask before spending: frameworks start the tool again after the answer, so the amount goes back
  when it pauses and counts when it runs.
- LangChain.js does not say the name of a tool made with `class X extends StructuredTool`: list the class name.
  One that does not spend goes in as `Calculator: () => 0`. A call with its own `runName` is known by that name.

The limit runs inside your agent's process. It stops a model that asks for too much, not an agent that can edit its
own code or files. For limits outside the agent's process, shared by many machines, or with approvals, use the
gateway in [VERNOT Cloud](https://cipherandrow.com).

## Stamp with VERNOT Cloud (optional)

A stamp is a hosted countersignature, time and receipt log entry. Register each agent's public
key once (the API key needs the keys scope), then stamp. An unregistered key gets `key_unknown`.

```ts
import { registerAgentKey, Stamper } from "@vernotprotocol/sdk";
await registerAgentKey({ apiUrl: "https://api.vernot.dev", apiKey, identity: me, agentId: "my-agent" }); // once
const out = await new Stamper({ apiUrl: "https://api.vernot.dev", apiKey, signerPublicKey: me.publicKey }).stamp(envelope);
```

Stamps are blind by default: only the key id, a hash and the signature leave your machine.
Blind stamps cover ML-DSA-44 wires (NQ versions 2 and 3); hybrid, ML-DSA-65/87 and encrypted wires
need `blind: false` and an account that accepts full wires.
Steps and every refusal: https://cipherandrow.com/stamping.html

## Signed webhooks

```ts
import { generateSigningKey, publicEntry, trustKeySet, signWebhook, verifyWebhook } from "@vernotprotocol/sdk";

// Sender: one ML-DSA-44 key. Publish publicEntry(key) in your key set.
const key = generateSigningKey("ml-dsa-44");
const headers = signWebhook({ endpointId: "ep_123", msgId: "msg_1", timestamp: Math.floor(Date.now() / 1000), body }, [key]);

// Receiver: your own endpoint id and the raw body, never values taken from the request.
const result = await verifyWebhook({ endpointId: "ep_123", headers: req.headers, body: rawBody },
  { keys: trustKeySet(keySet) });
```

The headers follow the Standard Webhooks layout, with a quantum-safe `vn1`
token beside any `v2a` or `v1` tokens you already send. `signHttpMessage` and
`verifyHttpMessage` sign any HTTP request the same way (RFC 9421),
`signHttpResponse` binds a response to the request it answers, and
`WebhookStreamSigner` signs bodies sent in chunks. Senders and receivers in Go
and Python: https://vernot.dev/signed-webhooks.html

## Before production

- Replay checks are in memory by default. Across several machines, pass one
  shared `ReplayGuard` store as `vernot({ replayGuard })` (spec 11.2).
- Pin the peer keys you trust, or use a registry resolver. A signature only
  proves which key signed.
- To encrypt to one recipient, use `encodeVernotBQE` with a recipient key from
  `generateBQERecipientKeyPair` (X-Wing: ML-KEM-768 + X25519).

## Licence

Apache-2.0. Cipher & Row promises not to use its patents against anyone who
implements the VERNOT spec; the pledge is in `PATENTS.md`.
