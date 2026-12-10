// Vernot-Receipt header (spec 10.4.2): format, strict parse, and the gateway sending it.
import { describe, expect, it } from "vitest";
import { formatReceiptHeader, parseReceiptHeader, type ReceiptPointer } from "../receipts/receiptHeader";

const A = "a".repeat(64), B = "b".repeat(64), L = "0123456789abcdef".repeat(4);

describe("Vernot-Receipt header", () => {
  it("round-trips one and several pointers, with blind", () => {
    const ps: ReceiptPointer[] = [{ message_sha256: A, log_id: L, log_index: 0 }, { message_sha256: B, log_id: L, log_index: 11023, blind: true }];
    const v = formatReceiptHeader(ps);
    expect(v).toBe(`"${A}";log="${L}";index=0, "${B}";log="${L}";index=11023;blind`);
    expect(parseReceiptHeader(v)).toEqual(ps);
    expect(parseReceiptHeader(formatReceiptHeader([ps[0]]))).toEqual([ps[0]]);
  });

  it("accepts RFC 9651 spacing, joined header lines, unknown params and ?1 / ?0", () => {
    expect(parseReceiptHeader(`  "${A}";log="${L}";index=5;x=tok;blind=?1 ,\t"${B}"; log="${L}";index=6;blind=?0  `)).toEqual([
      { message_sha256: A, log_id: L, log_index: 5, blind: true },
      { message_sha256: B, log_id: L, log_index: 6 },
    ]);
  });

  it("refuses malformed values", () => {
    const bad = [
      "", " ", `"${A}"`, `"${A}";log="${L}"`, `"${A}";index=1`, `${A};log="${L}";index=1`,
      `"${A.toUpperCase()}";log="${L}";index=1`, `"${A}";log="${L}";index=-1`, `"${A}";log="${L}";index=1.5`,
      `"${A}";log="${L}";index="1"`, `"${A}";log="${L}";index=1;blind=1`, `"${A}";log="${L}";index=1,`,
      `"${A}";log="${L}";index=1 "${B}"`, `("${A}");log="${L}";index=1`, `"${A}";log="${L}";index=1234567890123456`,
      `"${A}`, `"${A}";LOG="${L}";index=1`,
    ];
    for (const v of bad) expect(() => parseReceiptHeader(v), v).toThrow(/receipt_header/);
  });

  it("caps items and length on both sides", () => {
    const p = { message_sha256: A, log_id: L, log_index: 1 };
    expect(() => formatReceiptHeader([])).toThrow();
    expect(() => formatReceiptHeader(Array(17).fill(p))).toThrow();
    const sixteen = formatReceiptHeader(Array(16).fill(p));
    expect(parseReceiptHeader(sixteen)).toHaveLength(16);
    expect(() => parseReceiptHeader(`${sixteen}, ${formatReceiptHeader([p])}`)).toThrow(/receipt_header/);
    expect(() => formatReceiptHeader([{ ...p, log_id: "zz" }])).toThrow();
  });
});
