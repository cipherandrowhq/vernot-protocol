/**
 * VERNOT Codebook Tests
 * Coverage target: src/vernot/codebook.ts
 */

import { describe, it, expect } from "vitest";
import {
  TYPE_MAP,
  REVERSE_TYPE,
  CLASSIFICATION,
  REVERSE_CLASSIFICATION,
  KEY_CODEBOOK_CORE,
  KEY_CODEBOOK_GOV,
  KEY_CODEBOOK_INSURANCE,
  KEY_CODEBOOK_CONSTRUCTION,
  VALUE_CODEBOOK,
  REVERSE_VAL,
  ID_PREFIX,
  REVERSE_PREFIX,
  VERSION,
  buildKeyCodebook,
  buildReverseKeyCodebook,
  concatBufs,
  hexToBytes,
  applySubstitution,
  generateSubstitutionTable,
  CLASSIFICATION_POLICIES,
  KEY_CODEBOOK,
  REVERSE_KEY,
} from "../codebook";

// ─── 1. TYPE_MAP and REVERSE_TYPE ───────────────────────────────────────────────

describe("codebook — TYPE_MAP", () => {
  it("contains all expected core message types", () => {
    const expected = [
      "deal_proposal", "deal_counter", "deal_accept", "deal_reject",
      "support_query", "support_response", "fallback_response",
      "error", "reasoning",
    ];
    for (const type of expected) {
      expect(TYPE_MAP[type]).toBeDefined();
    }
  });

  it("contains government/military extension types", () => {
    const govTypes = [
      "contract_solicitation", "contract_response",
      "contract_award", "contract_modification",
      "classified_request", "classified_response",
    ];
    for (const type of govTypes) {
      expect(TYPE_MAP[type]).toBeDefined();
    }
  });

  it("contains document extraction types", () => {
    expect(TYPE_MAP["document_extraction"]).toBe(0x20);
    expect(TYPE_MAP["document_verification"]).toBe(0x21);
  });

  it("has no duplicate code values", () => {
    const values = Object.values(TYPE_MAP);
    const unique = new Set(values);
    expect(unique.size).toBe(values.length);
  });

  it("all values are single-byte (0x00-0xFF)", () => {
    for (const v of Object.values(TYPE_MAP)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(0xFF);
    }
  });
});

describe("codebook — REVERSE_TYPE", () => {
  it("maps every TYPE_MAP value back to its key", () => {
    for (const [name, code] of Object.entries(TYPE_MAP)) {
      expect(REVERSE_TYPE[code]).toBe(name);
    }
  });

  it("has same number of entries as TYPE_MAP", () => {
    expect(Object.keys(REVERSE_TYPE).length).toBe(Object.keys(TYPE_MAP).length);
  });
});

// ─── 2. CLASSIFICATION ─────────────────────────────────────────────────────────

describe("codebook — CLASSIFICATION", () => {
  it("defines all required classification levels", () => {
    expect(CLASSIFICATION.UNCLASSIFIED).toBe(0x00);
    expect(CLASSIFICATION.CUI).toBe(0x01);
    expect(CLASSIFICATION.CONFIDENTIAL).toBe(0x02);
    expect(CLASSIFICATION.SECRET).toBe(0x03);
    expect(CLASSIFICATION.TOP_SECRET).toBe(0x04);
    expect(CLASSIFICATION.TOP_SECRET_SCI).toBe(0x05);
    expect(CLASSIFICATION.FOUO).toBe(0x06);
  });

  it("has no duplicate classification values", () => {
    const values = Object.values(CLASSIFICATION);
    const unique = new Set(values);
    expect(unique.size).toBe(values.length);
  });

  it("REVERSE_CLASSIFICATION maps all values back", () => {
    for (const [name, code] of Object.entries(CLASSIFICATION)) {
      expect(REVERSE_CLASSIFICATION[code]).toBe(name);
    }
  });
});

// ─── 3. CLASSIFICATION_POLICIES ─────────────────────────────────────────────────

