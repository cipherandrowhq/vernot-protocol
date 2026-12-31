// worker.mjs: the company that does the work. No account needed.
//   node worker.mjs                          prints your key id, for the other company
//   node worker.mjs <link> <their code>      accepts and does the job
import { agreements, loadOrCreateIdentity } from "@vernotprotocol/sdk";

const [link, buyer] = process.argv.slice(2), identity = await loadOrCreateIdentity("./worker-key.json");
if (!link) { console.log(identity.keyId); process.exit(); }
const ours = agreements({ identity, folder: "./worker", name: "Your company" });

const { id } = await ours.answer(link, "accept", { trust: buyer });
await ours.submit(id, "pickup", { result: { parcels: 1 } });
await ours.submit(id, "dropoff", { price: "48.00 USD", files: { photo: "door.jpg" } });

await ours.wait(id, (a) => a.steps.every((s) => s.status === "ok"));
await ours.move(id, "finish");
const { payment } = await ours.wait(id, (a) => a.status === "confirmed");
console.log("Confirmed. They owe you", payment.amount);
