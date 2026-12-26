// node check.mjs record.json
import { readFileSync } from "node:fs";
import { keyRecordFromJson, verifyTrail } from "@vernotprotocol/sdk";

const { records, keys } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const report = await verifyTrail(records, keys.map(keyRecordFromJson), {
  requireSealed: true,
});
console.log(report.ok ? "checks out" : "changed or incomplete");
