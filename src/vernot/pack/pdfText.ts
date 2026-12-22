/**
 * Minimal text-only PDF writer (Helvetica, US Letter, wrapped lines, page numbers).
 * Workers have no PDF library and a summary needs no more than text.
 */

export interface PdfLine {
  text: string; bold?: boolean; size?: number; gap?: number;
  /** Courier, for hashes and commands. */
  mono?: boolean;
  /** Gray text, for labels and small print. */
  muted?: boolean;
  /** A hairline above the line. */
  rule?: boolean;
  /** Points of left indent. */
  indent?: number;
}

const W = 612, H = 792, MARGIN = 54, BODY = 10;

/** Keep to printable Latin-1 so the standard fonts can draw it; escape PDF string syntax. */
function pdfString(s: string): string {
  const clean = s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/[^\x20-\x7e\xa0-\xff]/g, "?");
  return clean.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/** Word wrap by character count; Helvetica averages about 0.5 em per character. */
function wrap(text: string, size: number, em = 0.5, indent = 0): string[] {
  const max = Math.floor((W - 2 * MARGIN - indent) / (size * em));
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(" ")) {
      let w = word;
      while (w.length > max) { if (line) { out.push(line); line = ""; } out.push(w.slice(0, max)); w = w.slice(max); }
      if (!line) line = w;
      else if (line.length + 1 + w.length <= max) line += " " + w;
      else { out.push(line); line = w; }
    }
    out.push(line);
  }
  return out;
}

/** True when every character of `s` can be drawn; the rest print as "?". */
export const pdfCanShow = (s: string): boolean => /^[\x20-\x7e\xa0-\xff\n‘’“”–—]*$/.test(s);

export function renderTextPdf(title: string, lines: PdfLine[], producer = "VERNOT Cloud"): Uint8Array {
  // Lay out pages: each is a list of [x, y, font, size, text].
  type Op = { x: number; y: number; font: string; size: number; text: string; muted: boolean; rule?: number };
  const pages: Op[][] = [[]];
  let y = H - MARGIN;
  for (const l of lines) {
    const size = l.size ?? BODY, lead = size * 1.35;
    y -= l.gap ?? 0;
    const indent = l.indent ?? 0;
    let rule = l.rule ? y : undefined;
    if (l.rule) y -= 6;
    for (const t of wrap(l.text, size, l.mono ? 0.6 : 0.5, indent)) {
      if (y - lead < MARGIN + 18) { pages.push([]); y = H - MARGIN; rule = undefined; }
      y -= lead;
      pages[pages.length - 1].push({ x: MARGIN + indent, y, font: l.mono ? "F3" : l.bold ? "F2" : "F1", size, text: t, muted: !!l.muted, rule });
      rule = undefined;
    }
  }

  const objs: string[] = [];
  const add = (body: string) => { objs.push(body); return objs.length; };
  const catalog = add(""), pagesId = add(""), font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const bold = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const mono = add("<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>");
  const info = add(`<< /Title (${pdfString(title)}) /Producer (${pdfString(producer)}) >>`);
  const kids: number[] = [];
  pages.forEach((ops, i) => {
    const stream = ops.map((o) => `${o.rule === undefined ? "" : `0.8 G 0.5 w ${MARGIN} ${o.rule.toFixed(2)} m ${W - MARGIN} ${o.rule.toFixed(2)} l S\n`}${o.muted ? "0.4 g " : "0 g "}BT /${o.font} ${o.size} Tf ${o.x} ${o.y.toFixed(2)} Td (${pdfString(o.text)}) Tj ET`)
      .concat(`0.4 g BT /F1 8 Tf ${MARGIN} ${MARGIN - 18} Td (${pdfString(`${title}  |  page ${i + 1} of ${pages.length}`)}) Tj ET`).join("\n");
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${font} 0 R /F2 ${bold} 0 R /F3 ${mono} 0 R >> >> /Contents ${content} 0 R >>`));
  });
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;

  // Every string is Latin-1, so one char is one byte and offsets are string lengths.
  let out = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets: number[] = [];
  objs.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, (ch) => ch.charCodeAt(0));
}
