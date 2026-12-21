import { describe, it, expect } from "vitest";
import { isNotFound } from "../receipts/rpcErrors";
import { AttestError } from "../receipts/attester";

describe("isNotFound", () => {
  it("reads the code on a local AttestError", () => expect(isNotFound(new AttestError("not_found"))).toBe(true));
  it("reads the message when RPC dropped the code (live preview answered 503 for an index past the tree)", () => {
    expect(isNotFound(new Error("not_found"))).toBe(true);
  });
  it("does not treat other errors as not found", () => {
    expect(isNotFound(new AttestError("leaf_missing"))).toBe(false);
    expect(isNotFound(new Error("Durable Object is overloaded"))).toBe(false);
    expect(isNotFound(null)).toBe(false);
  });
});
