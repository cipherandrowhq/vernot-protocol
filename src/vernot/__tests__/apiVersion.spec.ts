import { describe, it, expect } from "vitest";
import { v1ToLegacy, legacyToV1, deprecationHeaders } from "../apiVersion";

describe("public API under /v1", () => {
  it("maps public /v1 paths to their handlers and back", () => {
    expect(v1ToLegacy("/v1/stamp")).toBe("/api/vernot/stamp");
    expect(v1ToLegacy("/v1/public-keys/abc")).toBe("/api/vernot/public-keys/abc");
    expect(v1ToLegacy("/v1/receipts/41/stamp.svg")).toBe("/api/vernot/receipts/41/stamp.svg");
    expect(v1ToLegacy("/v1/account/api-keys")).toBe("/api/vernot/account/api-keys");
    expect(legacyToV1("/api/vernot/stamp")).toBe("/v1/stamp");
    expect(legacyToV1("/api/vernot/revocations/consistency")).toBe("/v1/revocations/consistency");
  });

  it("leaves dashboard, staff and webhook routes, and other /v1 paths, alone", () => {
    for (const p of ["/v1/portal/me", "/v1/admin/usage", "/v1/billing/paddle-webhook", "/v1/tenant/preferences", "/v1/sign", "/v1", "/v1/"]) {
      expect(v1ToLegacy(p)).toBeNull();
    }
    for (const p of ["/api/vernot/portal/me", "/api/vernot/admin/usage", "/api/vernot/sandbox/request", "/api/vernot/sso/workos-webhook", "/api/vernot", "/api/message"]) {
      expect(legacyToV1(p)).toBeNull();
    }
  });

  it("marks the old path deprecated with a link to the new one", () => {
    expect(deprecationHeaders("/v1/stamp")).toEqual({ Deprecation: "true", Link: '</v1/stamp>; rel="successor-version"' });
  });
});
