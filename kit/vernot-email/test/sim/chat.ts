// SPDX-License-Identifier: Apache-2.0
// Fake Slack and Teams edges: signed webhooks, Bot Framework tokens, and a human who approves, edits or rejects.
import { createHmac, generateKeyPairSync, sign, type KeyObject } from "node:crypto";

export const slackSign = (secret: string, ts: number | string, body: string) => "v0=" + createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex");

export function slackRequest(secret: string, body: string, o: { ts?: number; retry?: number } = {}) {
  const ts = o.ts ?? Math.floor(Date.now() / 1000);
  return { timestamp: String(ts), signature: slackSign(secret, ts, body), body, retryNum: o.retry };
}

export const slackEvent = (id: string, text: string) => JSON.stringify({ type: "event_callback", event_id: id, event: { type: "message", text } });
export const slackApprove = (id: string, user: string, action: "approve" | "reject") => JSON.stringify({ type: "block_actions", trigger_id: id, user: { id: user }, actions: [{ action_id: action }] });

const b64u = (x: string | Buffer) => Buffer.from(x).toString("base64url");

/** A Bot Framework-style issuer: RS256 keys, a JWKS, and tokens with chosen claims. */
export class FakeBotIssuer {
  private k = generateKeyPairSync("rsa", { modulusLength: 2048 });
  readonly kid = "k1";
  get jwks() { return [{ ...(this.k.publicKey.export({ format: "jwk" }) as object), kid: this.kid, alg: "RS256", use: "sig" }]; }
  token(claims: Record<string, unknown>, o: { alg?: string; key?: KeyObject; kid?: string } = {}) {
    const h = b64u(JSON.stringify({ alg: o.alg ?? "RS256", typ: "JWT", kid: o.kid ?? this.kid }));
    const p = b64u(JSON.stringify(claims));
    if ((o.alg ?? "RS256") === "none") return `${h}.${p}.`;
    if (o.alg === "HS256") return `${h}.${p}.` + createHmac("sha256", "x").update(`${h}.${p}`).digest("base64url");
    const s = sign("RSA-SHA256", Buffer.from(`${h}.${p}`), o.key ?? this.k.privateKey);
    return `${h}.${p}.${s.toString("base64url")}`;
  }
  other() { return generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey; }
}
