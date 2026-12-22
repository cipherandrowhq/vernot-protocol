# SPDX-License-Identifier: Apache-2.0
"""The pages of a proof package that people read, byte for byte as the TypeScript builder writes them
(src/vernot/pack/proofCover.ts and pdfText.ts, COVER_VERSION 1), so `verify_proof_package` can rebuild
them and refuse a package whose pages say something else. Change both languages together, with a new
COVER_VERSION."""
from __future__ import annotations

import json
import math
import re
from datetime import datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Optional

from .jcs import es_number
from .receipts import _ms

COVER_VERSION = 1
_COVER_ITEMS = 200
_EXCERPT = 1_200
_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

_WHAT = "This package holds tamper-evident records. Each receipt was issued when a signed message was stamped, and shows three things: which key signed the message, that this exact message existed by the time given, and that it has not changed since. Change one character of a message and its check fails."
_WITHHELD = "Where a message is not included, the receipt still shows that a message with that fingerprint was signed and stamped. It does not show what the message said."
_LIMITS = [
    "that what a message says is true",
    "that these are all the messages there were",
    "which person was behind a key: that needs evidence from outside this package",
    "that a court, regulator or arbitrator will accept it; ask a lawyer",
]
_VERIFY = "npx --package=@vernotprotocol/sdk vernot verify-pack <this folder or zip>"
_READ_SOURCE = "Do not rely on this page by itself. The check below rebuilds it from the receipts and reports any difference."
_STYLE = """\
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
"""
_README = f"""\
PROOF PACKAGE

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
  {_VERIFY}

For the strongest check, get the public keys yourself instead of using the copy
in this package. Save https://api.vernot.dev/api/vernot/trust-keys as my-trust.json
and add:  --trust my-trust.json
"""

# ─── text, as JavaScript would write it ─────────────────────────────────────

_HIDDEN = re.compile("[\x00-\x09\x0b-\x1f\x7f-\x9f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060\u2066-\u2069\ufeff]")


def utf8(s: str) -> bytes:
    """UTF-8 as TextEncoder writes it: an unpaired surrogate becomes U+FFFD."""
    return re.sub("[\ud800-\udfff]", "\ufffd", s).encode("utf-8")


def _plain(s: str) -> str:
    """Shows characters that could hide or reorder text as visible codes."""
    return _HIDDEN.sub(lambda m: "    " if m[0] == "\t" else f"[U+{ord(m[0]):04X}]", re.sub(r"\r\n?", "\n", s))


def _line(s: str) -> str:
    return _plain(s).replace("\n", " ")


def _esc(s: str) -> str:
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;").replace("'", "&#39;")


def _fixed(x: float, places: int) -> str:
    """Number.prototype.toFixed: exact value, ties away from zero."""
    return str(Decimal(x).quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP))


def _when(iso: str) -> str:
    t = _ms(iso)
    if not math.isfinite(t):
        return "unknown time"
    d = datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(milliseconds=int(t))
    return f"{d.day} {_MONTHS[d.month - 1]} {d.year:04d}, {d:%H:%M:%S} UTC"


def _size(n: int) -> str:
    return f"{n} bytes" if n < 1024 else f"{_fixed(n / 1024, 1)} KB" if n < 1_048_576 else f"{_fixed(n / 1_048_576, 1)} MB"


def _cut(s: str) -> tuple[str, bool]:
    return (s[:_EXCERPT], True) if len(s) > _EXCERPT else (s, False)


def _plural(n: int, w: str) -> str:
    return f"{n} {w}{'' if n == 1 else 's'}"


_ARRAY_INDEX = re.compile(r"(?:0|[1-9][0-9]{0,9})\Z")


def _js_json(v: Any, pad: str = "") -> str:
    """JSON.stringify(v, null, 1): whole-number keys first and in order, as JavaScript objects keep them."""
    if v is None or isinstance(v, bool):
        return json.dumps(v)
    if isinstance(v, (int, float)):
        return es_number(float(v))
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    inner = pad + " "
    if isinstance(v, (list, tuple)):
        return "[\n" + ",\n".join(inner + _js_json(x, inner) for x in v) + f"\n{pad}]" if v else "[]"
    if not v:
        return "{}"
    idx = sorted((k for k in v if _ARRAY_INDEX.match(k) and int(k) < 2**32 - 1), key=int)
    first = set(idx)
    keys = [*idx, *(k for k in v if k not in first)]
    return "{\n" + ",\n".join(f"{inner}{json.dumps(k, ensure_ascii=False)}: {_js_json(v[k], inner)}" for k in keys) + f"\n{pad}}}"


# ─── a text-only PDF ────────────────────────────────────────────────────────

_W, _H, _MARGIN = 612, 792, 54


