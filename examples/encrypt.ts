// A private message: signed by the sender, readable only by one recipient. Run from the repo root:
//   npm run example:encrypt
import { createIdentity, publicRecord, vernot, freshId } from "../src/vernot/sdk";
import { generateBQERecipientKeyPair } from "../src/vernot/encoderBQE";

// 1. Each agent has an ML-DSA-44 signing key. The clinic also has an X-Wing key
//    (X25519 + ML-KEM-768) for encryption, and publishes its public half.
const clinic = await createIdentity();
const payer = await createIdentity();
const payerXwing = generateBQERecipientKeyPair();
const peers = [publicRecord(clinic, "clinic-bot", "clinic"), publicRecord(payer, "payer-bot", "insurer")];

// 2. The clinic signs, then encrypts to the payer's X-Wing key (VERNOT-BQE).
const request = {
  id: freshId("req"), type: "task_request", content: "Prior authorization request for patient 4471",
  confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "",
};
const sealed = await vernot({ identity: clinic, peers }).encrypt(request, payerXwing.publicKey);
const onWire = Buffer.from((sealed as { wire: string }).wire, "base64url").toString("latin1");
console.log(`sealed:    ${sealed.format}, plaintext on the wire: ${onWire.includes("patient 4471")}`);

// 3. The payer decrypts with its X-Wing secret key, then checks signer, recipient, freshness and replay.
const opened = await vernot({ identity: payer, peers, xwingSecretKey: payerXwing.secretKey }).verify(sealed, { from: clinic.keyId });
console.log(`opened:    ${opened.verified} "${opened.msg?.content}"`);

// 4. Another agent with its own X-Wing key cannot read it.
const other = await createIdentity();
const otherXwing = generateBQERecipientKeyPair();
const wrong = await vernot({ identity: other, peers: [...peers, publicRecord(other)], xwingSecretKey: otherXwing.secretKey }).verify(sealed, { from: clinic.keyId });
console.log(`wrong key: ${wrong.verified} (${wrong.rejectReason})`);

if (onWire.includes("patient 4471") || !opened.verified || wrong.verified) process.exit(1);
