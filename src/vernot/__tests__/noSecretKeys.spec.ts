/**
 * The API never accepts secret key material (audit round 1, A4).
 */
import { describe, expect, it } from "vitest";
import { findSecretKeyMaterial } from "../secretKeyGuard";

describe("findSecretKeyMaterial", () => {
  it("flags secret-key body fields at any depth", () => {
    expect(findSecretKeyMaterial({ secret_key_hex: "ab" }, new Headers())).toBe("secret_key_hex");
    expect(findSecretKeyMaterial({ sender_secret_key_hex: "ab" }, new Headers())).toBe("sender_secret_key_hex");
    expect(findSecretKeyMaterial({ recipient_secret_key_hex: "ab" }, new Headers())).toBe("recipient_secret_key_hex");
    expect(findSecretKeyMaterial({ keys: { secretKey: "ab" } }, new Headers())).toBe("secretKey");
    expect(findSecretKeyMaterial({ private_key: "ab" }, new Headers())).toBe("private_key");
  });

  it("flags secret-key headers", () => {
    expect(findSecretKeyMaterial(null, new Headers({ "X-Vernot-Recipient-SK": "ab" }))).toBe("x-vernot-recipient-sk");
    expect(findSecretKeyMaterial(null, new Headers({ "X-Vernot-Secret-Key": "ab" }))).toBe("x-vernot-secret-key");
  });

  it("passes public keys and ordinary bodies", () => {
    expect(findSecretKeyMaterial({ public_key_hex: "ab", sender_public_key_hex: "cd", message: { content: "secret_key_hex" } }, new Headers({ "X-Vernot-Public-Key": "ab" }))).toBeNull();
    expect(findSecretKeyMaterial(null, new Headers())).toBeNull();
  });
});
