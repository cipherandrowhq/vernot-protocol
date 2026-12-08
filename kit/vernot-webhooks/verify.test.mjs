import { readFileSync } from "node:fs";
import { verifyVernotWebhook } from "./verify.mjs";
const v = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url)));
let bad = 0;
for (const c of v.cases) {
  const got = verifyVernotWebhook({ endpointId: c.endpoint_id, headers: c.headers, body: c.body, keys: v.keys, nowSec: Number(c.headers["webhook-timestamp"]) });
  console.log(c.name, got === c.expect ? "ok" : "MISMATCH");
  if (got !== c.expect) bad++;
}
process.exit(bad ? 1 : 0);
