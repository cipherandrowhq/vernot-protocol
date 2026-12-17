// SPDX-License-Identifier: Apache-2.0
/**
 * A footer for an email or a PDF that carries a receipt link: a small table (inline styles only, so Gmail and
 * Outlook show it as written), the same words as plain text, and a QR code SVG of the link for print and PDFs.
 * Email clients drop inline SVG, so the HTML holds no image: put the SVG in a PDF or attach it.
 */
import { parseLinkFragment, cleanName } from "./link";
import { qrSvg } from "./qr";

export interface ReceiptLinkFooter { html: string; text: string; qrSvg: string }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

/** Footer for a receipt link. `sender` is shown as given (one line, at most 100 characters). */
export function receiptLinkFooter(url: string, o: { sender?: string } = {}): ReceiptLinkFooter {
  let u: URL;
  try { u = new URL(url); } catch { throw new TypeError("receipt link footer: not a URL"); }
  if (u.protocol !== "https:" || !parseLinkFragment(u.hash)) throw new TypeError("receipt link footer: not a receipt link");
  const href = u.href;
  const sender = o.sender ? cleanName(o.sender) : "";
  const who = sender || "the sender";
  const lead = sender ? `${sender} shared a signed record with you.` : "A signed record came with this message.";
  const text = `${lead}\nCheck this record and let ${who} know you got it: ${href}\nFree, no account needed.\n`;
  const html =
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin:16px 0;">` +
    `<tr><td style="border:1px solid #d6dae0;background:#f7f8fa;padding:12px 16px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:20px;color:#1f2933;">` +
    `${esc(lead)}<br>` +
    `<a href="${esc(href)}" style="color:#1d4ed8;text-decoration:underline;">Check this record</a> and let ${esc(who)} know you got it. ` +
    `<span style="color:#5b6470;">Free, no account needed.</span>` +
    `</td></tr></table>`;
  return { html, text, qrSvg: qrSvg(href, { label: "QR code: open this record on vernot.dev", size: 160 }) };
}
