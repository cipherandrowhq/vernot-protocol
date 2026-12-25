/**
 * The pages of a proof package that people read: COVER.html, cover.pdf, index.csv, README.txt and one
 * readable text file per message. They are a pure function of the checked contents, so a verifier
 * rebuilds them and refuses a package whose pages say something else. Any change to the output here
 * needs a new COVER_VERSION.
 */
import type { PackFile } from "./manifest";
import { pdfCanShow, renderTextPdf, type PdfLine } from "./pdfText";

export const COVER_VERSION = 1;

export interface CoverAbout {
  format: string; cover_version: number; title: string; note: string; prepared_by: string; generated_at: string;
  checker_url: string; receipt_links: Record<string, string>;
}
export interface CoverItem {
  name: string; logIndex: number; stampedAt: string; loggedBy: string; anchoredAt: string | null;
  signerKeyId: string; agentId: string | null; fingerprint: string;
  /** The signed message is in the package and matches. */
  hasMessage: boolean;
  /** What it says, when it can be read (an encrypted message cannot). */
  message: { id: string; type: string; timestamp: string; content: string; metadata: unknown } | null;
  files: Array<{ name: string; sha256: string; size: number; included: string | null }>;
  checksFailed: boolean;
  link: string | null;
}

/** Receipts shown in full on the cover; all of them are in index.csv. */
const COVER_ITEMS = 200;
const EXCERPT = 1_200;
const te = new TextEncoder();

/** Shows characters that could hide or reorder text as visible codes. */
export const plain = (s: string) => s.replace(/\r\n?/g, "\n")
  .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060\u2066-\u2069\ufeff]/g, (c) => (c === "\t" ? "    " : `[U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}]`));
