// Adversarial finding AD-01: a number literal that rounds to the signed double but differs as a decimal.
import { describe, expect, it } from "vitest";
import { parseIJson } from "../ijson";

describe("parseIJson: number literals must be exactly the value parsed", () => {
  it.each(["100.4999999999999999999", "1e-400", "0.1000000000000000000001", "0.10000000000000001", "-1e-999"])("refuses %s", (n) => {
    expect(() => parseIJson(`{"amount":${n}}`)).toThrow(/not exactly representable/);
  });
  it.each([["100.5", 100.5], ["1.0", 1], ["1E2", 100], ["-12.5e-3", -0.0125], ["0.30000000000000004", 0.30000000000000004], ["5e-324", 5e-324], ["123.450", 123.45], ["-0", -0], ["0.0", 0]])("accepts %s", (lit, v) => {
    expect((parseIJson(`{"n":${lit}}`) as { n: number }).n).toBe(v);
  });
});