describe("codebook — CLASSIFICATION_POLICIES", () => {
  it("has a policy for every classification level except FOUO", () => {
    expect(CLASSIFICATION_POLICIES[CLASSIFICATION.UNCLASSIFIED]).toBeDefined();
    expect(CLASSIFICATION_POLICIES[CLASSIFICATION.CUI]).toBeDefined();
    expect(CLASSIFICATION_POLICIES[CLASSIFICATION.CONFIDENTIAL]).toBeDefined();
    expect(CLASSIFICATION_POLICIES[CLASSIFICATION.SECRET]).toBeDefined();
    expect(CLASSIFICATION_POLICIES[CLASSIFICATION.TOP_SECRET]).toBeDefined();
    expect(CLASSIFICATION_POLICIES[CLASSIFICATION.TOP_SECRET_SCI]).toBeDefined();
  });

  it("UNCLASSIFIED allows content logging", () => {
    expect(CLASSIFICATION_POLICIES[CLASSIFICATION.UNCLASSIFIED].allowContentLogging).toBe(true);
  });

  it("SECRET and above disallow content logging", () => {
    expect(CLASSIFICATION_POLICIES[CLASSIFICATION.SECRET].allowContentLogging).toBe(false);
    expect(CLASSIFICATION_POLICIES[CLASSIFICATION.TOP_SECRET].allowContentLogging).toBe(false);
    expect(CLASSIFICATION_POLICIES[CLASSIFICATION.TOP_SECRET_SCI].allowContentLogging).toBe(false);
  });

  it("SECRET and above require human approval", () => {
    expect(CLASSIFICATION_POLICIES[CLASSIFICATION.SECRET].humanApprovalRequired).toBe(true);
    expect(CLASSIFICATION_POLICIES[CLASSIFICATION.TOP_SECRET].humanApprovalRequired).toBe(true);
    expect(CLASSIFICATION_POLICIES[CLASSIFICATION.TOP_SECRET_SCI].humanApprovalRequired).toBe(true);
  });

  it("higher classifications have shorter retention", () => {
    const unclass = CLASSIFICATION_POLICIES[CLASSIFICATION.UNCLASSIFIED].retentionDays;
    const secret = CLASSIFICATION_POLICIES[CLASSIFICATION.SECRET].retentionDays;
    const tsSci = CLASSIFICATION_POLICIES[CLASSIFICATION.TOP_SECRET_SCI].retentionDays;
    expect(unclass).toBeGreaterThan(secret);
    expect(secret).toBeGreaterThan(tsSci);
  });
});

// ─── 4. KEY_CODEBOOK verticals ──────────────────────────────────────────────────

describe("codebook — KEY_CODEBOOK_CORE", () => {
  it("contains core keys", () => {
    expect(KEY_CODEBOOK_CORE["deal_id"]).toBe(0x01);
    expect(KEY_CODEBOOK_CORE["lane"]).toBe(0x02);
    expect(KEY_CODEBOOK_CORE["rate_per_mile"]).toBe(0x05);
    expect(KEY_CODEBOOK_CORE["classification"]).toBe(0x1C);
  });

  it("has no duplicate code values", () => {
    const values = Object.values(KEY_CODEBOOK_CORE);
    expect(new Set(values).size).toBe(values.length);
  });
});

describe("codebook — KEY_CODEBOOK_GOV", () => {
  it("contains government-specific keys", () => {
    expect(KEY_CODEBOOK_GOV["contract_number"]).toBe(0x20);
    expect(KEY_CODEBOOK_GOV["cage_code"]).toBe(0x24);
    expect(KEY_CODEBOOK_GOV["naics_code"]).toBe(0x2C);
  });

  it("has no duplicate code values", () => {
    const values = Object.values(KEY_CODEBOOK_GOV);
    expect(new Set(values).size).toBe(values.length);
  });

  it("all codes are in the 0x20-0x3F range", () => {
    for (const v of Object.values(KEY_CODEBOOK_GOV)) {
      expect(v).toBeGreaterThanOrEqual(0x20);
      expect(v).toBeLessThanOrEqual(0x3F);
    }
  });
});

describe("codebook — KEY_CODEBOOK_INSURANCE", () => {
  it("contains insurance-specific keys", () => {
    expect(KEY_CODEBOOK_INSURANCE["policy_number"]).toBe(0x40);
    expect(KEY_CODEBOOK_INSURANCE["premium"]).toBe(0x42);
    expect(KEY_CODEBOOK_INSURANCE["risk_score"]).toBe(0x48);
  });

  it("has no duplicate code values", () => {
    const values = Object.values(KEY_CODEBOOK_INSURANCE);
    expect(new Set(values).size).toBe(values.length);
  });

  it("all codes are in the 0x40-0x4F range", () => {
    for (const v of Object.values(KEY_CODEBOOK_INSURANCE)) {
      expect(v).toBeGreaterThanOrEqual(0x40);
      expect(v).toBeLessThanOrEqual(0x4F);
    }
  });
});

