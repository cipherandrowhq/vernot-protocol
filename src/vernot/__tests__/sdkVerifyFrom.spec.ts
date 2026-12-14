// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord, vernot, newMessage } from "../index";

async function pair() {
  const me = await createIdentity();
  const them = await createIdentity();
  const peers = [publicRecord(me, "a", "o"), publicRecord(them, "b", "o")];
  const env = await vernot({ identity: me, peers }).sign(newMessage("task_request", "Order 40 units"), them.keyId);
  return { me, rx: vernot({ identity: them, peers }), env };
}

describe("sdk verify() needs the sender you expect", () => {
  it("refuses a live check without `from`, and leaves the replay slot unused", async () => {
    const { me, rx, env } = await pair();
    const r = await rx.verify(env);
    expect(r).toMatchObject({ verified: false, actionable: false, rejectReason: "sender_mismatch" });
    // Nothing was consumed: the same envelope still verifies once with `from`.
    expect(await rx.verify(env, { from: me.keyId })).toMatchObject({ verified: true, actionable: true });
    expect((await rx.verify(env, { from: me.keyId })).rejectReason).toBe("replay");
  });

  it("refuses an empty `from` list and an undefined one alike", async () => {
    const { rx, env } = await pair();
    await expect(rx.verify(env, { from: [] })).rejects.toThrow(TypeError);
    expect((await rx.verify(env, {})).verified).toBe(false);
  });

  it("anySender: true is the explicit opt-out for relays: verified, never actionable", async () => {
    const { rx, env } = await pair();
    expect(await rx.verify(env, { anySender: true })).toMatchObject({ verified: true, actionable: false, notActionableReason: "sender_not_named" });
  });
});
