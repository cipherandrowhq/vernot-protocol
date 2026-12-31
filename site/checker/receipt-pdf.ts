// The PDF a shared receipt link gives, for both kinds of link, in the page's own words.
import { PdfSheet, type Tone } from "vernot/pack/pdfSheet";
import { pdfCanShow } from "vernot/pack/pdfText";

export interface ReceiptSheet {
  title: string; tone: Tone; head: string; sum: string;
  /** Label, value or values, and "mono" for hashes and keys. */
  facts: Array<[string, string | string[], string?]>; tech: Array<[string, string | string[], string?]>;
  /** How to find out who sent it, when the page can't say. */
  ask: string;
  /** The sender's own words: heading, then text. */
  note: [string, string] | null;
  explain: Array<[string, string]>; foot: string; link: string;
}

/** Null when it holds letters the PDF fonts can't draw. */
export function sheetPdf(sheet: ReceiptSheet): Uint8Array | null {
  // Narrow spaces are not in the PDF fonts and are no loss. Anything else the fonts lack means no PDF, so no name is
  // ever altered. So does a soft hyphen, which readers draw as a dash, and a value that breaks its own line.
  let ok = ![...sheet.facts, ...sheet.tech].some(([, v]) => [v].flat().some((x) => x.includes("\n")));
  const all = JSON.stringify(sheet, (_, v: unknown) => {
    if (typeof v !== "string") return v;
    const s = v.replace(/[\u2009\u202f]/g, " ");
    ok &&= !s.includes("\xad") && pdfCanShow(s.replace(/\u2122/g, ""));
    return s;
  });
  if (!ok) return null;
  const o = JSON.parse(all) as ReceiptSheet, lines = (v: string | string[]) => [v].flat().join("\n");
  const p = new PdfSheet(o.title, "vernot.dev/r");
  p.text(o.title, { size: 20, bold: true });
  p.verdict(o.tone, o.head, o.sum);
  p.gap(8);
  for (const [k, v] of o.facts) p.row(k, lines(v));
  if (o.ask) p.text(o.ask, { soft: true, gap: 6 });
  if (o.note) { p.text(o.note[0], { bold: true, gap: 12 }); p.text(o.note[1], { panel: true, gap: 4 }); }
  p.rule();
  for (const [k, v, mono] of o.tech) p.row(k, lines(v), { mono: mono === "mono" });
  p.rule();
  for (const [k, v] of o.explain) { p.together(44); p.text(k, { bold: true, gap: 8 }); p.text(v, { soft: true }); }
  p.rule();
  p.together(50);
  p.text(o.foot, { gap: 8 });
  p.text(o.link, { mono: true, size: 8, href: o.link });
  return p.bytes();
}