describe("codebook — KEY_CODEBOOK_CONSTRUCTION", () => {
  it("contains construction-specific keys", () => {
    expect(KEY_CODEBOOK_CONSTRUCTION["project_id"]).toBe(0x50);
    expect(KEY_CODEBOOK_CONSTRUCTION["bid_amount"]).toBe(0x51);
    expect(KEY_CODEBOOK_CONSTRUCTION["permit_number"]).toBe(0x59);
  });

  it("has no duplicate code values", () => {
    const values = Object.values(KEY_CODEBOOK_CONSTRUCTION);
    expect(new Set(values).size).toBe(values.length);
  });

  it("all codes are in the 0x50-0x5F range", () => {
    for (const v of Object.values(KEY_CODEBOOK_CONSTRUCTION)) {
      expect(v).toBeGreaterThanOrEqual(0x50);
      expect(v).toBeLessThanOrEqual(0x5F);
    }
  });
});

// ─── 5. No cross-vertical code collisions ────────────────────────────────────

describe("codebook — no cross-vertical code collisions", () => {
  it("no code collisions between CORE, GOV, INSURANCE, CONSTRUCTION", () => {
    const allCodes = [
      ...Object.values(KEY_CODEBOOK_CORE),
      ...Object.values(KEY_CODEBOOK_GOV),
      ...Object.values(KEY_CODEBOOK_INSURANCE),
      ...Object.values(KEY_CODEBOOK_CONSTRUCTION),
    ];
    expect(new Set(allCodes).size).toBe(allCodes.length);
  });
});

// ─── 6. buildKeyCodebook ────────────────────────────────────────────────────────

describe("codebook — buildKeyCodebook", () => {
  it("freight returns only CORE keys", () => {
    const codebook = buildKeyCodebook("freight");
    expect(codebook).toEqual(KEY_CODEBOOK_CORE);
  });

  it("government returns CORE + GOV keys", () => {
    const codebook = buildKeyCodebook("government");
    expect(codebook["deal_id"]).toBe(0x01); // from CORE
    expect(codebook["contract_number"]).toBe(0x20); // from GOV
    expect(codebook["policy_number"]).toBeUndefined(); // not from INSURANCE
  });

  it("insurance returns CORE + INSURANCE keys", () => {
    const codebook = buildKeyCodebook("insurance");
    expect(codebook["deal_id"]).toBe(0x01);
    expect(codebook["policy_number"]).toBe(0x40);
    expect(codebook["contract_number"]).toBeUndefined();
  });

  it("construction returns CORE + CONSTRUCTION keys", () => {
    const codebook = buildKeyCodebook("construction");
    expect(codebook["deal_id"]).toBe(0x01);
    expect(codebook["project_id"]).toBe(0x50);
    expect(codebook["contract_number"]).toBeUndefined();
  });

  it("all returns CORE + GOV + INSURANCE + CONSTRUCTION", () => {
    const codebook = buildKeyCodebook("all");
    expect(codebook["deal_id"]).toBe(0x01);
    expect(codebook["contract_number"]).toBe(0x20);
    expect(codebook["policy_number"]).toBe(0x40);
    expect(codebook["project_id"]).toBe(0x50);
  });

  it("default (no arg) returns freight/CORE", () => {
    const codebook = buildKeyCodebook();
    expect(codebook).toEqual(KEY_CODEBOOK_CORE);
  });
});

// ─── 7. buildReverseKeyCodebook ─────────────────────────────────────────────────

describe("codebook — buildReverseKeyCodebook", () => {
  it("reverse maps every code back to its key name for freight", () => {
    const reverse = buildReverseKeyCodebook("freight");
    for (const [name, code] of Object.entries(KEY_CODEBOOK_CORE)) {
      expect(reverse[code]).toBe(name);
    }
  });

  it("reverse maps government keys", () => {
    const reverse = buildReverseKeyCodebook("government");
    expect(reverse[0x20]).toBe("contract_number");
    expect(reverse[0x01]).toBe("deal_id");
  });

  it("default export KEY_CODEBOOK equals freight", () => {
    expect(KEY_CODEBOOK).toEqual(buildKeyCodebook("freight"));
  });

  it("default export REVERSE_KEY equals freight reverse", () => {
    expect(REVERSE_KEY).toEqual(buildReverseKeyCodebook("freight"));
  });
});

// ─── 8. VALUE_CODEBOOK ──────────────────────────────────────────────────────────