def _units(s: str) -> str:
    """One character per UTF-16 unit, which is what the TypeScript writer counts and wraps by."""
    if all(ord(c) < 0x10000 for c in s):
        return s
    return "".join(c if ord(c) < 0x10000 else chr(0xD800 + ((ord(c) - 0x10000) >> 10)) + chr(0xDC00 + ((ord(c) - 0x10000) & 0x3FF)) for c in s)


def _pdf_string(s: str) -> str:
    s = re.sub("[‘’]", "'", _units(s))
    s = re.sub("[“”]", '"', s)
    s = re.sub("[–—]", "-", s)
    s = re.sub("[^\x20-\x7e\xa0-\xff]", "?", s)
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def _pdf_can_show(s: str) -> bool:
    return re.fullmatch("[\x20-\x7e\xa0-\xff\n‘’“”–—]*", s) is not None


def _wrap(text: str, size: float, em: float, indent: float) -> list[str]:
    width = math.floor((_W - 2 * _MARGIN - indent) / (size * em))
    out: list[str] = []
    for para in _units(text).split("\n"):
        line = ""
        for w in para.split(" "):
            while len(w) > width:
                if line:
                    out.append(line)
                    line = ""
                out.append(w[:width])
                w = w[width:]
            if not line:
                line = w
            elif len(line) + 1 + len(w) <= width:
                line += " " + w
            else:
                out.append(line)
                line = w
        out.append(line)
    return out


