// buyer.mjs: the company that asks for the work.   VERNOT_API_KEY=... node buyer.mjs <their key id>
import { agreements, loadOrCreateIdentity } from "@vernotprotocol/sdk";

const identity = await loadOrCreateIdentity("./buyer-key.json");
const ours = agreements({ identity, folder: "./buyer", name: "Your company", apiKey: process.env.VERNOT_API_KEY, monthlyLimit: "500.00 USD" });

const { id, link, your_code } = await ours.offer({
  to: process.argv[2], template: "delivery", details: { order: "1042", from: "Unit 3", to: "Suite 4B" },
  price: "48.00 USD", finishBy: new Date(Date.now() + 86400000).toISOString(),
});
console.log(`Send the other company this link, and your code another way, such as by phone:\n${link}\n${your_code}`);

await ours.wait(id, (a) => a.steps[1].status === "to_check");
// Look in your own system here. Your yes makes the money owed.
await ours.check(id, "dropoff", { ok: true, how: "Scanned at the desk" });
await ours.wait(id, (a) => a.status === "done");
const { payment } = await ours.move(id, "confirm");
console.log("Okay to pay:", payment.amount, "once, with key", payment.idempotencyKey);
await ours.save(id, "agreement.json");