const line = (s: string) => plain(s).replace(/\n/g, " ");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const when = (iso: string) => {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "unknown time";
  const s = new Date(t).toISOString();
  const M = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${Number(s.slice(8, 10))} ${M[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}, ${s.slice(11, 19)} UTC`;
};
const size = (n: number) => (n < 1024 ? `${n} bytes` : n < 1_048_576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1_048_576).toFixed(1)} MB`);
const cut = (s: string) => { const a = [...s]; return a.length > EXCERPT ? { t: a.slice(0, EXCERPT).join(""), more: true } : { t: s, more: false }; };
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const isRecord = (i: CoverItem) => i.files.length > 0;

const WHAT = "This package holds tamper-evident records. Each receipt was issued when a signed message was stamped, and shows three things: which key signed the message, that this exact message existed by the time given, and that it has not changed since. Change one character of a message and its check fails.";
const WITHHELD = "Where a message is not included, the receipt still shows that a message with that fingerprint was signed and stamped. It does not show what the message said.";
const LIMITS = [
  "that what a message says is true",
  "that these are all the messages there were",
  "which person was behind a key: that needs evidence from outside this package",
  "that a court, regulator or arbitrator will accept it; ask a lawyer",
];
const VERIFY = "npx --package=@vernotprotocol/sdk vernot verify-pack <this folder or zip>";
const READ_SOURCE = "Do not rely on this page by itself. The check below rebuilds it from the receipts and reports any difference.";

function facts(i: CoverItem): Array<[string, string, boolean?]> {
  const f: Array<[string, string, boolean?]> = [["Stamped", when(i.stampedAt)], ["In the log by", when(i.loggedBy)]];
  if (i.anchoredAt) f.push(["Outside timestamp", `${when(i.anchoredAt)}, from independent timestamp services`]);
  if (i.agentId) f.push(["Registered agent", line(i.agentId)]);
  f.push(["Signing key", i.signerKeyId, true], ["Fingerprint", i.fingerprint, true]);
  return f;
}
const missing = (i: CoverItem) => (i.hasMessage
  ? "The signed message is included and matches, but it is encrypted, so its text cannot be shown here."
  : "Message not included. Only its fingerprint is shown.");

function html(a: CoverAbout, items: CoverItem[]): string {
  const shown = items.slice(0, COVER_ITEMS), withMsg = items.filter((i) => i.hasMessage).length;
  const card = (i: CoverItem) => {
    const c = i.message && !isRecord(i) ? cut(plain(i.message.content)) : null;
    return `<article>
<h3>Receipt ${esc(i.name)}</h3>
${i.message ? `<p class="k">${isRecord(i) ? "A signed list of files" : "What was signed"}</p>` : ""}${c ? `<blockquote>${esc(c.t)}${c.more ? "…" : ""}</blockquote>${c.more ? `<p class="s">Shortened. Full text: <a href="readable/${esc(i.name)}.txt">readable/${esc(i.name)}.txt</a></p>` : ""}` : i.message ? "" : `<p class="w">${esc(missing(i))}</p>`}
${i.files.length ? `<ul>${i.files.map((f) => `<li><strong>${esc(line(f.name))}</strong> (${size(f.size)})<br>${f.included ? `Included and matches: <a href="${esc(f.included)}">${esc(f.included)}</a>` : "Not included in this package"}<br><code>${esc(f.sha256)}</code></li>`).join("")}</ul>` : ""}
${i.checksFailed ? `<p class="w">The stamp recorded that one of its own checks on this message failed.</p>` : ""}
<dl>${facts(i).map(([k, v, m]) => `<dt>${k}</dt><dd>${m ? `<code>${esc(v)}</code>` : esc(v)}</dd>`).join("")}</dl>
${i.link ? `<p><a href="${esc(i.link)}" rel="noreferrer">Open this receipt in the online checker</a> <span class="s">(the link can expire)</span></p>` : ""}
</article>`;
  };
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(line(a.title))}</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#16181d;--mute:#5c6370;--line:#dfe2e8;--soft:#f5f6f8;--link:#0b57c2}
@media (prefers-color-scheme:dark){:root{--bg:#111317;--fg:#e9ebef;--mute:#a0a7b4;--line:#2c313a;--soft:#1a1d23;--link:#8ab8ff}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:46rem;margin:0 auto;padding:3rem 1.25rem 4rem}
h1{font-size:1.9rem;line-height:1.2;margin:0 0 .5rem;overflow-wrap:anywhere}h2{font-size:1.2rem;margin:2.5rem 0 .5rem}h3{font-size:1rem;margin:0 0 .75rem}
p{margin:.5rem 0}a{color:var(--link)}ul{padding-left:1.2rem}li{margin:.35rem 0}
code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.8rem;overflow-wrap:anywhere}
pre{background:var(--soft);border:1px solid var(--line);border-radius:8px;padding:.75rem 1rem;white-space:pre-wrap}
.s,.k,dt{color:var(--mute);font-size:.875rem}.k{margin:0}
.sum{display:flex;flex-wrap:wrap;gap:.25rem 2rem;border-block:1px solid var(--line);padding:.75rem 0;margin:1.25rem 0}
.own{background:var(--soft);border-radius:8px;padding:.75rem 1rem;white-space:pre-wrap;overflow-wrap:anywhere}
article{border:1px solid var(--line);border-radius:10px;padding:1.25rem;margin:1rem 0;break-inside:avoid}
blockquote{margin:.25rem 0 1rem;padding:.75rem 1rem;background:var(--soft);border-radius:8px;white-space:pre-wrap;overflow-wrap:anywhere}
.w{background:var(--soft);border-radius:8px;padding:.6rem 1rem}
dl code{font-size:.72rem}
dl{display:grid;grid-template-columns:9.5rem 1fr;gap:.3rem 1rem;margin:1rem 0 0}dd{margin:0;overflow-wrap:anywhere}
@media (max-width:34rem){dl{grid-template-columns:1fr;gap:0}dd{margin-bottom:.5rem}}
</style>
</head>
<body><main>
<h1>${esc(line(a.title))}</h1>
<p class="s">Proof package${a.prepared_by ? `, prepared by ${esc(line(a.prepared_by))}` : ""}, dated ${when(a.generated_at)}</p>
<div class="sum"><span><strong>${items.length}</strong> ${items.length === 1 ? "receipt" : "receipts"}</span><span><strong>${withMsg}</strong> with the signed message</span><span><strong>${items.length - withMsg}</strong> fingerprint only</span></div>
${a.note ? `<p class="k">Note from the sender</p><p class="own">${esc(plain(a.note))}</p>` : ""}
<p class="s">The title, names, date and note above were written by whoever made this package. They are not checked.</p>
<h2>What this shows</h2>
<p>${WHAT}</p>
${withMsg < items.length ? `<p>${WITHHELD}</p>` : ""}
<h2>What it does not show</h2>
<ul>${LIMITS.map((l) => `<li>${l}</li>`).join("")}</ul>
<h2>Check it yourself</h2>
<p>${READ_SOURCE}</p>
<p>Open <a href="${esc(a.checker_url)}" rel="noreferrer">${esc(a.checker_url)}</a> and drop the zip you were sent on the page, still zipped. It is checked in your browser and not uploaded.</p>
<p>Or, with Node.js installed, check it on your own computer without that page:</p>
<pre>${esc(VERIFY)}</pre>
<h2>Receipts</h2>
${items.length > shown.length ? `<p>The first ${shown.length} of ${items.length} are shown. All of them are in <a href="index.csv">index.csv</a>.</p>` : ""}
${shown.map(card).join("\n")}
</main></body>
</html>
`;
}

function pdf(a: CoverAbout, items: CoverItem[]): Uint8Array {
  const shown = items.slice(0, COVER_ITEMS), withMsg = items.filter((i) => i.hasMessage).length;
  const L: PdfLine[] = [
    { text: line(a.title), bold: true, size: 20 },
    { text: `Proof package${a.prepared_by ? `, prepared by ${line(a.prepared_by)}` : ""}, dated ${when(a.generated_at)}`, muted: true, gap: 4 },
    { text: `${plural(items.length, "receipt")}: ${withMsg} with the signed message, ${items.length - withMsg} fingerprint only`, gap: 6 },
  ];
  const h = (t: string) => L.push({ text: t, bold: true, size: 13, gap: 16 });
  if (a.note) L.push({ text: "Note from the sender", muted: true, size: 9, gap: 10 }, { text: plain(a.note), indent: 12, gap: 2 });
  L.push({ text: "The title, names, date and note above were written by whoever made this package. They are not checked.", muted: true, size: 9, gap: 6 });
  h("What this shows"); L.push({ text: WHAT, gap: 2 });
  if (withMsg < items.length) L.push({ text: WITHHELD, gap: 4 });
  h("What it does not show"); for (const l of LIMITS) L.push({ text: `- ${l}`, indent: 8, gap: 2 });
  h("Check it yourself");
  L.push({ text: READ_SOURCE, gap: 2 }, { text: `Open ${a.checker_url} and drop the zip you were sent on the page, still zipped. It is checked in your browser and not uploaded.`, gap: 4 },
    { text: "Or, with Node.js installed, check it on your own computer without that page:", gap: 4 }, { text: VERIFY, mono: true, size: 9, indent: 12, gap: 2 });
  h("Receipts");
  if (items.length > shown.length) L.push({ text: `The first ${shown.length} of ${items.length} are shown. All of them are in index.csv.`, gap: 2 });
  for (const i of shown) {
    L.push({ text: `Receipt ${i.name}`, bold: true, size: 11, gap: 14, rule: true });
    if (i.message && !isRecord(i)) {
      const c = cut(plain(i.message.content));
      L.push({ text: "What was signed", muted: true, size: 9, gap: 4 }, { text: c.t + (c.more ? "..." : ""), indent: 12, gap: 2 });
      if (c.more) L.push({ text: `Shortened. Full text: readable/${i.name}.txt`, muted: true, size: 9, gap: 2 });
      if (!pdfCanShow(c.t)) L.push({ text: "Some characters cannot be drawn in this PDF and appear as ?. COVER.html shows them.", muted: true, size: 9, gap: 2 });
    } else if (i.message) L.push({ text: "A signed list of files", muted: true, size: 9, gap: 4 });
    else L.push({ text: missing(i), gap: 4 });
    for (const f of i.files) {
      L.push({ text: `${line(f.name)} (${size(f.size)}): ${f.included ? `included and matches, ${f.included}` : "not included in this package"}`, indent: 12, gap: 3 }, { text: f.sha256, mono: true, size: 7.5, indent: 12 });
    }
    if (i.checksFailed) L.push({ text: "The stamp recorded that one of its own checks on this message failed.", gap: 4 });
    for (const [n, [k, v, mono]] of facts(i).entries()) L.push(mono ? { text: `${k}: ${v}`, mono: true, size: 7.5, gap: 2 } : { text: `${k}: ${v}`, size: 9, gap: n ? 1 : 6 });
    if (i.link) L.push({ text: `Online checker (the link can expire): ${i.link}`, size: 8, gap: 2 });
  }
  return renderTextPdf(line(a.title), L, "VERNOT");
}

/** One CSV cell; a leading formula character is defused for spreadsheets. */
const cell = (s: string) => { const t = /^[=+\-@\t]/.test(s) ? `'${s}` : s; return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
function csv(items: CoverItem[]): string {
  const rows = items.map((i) => [i.name, i.stampedAt, i.loggedBy, i.anchoredAt ?? "", i.signerKeyId, line(i.agentId ?? ""), i.fingerprint, i.hasMessage ? "yes" : "no",
    String(i.files.length), String(i.files.filter((f) => f.included).length)]);
  return [["receipt", "stamped_at", "in_log_by", "outside_timestamp", "signing_key", "registered_agent", "fingerprint_sha256", "message_included", "files_listed", "files_included"], ...rows]
    .map((r) => r.map(cell).join(",")).join("\n") + "\n";
}

const README = `PROOF PACKAGE

COVER.html and cover.pdf   Start here: what this shows and what it does not.
index.csv                  Every receipt in one table.
readable/                  The text of each message, for reading.
messages/                  The signed messages, byte for byte.
files/                     Files that a stamped record lists.
receipts/                  The receipts.
trust.json, anchors.json   The public keys and outside timestamps used to check them.
manifest.json              Every file here with its SHA-256.

To check it, open https://vernot.dev/verify and drop the zip on the page, still
zipped. Or, with Node.js installed:
  ${VERIFY}

For the strongest check, get the public keys yourself instead of using the copy
in this package. Save https://api.vernot.dev/api/vernot/trust-keys as my-trust.json
and add:  --trust my-trust.json
`;

function readable(i: CoverItem): string {
  const m = i.message!;
  return `Receipt:   ${i.name}\nStamped:   ${i.stampedAt}\nSigned by: ${i.signerKeyId}\nMessage:   ${line(m.id)}\nType:      ${line(m.type)}\nDated:     ${line(m.timestamp)} (by the signer)\n\n${plain(m.content)}\n${
    m.metadata && Object.keys(m.metadata).length ? `\nMetadata:\n${plain(JSON.stringify(m.metadata, null, 1))}\n` : ""}`;
}

export function renderPages(a: CoverAbout, items: CoverItem[]): PackFile[] {
  return [
    { name: "COVER.html", data: te.encode(html(a, items)) },
    { name: "cover.pdf", data: pdf(a, items) },
    { name: "README.txt", data: te.encode(README) },
    { name: "index.csv", data: te.encode(csv(items)) },
    ...items.filter((i) => i.message).map((i) => ({ name: `readable/${i.name}.txt`, data: te.encode(readable(i)) })),
  ];
}
