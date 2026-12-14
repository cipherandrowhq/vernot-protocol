// Key records round-trip through JSON, and a malformed pinned record is refused up front as
// invalid_key_record instead of failing later as key_expired.
import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord, keyRecordToJson, keyRecordFromJson, vernot, newMessage } from "../sdk";

describe("key record JSON", () => {
  it("round-trips through JSON and verifies with the parsed record", async () => {
    const a = await createIdentity(), b = await createIdentity();
    const json = JSON.parse(JSON.stringify(keyRecordToJson(publicRecord(a, "agent-a", "acme"))));
    expect(typeof json.public_key).toBe("string");
    const rec = keyRecordFromJson(json);
    expect(rec).toEqual({ ...publicRecord(a, "agent-a", "acme"), registered_at: rec.registered_at });
    const va = vernot({ identity: a, peers: [publicRecord(b)] });
    const vb = vernot({ identity: b, peers: [rec] });
    const env = await va.sign(newMessage("agent_message", "hi"), b.keyId);
    expect((await vb.verify(env, { anySender: true })).verified).toBe(true);
  });

  it("fills the optional fields of a minimal peers-file entry", async () => {
    const a = await createIdentity();
    const { key_id, public_key, algorithm } = keyRecordToJson(publicRecord(a));
    const rec = keyRecordFromJson({ key_id, public_key, algorithm });
    expect(rec.expires_at).toBeNull();
    expect(rec.revoked_at).toBeNull();
  });

  it("refuses malformed records with invalid_key_record", async () => {
    const a = await createIdentity();
    const good = keyRecordToJson(publicRecord(a));
    expect(() => keyRecordFromJson({ ...good, public_key: 42 })).toThrow(/invalid_key_record/);
    expect(() => keyRecordFromJson({ ...good, algorithm: "RSA" })).toThrow(/invalid_key_record.*algorithm/);
    expect(() => keyRecordFromJson({ ...good, expires_at: "soon" })).toThrow(/invalid_key_record.*expires_at/);
    expect(() => keyRecordFromJson("nope")).toThrow(/invalid_key_record/);
  });

  it("refuses a pinned record with a missing expires_at instead of calling the key expired", async () => {
    const a = await createIdentity(), b = await createIdentity();
    const { expires_at: _drop, ...partial } = publicRecord(b);
    expect(() => vernot({ identity: a, peers: [partial as never] })).toThrow(/invalid_key_record.*expires_at/);
  });
});
