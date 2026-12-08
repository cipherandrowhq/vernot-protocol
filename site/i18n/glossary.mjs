// Wording the translations must keep.
// KEEP: names and terms never translated; each one in an English post must appear in its translation.
export const KEEP = ["VERNOT", "Cipher & Row", "ML-DSA-44", "ML-DSA", "ML-KEM", "X-Wing", "MCP", "A2A", "x402", "NIST", "FIPS 204", "SHA-256"];

// The English rule is "tamper-evident", never "immutable" (a signature shows a change; it does not
// stop one). A translation may use its word for "immutable" no more often than the English post
// says "immutable" (some posts explain the difference).
export const IMMUTABLE = {
  en: /\bimmutab/gi,
  de: /unveränderli|unveraenderli/gi, fr: /immuable|inaltérable/gi, es: /inmutable|inalterable/gi, pt: /imutáve|inalteráve/gi,
  it: /immutabil|inalterabil/gi, nl: /onveranderlijk|onwijzigbaar/gi, sv: /oföränderlig|oändringsbar/gi, pl: /niezmienn/gi,
  cs: /neměnn/gi, ro: /imuabil|nemodificabil/gi, uk: /незмінн/gi, ru: /неизменя|неизменн/gi, tr: /değiştirilemez|değişmez/gi,
  ar: /غير قابل للتغيير|غير قابلة للتغيير|ثابت لا يتغير/g, he: /בלתי ניתן לשינוי|בלתי משתנה/g, hi: /अपरिवर्तनीय/g,
  id: /tidak dapat diubah|tak dapat diubah|tidak bisa diubah/gi, ms: /tidak boleh diubah|tidak dapat diubah/gi,
  vi: /bất biến|không thể thay đổi/gi, th: /เปลี่ยนแปลงไม่ได้|ไม่สามารถเปลี่ยนแปลง/g, ja: /改ざん不可能|変更不可能|不変/g,
  ko: /불변|변경 불가/g, "zh-Hans": /不可变|不可篡改|不可更改/g, "zh-Hant": /不可變|不可篡改|不可更改/g,
};
