// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { dropNulls, takesNull } from "../src/nulls";

const shape = {
  title: z.string(), to: z.string().optional().describe("Who"), confidence: z.number().nullable().optional(), result: z.unknown().optional(),
  steps: z.array(z.object({ id: z.string(), price: z.string().optional() })).max(2).optional(), by_step: z.record(z.string(), z.object({ price: z.string().optional() })).optional(),
};
const parse = (v: unknown) => z.object(takesNull(shape)).safeParse(v);

describe("null for an input that was left out", () => {
  it("counts as not given, also inside lists and records", () => {
    expect(parse({ title: "a", to: null, steps: [{ id: "x", price: null }], by_step: { x: { price: null } } }).data).toEqual({ title: "a", steps: [{ id: "x" }], by_step: { x: {} } });
  });
  it("stays where null means something, and in free JSON", () => {
    expect(parse({ title: "a", confidence: null, result: { a: null, b: [null] } }).data).toEqual({ title: "a", confidence: null, result: { a: null, b: [null] } });
  });
  it("is still refused for an input that is needed, and other rules still hold", () => {
    expect(parse({ title: null }).success).toBe(false);
    expect(parse({ title: "a", steps: [{ id: null }] }).success).toBe(false);
    expect(parse({ title: "a", steps: [{ id: "1" }, { id: "2" }, { id: "3" }] }).success).toBe(false);
    expect(parse({ title: "a", to: 5 }).success).toBe(false);
  });
  it("keeps names it does not know, so a wrong name is still reported", () => {
    expect(dropNulls(z.object({ a: z.string().optional() }), { a: null, b: null })).toEqual({ b: null });
  });
  it("does not change the listed inputs", () => {
    expect(z.toJSONSchema(z.object(takesNull(shape)), { io: "input" })).toEqual(z.toJSONSchema(z.object(shape), { io: "input" }));
  });
});
