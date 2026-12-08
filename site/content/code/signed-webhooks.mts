// Signed webhooks and API calls (preview). Run from a checkout of draft PR 86:
//   cp signed-webhooks.mts benchmark/ && npx tsx benchmark/signed-webhooks.mts
import {
  generateSigningKey, publicEntry, trustKeySet, signWebhook, verifyWebhook,
  verifyHmacV1, signHttpMessage, verifyHttpMessage, webhookReceiptWire, receiptWireMatches,
} from "../src/vernot/webhooks";
import { ReplayGuard } from "../src/vernot/replayGuard";

// Sender: one ML-DSA-44 key, plus Ed25519 if receivers want hybrid.
const pq = generateSigningKey("ml-dsa-44");
const ed = generateSigningKey("ed25519");
const keySet = { keys: [publicEntry(pq), publicEntry(ed)] }; // serve at /.well-known/vernot-webhook-keys.json

// Sender: sign one delivery. Same three headers as Standard Webhooks.
const delivery = {
  endpointId: "ep_acme_billing",
  msgId: "msg_2Ab9",
  timestamp: Math.floor(Date.now() / 1000),
  body: '{"type":"invoice.paid","invoice":"inv_881","amount":4200}',
};
const headers = signWebhook(delivery, [pq, ed], { hmacSecret: "whsec_c2VjcmV0LWZvci1vbGQtcmVjZWl2ZXJz" });
console.log(Object.keys(headers), headers["webhook-signature"].split(" ").map((t) => t.split(",")[0]));

// Receiver: endpoint id from your own config, raw body bytes, sender's key set.
const keys = trustKeySet(keySet);
const replayGuard = new ReplayGuard();
const req = { endpointId: "ep_acme_billing", headers, body: delivery.body };
const v = await verifyWebhook(req, { keys, policy: "hybrid", replayGuard });
console.log(v.ok, v.ok && v.replay);

// The same delivery again is a replay; a changed body or another endpoint fails.
console.log((await verifyWebhook(req, { keys, replayGuard })) as any);
console.log((await verifyWebhook({ ...req, body: delivery.body.replace("4200", "9999") }, { keys })) as any);
console.log((await verifyWebhook({ ...req, endpointId: "ep_other" }, { keys })) as any);

// An old HMAC receiver still verifies its v1 token from the same header.
console.log(verifyHmacV1(delivery, headers["webhook-signature"], "whsec_c2VjcmV0LWZvci1vbGQtcmVjZWl2ZXJz"));

// API calls: RFC 9421 message signatures with alg ml-dsa-44.
const call = { method: "POST", url: "https://api.example.com/v1/payments", headers: { "content-type": "application/json" }, body: '{"amount":4200}' };
const signed = { ...call, headers: { ...call.headers, ...signHttpMessage(call, [pq]) } };
console.log(signed.headers["signature-input"].slice(0, 60));
console.log(await verifyHttpMessage(signed, { keys }));
console.log(await verifyHttpMessage({ ...signed, body: '{"amount":1}' }, { keys }));

// Receipt: only a digest of the delivery is signed and sent to the stamp service.
const wire = await webhookReceiptWire(delivery, pq);
console.log(wire.length, await receiptWireMatches(wire, delivery, pq.publicKey));
console.log(await receiptWireMatches(wire, { ...delivery, body: "{}" }, pq.publicKey));
