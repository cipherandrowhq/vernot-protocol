// A simulated drone: it signs with no connection, its camera and the door have keys of their own, and it hands in after landing.
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agreements } from "../agreements";
import { newStepCode, witnessStep } from "../job";
import { createIdentity, vernot, type VernotIdentity } from "../sdk";
import { fakeJobCloud } from "./fakeJobCloud";

const [store, drone, door, thief] = await Promise.all([11, 12, 13, 14].map((n) => createIdentity({ seed: new Uint8Array(32).fill(n) })));
const folder = () => mkdtempSync(join(tmpdir(), "robot-")), photo = join(folder(), "drop.jpg");
writeFileSync(photo, "a photo from the camera");
const sees = (who: VernotIdentity) => vernot({ identity: who, peers: [] });

async function flight(needs: Record<string, unknown>) {
  const cloud = fakeJobCloud(), base = { fetch: cloud.fetch, apiUrl: "https://cloud.test" };
  const buyer = agreements({ identity: store, folder: folder(), apiKey: "k", monthlyLimit: "100.00 USD", ...base }), robot = agreements({ identity: drone, folder: folder(), ...base });
  const o = await buyer.offer({ to: drone.keyId, template: "delivery", details: { order: "9", from: "Hub", to: "Roof 2", maxWeightKg: 5, ...needs }, price: "12.00 USD", finishBy: new Date(Date.now() + 3_600_000).toISOString() });
  const { id } = await robot.answer(o.link!, "accept", { trust: store.keyId });
  return { cloud, buyer, robot, id };
}

describe("a robot doing one step", () => {
  it("flies with no connection, a door with its own key signs what it saw, and it all arrives after landing", async () => {
    const code = newStepCode(), { cloud, buyer, robot, id } = await flight({ code, witness: [{ key_id: door.keyId, name: "Roof box 2" }] });
    // The terms carry the code's fingerprint, never the code.
    expect(JSON.stringify(await robot.read(id))).not.toContain(code);
    cloud.down = true;
    // Too heavy: refused before it takes off, and nothing is signed.
    await expect(robot.start(id, "pickup", { args: { weight_kg: 9 } })).rejects.toThrow(/weight_kg/);
    await robot.submit(id, "pickup", { args: { weight_kg: 3 }, result: { parcels: 1 } });
    const open = (await robot.start(id, "dropoff", { price: "12.00 USD" })).steps[1].witness_this!;
    const saw = await witnessStep(sees(door), drone.keyId, { ...open, says: "Lid opened, 3 kg added" });
    expect(await robot.submit(id, "dropoff", { files: { photo }, code, witness: [saw] })).toMatchObject({ mailbox: "no_answer" });
    cloud.down = false;
    await robot.read(id);
    expect((await buyer.read(id)).steps[1]).toMatchObject({ status: "to_check", files: [{ label: "photo" }], backed_by: [{ what: "code" }, { what: "witness", name: "Roof box 2", says: "Lid opened, 3 kg added" }] });
  }, 40_000);

  it("a statement from another flight, or signed by the drone or a stranger, does not count for the door's", async () => {
    const need = { witness: [{ key_id: door.keyId, name: "Roof box 2" }] }, one = await flight(need), two = await flight(need);
    for (const f of [one, two]) await f.robot.submit(f.id, "pickup", { args: { weight_kg: 1 } });
    const a = (await one.robot.start(one.id, "dropoff", { price: "12.00 USD" })).steps[1].witness_this!, b = (await two.robot.start(two.id, "dropoff", { price: "12.00 USD" })).steps[1].witness_this!;
    const old = await witnessStep(sees(door), drone.keyId, { ...a, says: "Lid opened" });
    for (const w of [old, await witnessStep(sees(drone), store.keyId, { ...b, says: "Lid opened" }), await witnessStep(sees(thief), drone.keyId, { ...b, says: "Lid opened" })])
      await expect(two.robot.submit(two.id, "dropoff", { files: { photo }, witness: [w] })).rejects.toThrow(/witness Roof box 2/);
    expect((await two.robot.submit(two.id, "dropoff", { files: { photo }, witness: [await witnessStep(sees(door), drone.keyId, { ...b, says: "Lid opened" })] })).steps[1].status).toBe("to_check");
  });

  it("KNOWN LIMIT: a code read out over the phone passes, so a code alone never makes the money owed here", async () => {
    const code = newStepCode(), { buyer, robot, id } = await flight({ code });
    await robot.submit(id, "pickup", { args: { weight_kg: 1 } });
    // The drone never left. Someone at the place told it the code.
    await robot.submit(id, "dropoff", { price: "12.00 USD", files: { photo }, code });
    const s = await buyer.read(id);
    expect(s.steps[1].status).toBe("to_check");
    expect(s.payment?.status).toBe("not_yet");
    await buyer.check(id, "dropoff", { ok: false, reason: "The box is empty" });
    expect((await buyer.read(id)).steps[1].status).toBe("failed");
  });

  it("a code short enough to guess is refused", async () => { await expect(flight({ code: "4821" })).rejects.toThrow(/16 characters/); });
});
