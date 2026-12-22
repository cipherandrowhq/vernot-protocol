// SPDX-License-Identifier: Apache-2.0
// Real nodemailer -> real SMTP server, and the real Slack client -> a local chat.postMessage. Run from a folder with the packed kit installed.
import http from "node:http";
import { createIdentity, publicRecord } from "@vernotprotocol/sdk";
import { EmailTrail, chatTrail, chatPayload, composeMessage, smtpSender, slackSender, verifyEmail, verifyChat } from "@vernotprotocol/email";
import nodemailer from "nodemailer";
import { SMTPServer } from "smtp-server";
import { WebClient } from "@slack/web-api";

const ok = (c, m) => { if (!c) { console.error("FAIL:", m); process.exit(1); } console.log("ok:", m); };
const agent = await createIdentity(), jane = await createIdentity();
const peers = [publicRecord(agent), publicRecord(jane)];

// 1. Email over a real SMTP conversation.
const got = [];
const smtp = new SMTPServer({ authOptional: true, disabledCommands: ["STARTTLS"], onData(stream, _s, cb) { const b = []; stream.on("data", (c) => b.push(c)); stream.on("end", () => { got.push(Buffer.concat(b).toString("utf8")); cb(); }); } });
await new Promise((r) => smtp.listen(0, "127.0.0.1", r));
const transport = nodemailer.createTransport({ host: "127.0.0.1", port: smtp.server.address().port, secure: false, ignoreTLS: true });
const draft = { subject: "Your refund", text: "Hi Sam, your refund is on its way." };
const to = ["sam@example.com"];
const t = EmailTrail.start({ agent });
await t.drafted(draft, { model: "m", prompt: "p", to });
await t.reviewed({ approver: jane, decision: "approved", draft, final: draft });
const { raw } = composeMessage(draft, { from: "help@acme.com", to });
await t.send(raw, smtpSender(transport, raw, { from: "help@acme.com", to }), { to });
const closed = await t.close();
const v = await verifyEmail(closed.records, peers, { approvers: [jane.keyId], draft, final: draft, sent: raw });
ok(v.ok, "email trail verifies after a real SMTP send");
ok(got.length === 1 && got[0].replace(/\r\n/g, "\n").trim() === raw.replace(/\r\n/g, "\n").trim(), "the bytes the SMTP server received are the bytes that were signed");
smtp.close();

// 2. Slack through the real client against a local chat.postMessage.
const seen = [];
const api = http.createServer((req, res) => { const b = []; req.on("data", (c) => b.push(c)); req.on("end", () => { seen.push({ url: req.url, body: Buffer.concat(b).toString() }); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ ok: true, ts: "1700000000.000100", channel: "C1" })); }); });
await new Promise((r) => api.listen(0, "127.0.0.1", r));
const slack = new WebClient("xoxb-local", { slackApiUrl: `http://127.0.0.1:${api.address().port}/api/` });
const c = chatTrail("slack", { agent });
const final = { subject: "", text: "Refund approved, 3 to 5 days." };
await c.drafted(final, { model: "m", prompt: "p", to: ["C1"] });
await c.reviewed({ approver: jane, decision: "approved", draft: final, final });
const payload = chatPayload(final, { channel: "C1" });
await c.send(payload, slackSender(slack, payload), { to: ["C1"] });
const cc = await c.close();
const vc = await verifyChat("slack", cc.records, peers, { approvers: [jane.keyId], final, sent: payload });
ok(vc.ok, "slack trail verifies after a real Slack client call");
ok(seen.length === 1 && seen[0].url.endsWith("chat.postMessage") && seen[0].body.includes("Refund"), "the Slack client posted the signed text to chat.postMessage");
api.close();
console.log("trail ok: true");
