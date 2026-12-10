// Runs against the published SDK: npm i @vernotprotocol/sdk@0.1.0 && node partner-proof.mjs
// Backs the posts in content/posts-gaps.mjs (redactable trail, partial disclosure, offline check).
import { writeFileSync, readFileSync } from "node:fs";
import { createIdentity, publicRecord, keyRecordToJson, keyRecordFromJson, Trail, parseTrail, verifyTrail } from "@vernotprotocol/sdk";

// Company A
const agent = await createIdentity();
const trail = new Trail({ identity: agent, peers: [] }, { redactable: true });
await trail.call("c1", "approve_refund", { order: "A-1042", amount: 1800, customer_email: "pat@example.com" });
await trail.result("c1", { approved: true, ref: "RF-77" });
await trail.flush();
writeFileSync("trail.jsonl", trail.records.map(r => JSON.stringify(r)).join("\n"));

// Share: keep the call's arguments, drop the result's values
const share = trail.records.map(r => r.kind === "tool_result" ? (({ values, salts, ...rest }) => rest)(r) : r);
writeFileSync("share.jsonl", share.map(r => JSON.stringify(r)).join("\n"));
writeFileSync("company-a-key.json", JSON.stringify(keyRecordToJson(publicRecord(agent, "refund-agent", "company-a"))));

// Company B: offline, files only
const peers = [keyRecordFromJson(JSON.parse(readFileSync("company-a-key.json", "utf8")))];
const got = parseTrail(readFileSync("share.jsonl", "utf8"));
console.log("shared copy:", await verifyTrail(got, peers));
console.log("signed content of call:", got[0].envelope.content ?? "(binary)");

// Nothing disclosed at all
const none = got.map(({ values, salts, ...r }) => r);
console.log("fully redacted:", (await verifyTrail(none, peers)).ok);

// A changed amount
const forged = parseTrail(readFileSync("share.jsonl", "utf8"));
forged[0].values.arguments.amount = 180;
console.log("changed amount:", await verifyTrail(forged, peers));

// A dropped record
console.log("dropped result:", (await verifyTrail(got.slice(0, 1), peers)));
console.log("values kept in share:", JSON.stringify(got[0].values), "result values:", got[1].values);
