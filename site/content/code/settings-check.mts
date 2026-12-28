// Checks the key table in "Choose your settings" (LEVELS in content/compliance-data.mjs). Run from the repo root:
//   npx tsx site/vernot/content/code/settings-check.mts
import { createIdentity, publicRecord, vernot, newMessage, generateBQERecipientKeyPair, blindStampRequest } from "../../../../src/vernot/index";
import { LEVELS } from "../compliance-data.mjs";

const box = generateBQERecipientKeyPair();
const works = async (f: () => unknown) => { try { await f(); return true; } catch { return false; } };
const opts = [{}, { hybrid: true }, { alg: "ML-DSA-65" as const }, { alg: "ML-DSA-87" as const }];
const out = [];
for (const [i, o] of opts.entries()) {
  const me = await createIdentity(o), them = await createIdentity();
  const peers = [publicRecord(me, "a", "acme"), publicRecord(them, "b", "acme")];
  const v = vernot({ identity: me, peers });
  const env = await v.sign(newMessage("task_request", "hello"), them.keyId);
  out.push({
    call: LEVELS[i].call,
    verifies: (await vernot({ identity: them, peers }).verify(env, { from: me.keyId })).actionable,
    seal: await works(() => v.encrypt(newMessage("task_request", "hello"), box.publicKey)),
    blind: await works(() => blindStampRequest(new Uint8Array(Buffer.from(env.wire, "base64url")), me.publicKey)),
  });
}
console.log(JSON.stringify(out));