describe("codebook — VALUE_CODEBOOK", () => {
  it("contains freight values", () => {
    expect(VALUE_CODEBOOK["NET-30"]).toBe(0x05);
    expect(VALUE_CODEBOOK["dry_van"]).toBe(0x09);
    expect(VALUE_CODEBOOK["reefer"]).toBe(0x0B);
  });

  it("contains government contract types", () => {
    expect(VALUE_CODEBOOK["FFP"]).toBe(0x10);
    expect(VALUE_CODEBOOK["IDIQ"]).toBe(0x14);
    expect(VALUE_CODEBOOK["T&M"]).toBe(0x16);
  });

  it("contains dissemination controls", () => {
    expect(VALUE_CODEBOOK["NOFORN"]).toBe(0x30);
    expect(VALUE_CODEBOOK["FVEY"]).toBe(0x32);
  });

  it("contains insurance values", () => {
    expect(VALUE_CODEBOOK["cargo"]).toBe(0x41);
    expect(VALUE_CODEBOOK["umbrella"]).toBe(0x44);
  });

  it("has no duplicate code values", () => {
    const values = Object.values(VALUE_CODEBOOK);
    expect(new Set(values).size).toBe(values.length);
  });

  it("REVERSE_VAL maps every code back", () => {
    for (const [name, code] of Object.entries(VALUE_CODEBOOK)) {
      expect(REVERSE_VAL[code]).toBe(name);
    }
  });
});

// ─── 9. ID_PREFIX ───────────────────────────────────────────────────────────────

describe("codebook — ID_PREFIX", () => {
  it("contains all expected prefixes", () => {
    expect(ID_PREFIX["req"]).toBe(0x01);
    expect(ID_PREFIX["resp"]).toBe(0x02);
    expect(ID_PREFIX["deal"]).toBe(0x03);
    expect(ID_PREFIX["fb"]).toBe(0x04);
    expect(ID_PREFIX["evt"]).toBe(0x05);
    expect(ID_PREFIX["sol"]).toBe(0x06);
    expect(ID_PREFIX["mod"]).toBe(0x07);
    expect(ID_PREFIX["awd"]).toBe(0x08);
  });

  it("has no duplicate values", () => {
    const values = Object.values(ID_PREFIX);
    expect(new Set(values).size).toBe(values.length);
  });

  it("REVERSE_PREFIX maps every code back", () => {
    for (const [name, code] of Object.entries(ID_PREFIX)) {
      expect(REVERSE_PREFIX[code]).toBe(name);
    }
  });
});

// ─── 10. VERSION ────────────────────────────────────────────────────────────────

describe("codebook — VERSION", () => {
  it("defines expected version bytes", () => {
    expect(VERSION.B).toBe(0x02);
    expect(VERSION.B3).toBe(0x03);
    expect(VERSION.BQE).toBe(0x08);
    expect(VERSION.BC).toBe(0x0A);
    expect(VERSION.N).toBe(0x0E);
    expect(VERSION.NQ).toBe(0x0F);
    expect(VERSION.S).toBe(0x10);
  });

  it("has no duplicate version bytes", () => {
    const values = Object.values(VERSION);
    expect(new Set(values).size).toBe(values.length);
  });
});

// ─── 11. concatBufs ────────────────────────────────────────────────────────────

describe("codebook — concatBufs", () => {
  it("concatenates multiple Uint8Arrays", () => {
    const a = new Uint8Array([1, 2, 3]);
    const b = new Uint8Array([4, 5]);
    const c = new Uint8Array([6]);
    const result = concatBufs([a, b, c]);
    expect(result).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6]));
  });

  it("returns empty Uint8Array for empty input", () => {
    const result = concatBufs([]);
    expect(result).toEqual(new Uint8Array([]));
    expect(result.length).toBe(0);
  });

  it("handles single chunk", () => {
    const a = new Uint8Array([10, 20, 30]);
    const result = concatBufs([a]);
    expect(result).toEqual(new Uint8Array([10, 20, 30]));
  });

  it("handles chunks with zero-length arrays", () => {
    const a = new Uint8Array([1]);
    const b = new Uint8Array([]);
    const c = new Uint8Array([2]);
    const result = concatBufs([a, b, c]);
    expect(result).toEqual(new Uint8Array([1, 2]));
  });
});

// ─── 12. hexToBytes ────────────────────────────────────────────────────────────

