// Checks deliveries signed by the Python and Go senders with the Node receiver.
// node cross.test.mjs py-delivery.json go-delivery.json
import { readFileSync } from "node:fs";
import { verifyVernotWebhook } from "./verify.mjs";
const v = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url)));
let bad = 0;
for (const p of process.argv.slice(2)) {
  const d = JSON.parse(readFileSync(p));
  const ok = verifyVernotWebhook({ endpointId: d.endpoint_id, headers: d.headers, body: d.body, keys: v.keys, nowSec: Number(d.headers["webhook-timestamp"]) });
  const tampered = verifyVernotWebhook({ endpointId: d.endpoint_id, headers: d.headers, body: d.body + " ", keys: v.keys, nowSec: Number(d.headers["webhook-timestamp"]) });
  console.log(d.sender, ok && !tampered ? "ok" : "MISMATCH");
  if (!ok || tampered) bad++;
}
process.exit(bad ? 1 : 0);
