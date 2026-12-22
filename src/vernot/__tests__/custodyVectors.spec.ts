// The custody vectors pin the challenge bytes and the record rules of spec 12.2.1.
import { expect, it } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";
import DOC from "../../../test-vectors/vernot-custody.json";
import { bytesToHex } from "../codebook";
import { checkKeyCustody, custodyExt, type KeyCustody } from "../custody";
import { custodyChallenge, type CustodyBinding } from "../custodyEvidence";

it.each(DOC.challenges)("challenge: $name", (c) => {
  expect(bytesToHex(custodyChallenge(c.binding as CustodyBinding))).toBe(c.challenge_hex);
  expect(bytesToHex(sha256(new TextEncoder().encode(c.text)))).toBe(c.challenge_hex);
});
it.each(DOC.records)("record: $name", (r) => {
  expect(checkKeyCustody(r.custody)).toBe(r.valid);
  if (r.valid) expect(custodyExt(r.custody as KeyCustody) ?? null).toEqual(r.ext);
});
