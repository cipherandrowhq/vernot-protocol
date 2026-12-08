/**
 * Section 4: content is non-empty after removing Unicode White_Space (audit R2-A10).
 * JS trim() differs: it strips U+FEFF (not White_Space) and keeps U+0085 (White_Space).
 */
import { describe, expect, it } from "vitest";
import { assertSignable, isBlankContent } from "../signable";
import { encodeVernotN, decodeVernotN } from "../encoderN";
import { validateVernot } from "../validator";
import type { VernotJ } from "../core";

const base: VernotJ = {
  id: "req_0123456789ab", type: "deal_proposal", content: "x", confidence: 0.9,
  metadata: {}, timestamp: "2026-12-03T12:00:00.000Z", signature: "a".repeat(64),
};
const blank = ["\u0085", " \u0085 ", " ", "  ", "  ", "  　", " ", "\t\n\v\f\r "];
const notBlank = ["﻿", " ﻿ ", "​", "᠎"];

const label = (c: string) => [...c].map((ch) => "U+" + ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")).join(" ");

describe("content white space follows Unicode White_Space", () => {
  for (const c of blank) {
    it(`refuses ${label(c)}`, () => {
      expect(isBlankContent(c)).toBe(true);
      expect(() => assertSignable({ ...base, content: c })).toThrow(/content is empty/);
      expect(validateVernot({ ...base, content: c }).valid).toBe(false);
    });
  }
  for (const c of notBlank) {
    it(`accepts ${label(c)} and round-trips it through N`, async () => {
      expect(isBlankContent(c)).toBe(false);
      expect(() => assertSignable({ ...base, content: c })).not.toThrow();
      const back = decodeVernotN(await encodeVernotN({ ...base, content: c }));
      expect(back.content).toBe(c);
    });
  }
});