describe("codebook — hexToBytes", () => {
  it("converts valid hex to bytes", () => {
    const result = hexToBytes("deadbeef");
    expect(result).toEqual(new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
  });

  it("returns 32-byte zero array for empty string", () => {
    const result = hexToBytes("");
    expect(result.length).toBe(32);
    expect(result.every(b => b === 0)).toBe(true);
  });

  it("returns 32-byte zero array for odd-length hex", () => {
    const result = hexToBytes("abc");
    expect(result.length).toBe(32);
  });

  it("handles uppercase hex", () => {
    const result = hexToBytes("ABCD");
    expect(result).toEqual(new Uint8Array([0xAB, 0xCD]));
  });

  it("converts 64-char hex (SHA-256) to 32 bytes", () => {
    const hex = "ab".repeat(32);
    const result = hexToBytes(hex);
    expect(result.length).toBe(32);
    expect(result.every(b => b === 0xab)).toBe(true);
  });
});

// ─── 13. applySubstitution ─────────────────────────────────────────────────────

describe("codebook — applySubstitution", () => {
  it("substitutes bytes at specified positions", () => {
    const buf = new Uint8Array([0, 1, 2, 3, 4]);
    const table = new Uint8Array(256);
    // Build simple substitution: each byte maps to byte + 10
    for (let i = 0; i < 256; i++) table[i] = (i + 10) & 0xFF;
    applySubstitution(buf, table, [1, 3]);
    expect(buf[0]).toBe(0); // untouched
    expect(buf[1]).toBe(11); // 1 -> 11
    expect(buf[2]).toBe(2); // untouched
    expect(buf[3]).toBe(13); // 3 -> 13
    expect(buf[4]).toBe(4); // untouched
  });

  it("ignores positions beyond buffer length", () => {
    const buf = new Uint8Array([0, 1, 2]);
    const table = new Uint8Array(256);
    for (let i = 0; i < 256; i++) table[i] = (i + 1) & 0xFF;
    applySubstitution(buf, table, [0, 5, 100]);
    expect(buf[0]).toBe(1); // 0 -> 1
    expect(buf[1]).toBe(1); // untouched
    expect(buf[2]).toBe(2); // untouched
  });

  it("handles empty position array (no-op)", () => {
    const buf = new Uint8Array([10, 20, 30]);
    const table = new Uint8Array(256);
    applySubstitution(buf, table, []);
    expect(buf).toEqual(new Uint8Array([10, 20, 30]));
  });
});

// ─── 14. generateSubstitutionTable ──────────────────────────────────────────────

describe("codebook — generateSubstitutionTable", () => {
  it("produces encrypt and decrypt tables of length 256", async () => {
    const secret = new Uint8Array([1, 2, 3, 4, 5]);
    const { encrypt, decrypt } = await generateSubstitutionTable(secret);
    expect(encrypt.length).toBe(256);
    expect(decrypt.length).toBe(256);
  });

  it("encrypt table is a permutation of 0-255", async () => {
    const secret = new Uint8Array([42, 99, 7]);
    const { encrypt } = await generateSubstitutionTable(secret);
    const sorted = Array.from(encrypt).sort((a, b) => a - b);
    for (let i = 0; i < 256; i++) {
      expect(sorted[i]).toBe(i);
    }
  });

  it("decrypt inverts encrypt for every byte", async () => {
    const secret = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const { encrypt, decrypt } = await generateSubstitutionTable(secret);
    for (let i = 0; i < 256; i++) {
      expect(decrypt[encrypt[i]]).toBe(i);
    }
  });

  it("same secret produces same tables (deterministic)", async () => {
    const secret = new Uint8Array([10, 20, 30]);
    const t1 = await generateSubstitutionTable(secret);
    const t2 = await generateSubstitutionTable(secret);
    expect(Array.from(t1.encrypt)).toEqual(Array.from(t2.encrypt));
    expect(Array.from(t1.decrypt)).toEqual(Array.from(t2.decrypt));
  });

  it("different secrets produce different tables", async () => {
    const s1 = new Uint8Array([1, 2, 3]);
    const s2 = new Uint8Array([4, 5, 6]);
    const t1 = await generateSubstitutionTable(s1);
    const t2 = await generateSubstitutionTable(s2);
    // Extremely unlikely to be identical
    expect(Array.from(t1.encrypt)).not.toEqual(Array.from(t2.encrypt));
  });

  it("round-trips through applySubstitution", async () => {
    const secret = new Uint8Array([77, 88, 99]);
    const { encrypt, decrypt } = await generateSubstitutionTable(secret);
    const original = new Uint8Array([0x01, 0x05, 0x10, 0x20, 0xFF]);
    const buf = new Uint8Array(original);
    const positions = [0, 1, 2, 3, 4];
    applySubstitution(buf, encrypt, positions);
    applySubstitution(buf, decrypt, positions);
    expect(buf).toEqual(original);
  });
});
