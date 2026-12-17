// The SDK entry exports the record helpers without clashing with delegation's scopeAllows.
import { describe, expect, it } from "vitest";
import * as sdk from "../index";

describe("stamp any record: SDK exports", () => {
  it("scopeAllows stays delegation's; the record one is stampScopeAllows", () => {
    expect(sdk.scopeAllows(["pay:*"], "pay:send")).toBe(true);
    expect(sdk.stampScopeAllows("everything", "recording")).toBe(true);
    expect(sdk.stampScopeAllows("tools", "transcript")).toBe(false);
    expect(typeof sdk.stampRecord).toBe("function");
    expect(typeof sdk.verifyRecord).toBe("function");
  });
});
