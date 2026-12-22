// SPDX-License-Identifier: Apache-2.0
// Software WebAuthn authenticator for tests: ES256, no network, throwaway keys.
import { createHash, generateKeyPairSync, sign, createPublicKey, type KeyObject } from "node:crypto";

const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const sha = (b: string | Uint8Array) => createHash("sha256").update(b).digest();

export interface Assertion { authenticatorData: Uint8Array; clientDataJSON: Uint8Array; signature: Uint8Array }
export interface AssertOpts { challenge: string; rpId?: string; origin?: string; flags?: number; signCount?: number; type?: string; crossOrigin?: boolean; clientData?: Record<string, unknown> }

export class SoftAuthenticator {
  readonly privateKey: KeyObject; readonly publicKey: KeyObject;
  counter = 0;
  constructor(readonly rpId = "approve.example.com", readonly origin = "https://approve.example.com") {
    const k = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.privateKey = k.privateKey; this.publicKey = k.publicKey;
  }
  /** COSE_Key (EC2, ES256) as the authenticator would return at registration. */
  coseKey(): Uint8Array {
    const j = this.publicKey.export({ format: "jwk" }) as { x: string; y: string };
    const x = Buffer.from(j.x, "base64url"), y = Buffer.from(j.y, "base64url");
    return Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]), x, Buffer.from([0x22, 0x58, 0x20]), y]);
  }
  assert(o: AssertOpts): Assertion {
    const count = o.signCount ?? ++this.counter;
    const ad = Buffer.alloc(37);
    sha(o.rpId ?? this.rpId).copy(ad, 0);
    ad[32] = o.flags ?? 0x05; // UP + UV
    ad.writeUInt32BE(count, 33);
    const clientDataJSON = Buffer.from(JSON.stringify({ type: o.type ?? "webauthn.get", challenge: o.challenge, origin: o.origin ?? this.origin, crossOrigin: o.crossOrigin ?? false, ...o.clientData }));
    const signature = sign("sha256", Buffer.concat([ad, sha(clientDataJSON)]), { key: this.privateKey, dsaEncoding: "der" });
    return { authenticatorData: ad, clientDataJSON, signature };
  }
}
export const toJwk = (k: KeyObject) => k.export({ format: "jwk" });
export { b64u, createPublicKey };