def _render_pdf(title: str, lines: list[dict[str, Any]], producer: str) -> bytes:
    pages: list[list[str]] = [[]]
    y: float = _H - _MARGIN
    for ln in lines:
        size = ln.get("size", 10)
        lead = size * 1.35
        y -= ln.get("gap", 0)
        indent = ln.get("indent", 0)
        rule: Optional[float] = y if ln.get("rule") else None
        if rule is not None:
            y -= 6
        font = "F3" if ln.get("mono") else "F2" if ln.get("bold") else "F1"
        for t in _wrap(ln["text"], size, 0.6 if ln.get("mono") else 0.5, indent):
            if y - lead < _MARGIN + 18:
                pages.append([])
                y, rule = _H - _MARGIN, None
            y -= lead
            r = "" if rule is None else f"0.8 G 0.5 w {_MARGIN} {_fixed(rule, 2)} m {_W - _MARGIN} {_fixed(rule, 2)} l S\n"
            pages[-1].append(f"{r}{'0.4 g ' if ln.get('muted') else '0 g '}BT /{font} {es_number(size)} Tf {es_number(_MARGIN + indent)} {_fixed(y, 2)} Td ({_pdf_string(t)}) Tj ET")
            rule = None

    objs = ["", "", *(f"<< /Type /Font /Subtype /Type1 /BaseFont /{f} /Encoding /WinAnsiEncoding >>" for f in ("Helvetica", "Helvetica-Bold", "Courier")),
            f"<< /Title ({_pdf_string(title)}) /Producer ({_pdf_string(producer)}) >>"]
    kids = []
    for i, ops in enumerate(pages):
        stream = "\n".join([*ops, f"0.4 g BT /F1 8 Tf {_MARGIN} {_MARGIN - 18} Td ({_pdf_string(f'{title}  |  page {i + 1} of {len(pages)}')}) Tj ET"])
        objs.append(f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream")
        content = len(objs)
        objs.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {_W} {_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents {content} 0 R >>")
        kids.append(len(objs))
    objs[0] = "<< /Type /Catalog /Pages 2 0 R >>"
    objs[1] = f"<< /Type /Pages /Kids [{' '.join(f'{k} 0 R' for k in kids)}] /Count {len(kids)} >>"
    parts = ["%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"]
    pos, offsets = len(parts[0]), []
    for i, body in enumerate(objs):
        offsets.append(pos)
        parts.append(f"{i + 1} 0 obj\n{body}\nendobj\n")
        pos += len(parts[-1])
    parts.append(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n{''.join(f'{o:010d} 00000 n ' + chr(10) for o in offsets)}")
    parts.append(f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n{pos}\n%%EOF\n")
    return "".join(parts).encode("latin-1")


# ─── the pages ──────────────────────────────────────────────────────────────
# An item is a dict: name, stamped_at, logged_by, anchored_at, signer_key_id, agent_id, fingerprint, has_message,
# message ({id, type, timestamp, content, metadata} or None), files ([{name, sha256, size, included}]), checks_failed, link.


def _facts(i: dict[str, Any]) -> list[tuple[str, str, bool]]:
    f = [("Stamped", _when(i["stamped_at"]), False), ("In the log by", _when(i["logged_by"]), False)]
    if i["anchored_at"]:
        f.append(("Outside timestamp", f"{_when(i['anchored_at'])}, from independent timestamp services", False))
    if i["agent_id"]:
        f.append(("Registered agent", _line(i["agent_id"]), False))
    return [*f, ("Signing key", i["signer_key_id"], True), ("Fingerprint", i["fingerprint"], True)]


def _missing(i: dict[str, Any]) -> str:
    return ("The signed message is included and matches, but it is encrypted, so its text cannot be shown here."
            if i["has_message"] else "Message not included. Only its fingerprint is shown.")


def _card(i: dict[str, Any]) -> str:
    name, msg, files = _esc(i["name"]), i["message"], i["files"]
    if msg and not files:
        text, more = _cut(_plain(msg["content"]))
        body = f"<blockquote>{_esc(text)}{'…' if more else ''}</blockquote>"
        if more:
            body += f'<p class="s">Shortened. Full text: <a href="readable/{name}.txt">readable/{name}.txt</a></p>'
    else:
        body = "" if msg else f'<p class="w">{_esc(_missing(i))}</p>'
    label = f'<p class="k">{"A signed list of files" if files else "What was signed"}</p>' if msg else ""

    def file(f: dict[str, Any]) -> str:
        inc = f'Included and matches: <a href="{_esc(f["included"])}">{_esc(f["included"])}</a>' if f["included"] else "Not included in this package"
        return f'<li><strong>{_esc(_line(f["name"]))}</strong> ({_size(f["size"])})<br>{inc}<br><code>{_esc(f["sha256"])}</code></li>'

    dl = "".join(f"<dt>{k}</dt><dd>{f'<code>{_esc(v)}</code>' if mono else _esc(v)}</dd>" for k, v, mono in _facts(i))
    return "\n".join([
        "<article>", f"<h3>Receipt {name}</h3>", label + body,
        f"<ul>{''.join(map(file, files))}</ul>" if files else "",
        '<p class="w">The stamp recorded that one of its own checks on this message failed.</p>' if i["checks_failed"] else "",
        f"<dl>{dl}</dl>",
        f'<p><a href="{_esc(i["link"])}" rel="noreferrer">Open this receipt in the online checker</a> <span class="s">(the link can expire)</span></p>' if i["link"] else "",
        "</article>"])


def _html(a: dict[str, Any], items: list[dict[str, Any]]) -> str:
    shown, n = items[:_COVER_ITEMS], len(items)
    with_msg = sum(1 for i in items if i["has_message"])
    by = f", prepared by {_esc(_line(a['prepared_by']))}" if a["prepared_by"] else ""
    url = _esc(a["checker_url"])
    return "\n".join([
        "<!doctype html>", '<html lang="en">', "<head>", '<meta charset="utf-8">',
        """<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">""",
        '<meta name="viewport" content="width=device-width,initial-scale=1">', f"<title>{_esc(_line(a['title']))}</title>",
        "<style>", _STYLE + "</style>", "</head>", "<body><main>", f"<h1>{_esc(_line(a['title']))}</h1>",
        f'<p class="s">Proof package{by}, dated {_when(a["generated_at"])}</p>',
        f'<div class="sum"><span><strong>{n}</strong> {"receipt" if n == 1 else "receipts"}</span><span><strong>{with_msg}</strong> with the signed message</span><span><strong>{n - with_msg}</strong> fingerprint only</span></div>',
        f'<p class="k">Note from the sender</p><p class="own">{_esc(_plain(a["note"]))}</p>' if a["note"] else "",
        '<p class="s">The title, names, date and note above were written by whoever made this package. They are not checked.</p>',
        "<h2>What this shows</h2>", f"<p>{_WHAT}</p>", f"<p>{_WITHHELD}</p>" if with_msg < n else "",
        "<h2>What it does not show</h2>", f"<ul>{''.join(f'<li>{x}</li>' for x in _LIMITS)}</ul>",
        "<h2>Check it yourself</h2>", f"<p>{_READ_SOURCE}</p>",
        f'<p>Open <a href="{url}" rel="noreferrer">{url}</a> and drop the zip you were sent on the page, still zipped. It is checked in your browser and not uploaded.</p>',
        "<p>Or, with Node.js installed, check it on your own computer without that page:</p>", f"<pre>{_esc(_VERIFY)}</pre>",
        "<h2>Receipts</h2>",
        f'<p>The first {len(shown)} of {n} are shown. All of them are in <a href="index.csv">index.csv</a>.</p>' if n > len(shown) else "",
        "\n".join(map(_card, shown)), "</main></body>", "</html>", ""])


def _pdf(a: dict[str, Any], items: list[dict[str, Any]]) -> bytes:
    shown, n = items[:_COVER_ITEMS], len(items)
    with_msg = sum(1 for i in items if i["has_message"])
    out: list[dict[str, Any]] = []

    def add(text: str, **k: Any) -> None:
        out.append({"text": text, **k})

    def head(text: str) -> None:
        add(text, bold=True, size=13, gap=16)

    add(_line(a["title"]), bold=True, size=20)
    by = f", prepared by {_line(a['prepared_by'])}" if a["prepared_by"] else ""
    add(f"Proof package{by}, dated {_when(a['generated_at'])}", muted=True, gap=4)
    add(f"{_plural(n, 'receipt')}: {with_msg} with the signed message, {n - with_msg} fingerprint only", gap=6)
    if a["note"]:
        add("Note from the sender", muted=True, size=9, gap=10)
        add(_plain(a["note"]), indent=12, gap=2)
    add("The title, names, date and note above were written by whoever made this package. They are not checked.", muted=True, size=9, gap=6)
    head("What this shows")
    add(_WHAT, gap=2)
    if with_msg < n:
        add(_WITHHELD, gap=4)
    head("What it does not show")
    for x in _LIMITS:
        add(f"- {x}", indent=8, gap=2)
    head("Check it yourself")
    add(_READ_SOURCE, gap=2)
    add(f"Open {a['checker_url']} and drop the zip you were sent on the page, still zipped. It is checked in your browser and not uploaded.", gap=4)
    add("Or, with Node.js installed, check it on your own computer without that page:", gap=4)
    add(_VERIFY, mono=True, size=9, indent=12, gap=2)
    head("Receipts")
    if n > len(shown):
        add(f"The first {len(shown)} of {n} are shown. All of them are in index.csv.", gap=2)
    for i in shown:
        add(f"Receipt {i['name']}", bold=True, size=11, gap=14, rule=True)
        if i["message"] and not i["files"]:
            text, more = _cut(_plain(i["message"]["content"]))
            add("What was signed", muted=True, size=9, gap=4)
            add(text + ("..." if more else ""), indent=12, gap=2)
            if more:
                add(f"Shortened. Full text: readable/{i['name']}.txt", muted=True, size=9, gap=2)
            if not _pdf_can_show(text):
                add("Some characters cannot be drawn in this PDF and appear as ?. COVER.html shows them.", muted=True, size=9, gap=2)
        elif i["message"]:
            add("A signed list of files", muted=True, size=9, gap=4)
        else:
            add(_missing(i), gap=4)
        for f in i["files"]:
            inc = f"included and matches, {f['included']}" if f["included"] else "not included in this package"
            add(f"{_line(f['name'])} ({_size(f['size'])}): {inc}", indent=12, gap=3)
            add(f["sha256"], mono=True, size=7.5, indent=12)
        if i["checks_failed"]:
            add("The stamp recorded that one of its own checks on this message failed.", gap=4)
        for k, (label, v, mono) in enumerate(_facts(i)):
            if mono:
                add(f"{label}: {v}", mono=True, size=7.5, gap=2)
            else:
                add(f"{label}: {v}", size=9, gap=1 if k else 6)
        if i["link"]:
            add(f"Online checker (the link can expire): {i['link']}", size=8, gap=2)
    return _render_pdf(_line(a["title"]), out, "VERNOT")


def _cell(s: str) -> str:
    """One CSV cell; a leading formula character is defused for spreadsheets."""
    t = f"'{s}" if s[:1] in ("=", "+", "-", "@", "\t") else s
    return '"' + t.replace('"', '""') + '"' if any(c in t for c in '",\n') else t


def _csv(items: list[dict[str, Any]]) -> str:
    rows = [["receipt", "stamped_at", "in_log_by", "outside_timestamp", "signing_key", "registered_agent", "fingerprint_sha256", "message_included", "files_listed", "files_included"]]
    for i in items:
        rows.append([i["name"], i["stamped_at"], i["logged_by"], i["anchored_at"] or "", i["signer_key_id"], _line(i["agent_id"] or ""), i["fingerprint"],
                     "yes" if i["has_message"] else "no", str(len(i["files"])), str(sum(1 for f in i["files"] if f["included"]))])
    return "\n".join(",".join(map(_cell, r)) for r in rows) + "\n"


def _readable(i: dict[str, Any]) -> str:
    m = i["message"]
    meta = f"\nMetadata:\n{_plain(_js_json(m['metadata']))}\n" if m["metadata"] else ""
    return (f"Receipt:   {i['name']}\nStamped:   {i['stamped_at']}\nSigned by: {i['signer_key_id']}\nMessage:   {_line(m['id'])}\n"
            f"Type:      {_line(m['type'])}\nDated:     {_line(m['timestamp'])} (by the signer)\n\n{_plain(m['content'])}\n{meta}")


def render_pages(about: dict[str, Any], items: list[dict[str, Any]]) -> list[tuple[str, bytes]]:
    return [("COVER.html", utf8(_html(about, items))), ("cover.pdf", _pdf(about, items)), ("README.txt", utf8(_README)), ("index.csv", utf8(_csv(items))),
            *((f"readable/{i['name']}.txt", utf8(_readable(i))) for i in items if i["message"])]
