/** Writes kit/vernot-webhooks/vectors.json: fixed deliveries the Node, Python and Go verifiers must agree on. */
import { writeFileSync } from "node:fs";
import { generateSigningKey, publicEntry, signWebhook } from "../src/vernot/webhooks";

const pq = generateSigningKey("ml-dsa-44", new Uint8Array(32).fill(1));
const ed = generateSigningKey("ed25519", new Uint8Array(32).fill(3));
const base = { endpointId: "ep_123", msgId: "msg_2Ab9", timestamp: 1764800000, body: '{"type":"invoice.paid","amount":4200}' };
const h = signWebhook(base, [pq, ed]);
const cases = [
  { name: "valid", endpoint_id: base.endpointId, headers: h, body: base.body, expect: true },
  { name: "body_changed", endpoint_id: base.endpointId, headers: h, body: base.body.replace("4200", "9999"), expect: false },
  { name: "other_endpoint", endpoint_id: "ep_456", headers: h, body: base.body, expect: false },
  { name: "timestamp_changed", endpoint_id: base.endpointId, headers: { ...h, "webhook-timestamp": "1764800001" }, body: base.body, expect: false },
];
writeFileSync("kit/vernot-webhooks/vectors.json", JSON.stringify({
  note: "Verify with now = webhook-timestamp (the vectors are old on purpose). Each case's expect is the vn1 result.",
  keys: [publicEntry(pq), publicEntry(ed)],
  cases,
}, null, 2) + "\n");
console.log("wrote", cases.length, "cases");
