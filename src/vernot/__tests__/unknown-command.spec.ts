import { describe, expect, it } from "vitest";
import { main } from "../../../kit/vernot-sdk/bin/vernot";

describe("CLI unknown commands", () => {
  it("names the command before usage on stderr", async () => {
    const errors: string[] = [];
    const code = await main(["frobnicate"], { out: () => {}, err: (s) => errors.push(s) });
    expect(code).toBe(2);
    expect(errors[0].split("\n").slice(0, 2)).toEqual(["unknown command frobnicate", "usage:"]);
  });
});
