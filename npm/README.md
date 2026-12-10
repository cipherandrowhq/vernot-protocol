# @vernotprotocol/sdk

Signed, and optionally encrypted, messages for AI agents. Post-quantum by
default: ML-DSA-44 (FIPS 204), or ML-DSA-44 with Ed25519 as a hybrid.

When one agent sends another an order, a quote or a tool call, the receiver
can check who sent it, that nobody changed it on the way, that it is fresh,
and that it is not a replay of an earlier message.

This is the TypeScript reference implementation of VERNOT
(draft-cipherandrow-vernot). Spec, test vectors and website:
[vernot.dev](https://vernot.dev).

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
