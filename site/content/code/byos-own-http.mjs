// Bring your own stack guide: send a signed envelope over your own HTTP and check it on arrival.
// Run: npm i @vernotprotocol/sdk@0.2.0 && node byos-own-http.mjs  (prints "200 ok", then "403 replay")
import { createIdentity, publicRecord, newMessage, vernot } from "@vernotprotocol/sdk";
import { createServer } from "node:http";
const me = await createIdentity(), partner = await createIdentity();
const peers = [publicRecord(me, "billing-bot"), publicRecord(partner, "erp")];
const envelope = await vernot({ identity: me, peers }).sign(newMessage("task_request", "Pay invoice INV-2209"), partner.keyId);

// Receiver: make it once. It keeps the replay store.
const receiver = vernot({ identity: partner, peers });
createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const r = await receiver.verify(JSON.parse(body), { from: me.keyId });
  if (!r.actionable) return res.writeHead(403).end(r.rejectReason);
  res.writeHead(200).end("ok"); // act on r.msg here
}).listen(8080);

// Sender: the envelope is plain JSON. Send it any way you like.
const send = () => fetch("http://localhost:8080/vernot/inbox", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(envelope),
});

const a = await send(); console.log(a.status, await a.text());
const b = await send(); console.log(b.status, await b.text());
process.exit(0);
