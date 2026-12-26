#!/usr/bin/env python3
"""
Builds the Internet-Draft form of docs/spec/VERNOT-SPEC.md.

VERNOT-SPEC.md stays the single source. This script writes a kramdown-rfc
file, then xml2rfc makes the XML, text and HTML, and idnits checks the text:

    python3 docs/spec/ietf/build.py            # writes docs/spec/ietf/<docname>.{md,xml,txt,html}
    python3 docs/spec/ietf/build.py --check    # also runs idnits

Needs: gem install kramdown-rfc; pip install xml2rfc; idnits (npm @ietf-tools/idnits or the v2 script).
Nothing here submits anything.
"""
import os
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SRC = HERE.parent / "VERNOT-SPEC.md"
DOCNAME = "draft-cipherandrow-vernot-02"
DATE = os.environ.get("DRAFT_DATE", "2026-12-26")  # set DRAFT_DATE=YYYY-MM-DD on the day you submit

FRONT = f"""---
title: "VERNOT: Verified Notation for AI Agent Messages"
abbrev: VERNOT
docname: {DOCNAME}
category: info
submissiontype: independent
ipr: noModificationTrust200902
area: Security
keyword:
  - AI agents
  - post-quantum
  - ML-DSA
  - message signing
date: {DATE}
v: 3
stand_alone: yes
pi:
  toc: yes
  sortrefs: yes
  symrefs: yes

author:
  - name: John Nowlan
    role: editor
    org: Cipher & Row
    email: founder@cipherandrow.com

normative:
@NORMATIVE@
informative:
@INFORMATIVE@
--- abstract

@ABSTRACT@

--- note_Note_on_this_draft

The authors keep change control of this document (the
"noModificationTrust200902" IPR option of BCP 78). It is an individual
submission intended for the Independent Submission stream, not for working
group adoption.

Cipher & Row has a US patent pending that may cover parts of this document and
has filed an IPR disclosure under BCP 79. Licensing terms
for implementers: royalty-free. Cipher & Row will not assert any patent claim
necessarily infringed by implementing this specification against any party
that implements, uses or distributes an implementation of it. This pledge is
irrevocable and binds Cipher & Row's successors and anyone who later owns or
exclusively licenses the patents. It ends only for a party that brings a
patent claim against Cipher & Row, or against any implementation of this
specification, other than as a counterclaim. The full terms are in
`PATENTS.md` in the reference repository.

--- middle

"""

# Non-RFC references, as kramdown-rfc YAML.
EXTRA_REFS = {
    "FIPS180-4": ("Secure Hash Standard (SHS)", "NIST", "2015", "https://doi.org/10.6028/NIST.FIPS.180-4", "FIPS 180-4"),
    "FIPS202": ("SHA-3 Standard: Permutation-Based Hash and Extendable-Output Functions", "NIST", "2015", "https://doi.org/10.6028/NIST.FIPS.202", "FIPS 202"),
    "FIPS203": ("Module-Lattice-Based Key-Encapsulation Mechanism Standard", "NIST", "2024", "https://doi.org/10.6028/NIST.FIPS.203", "FIPS 203"),
    "FIPS204": ("Module-Lattice-Based Digital Signature Standard", "NIST", "2024", "https://doi.org/10.6028/NIST.FIPS.204", "FIPS 204"),
    "FIPS205": ("Stateless Hash-Based Digital Signature Standard", "NIST", "2024", "https://doi.org/10.6028/NIST.FIPS.205", "FIPS 205"),
    "SP800-38D": ("Recommendation for Block Cipher Modes of Operation: Galois/Counter Mode (GCM) and GMAC", "NIST", "2007", "https://doi.org/10.6028/NIST.SP.800-38D", "SP 800-38D"),
    "XWING": ("X-Wing: general-purpose hybrid post-quantum KEM", None, "2026-09-23", "https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/11/", "Internet-Draft draft-connolly-cfrg-xwing-kem-11"),
    "A2A": ("Agent2Agent (A2A) Protocol Specification, version 1.0", "Linux Foundation", "2026", "https://a2a-protocol.org/", None),
    "MCP": ("Model Context Protocol Specification, revision 2026-07-28", "Model Context Protocol", "2026-07-28", "https://modelcontextprotocol.io/specification/2026-07-28", None),
    "JOSE-MLDSA": ("ML-DSA for JSON Object Signing and Encryption (JOSE) and CBOR Object Signing and Encryption (COSE)", None, "2026-05", "https://www.rfc-editor.org/info/rfc9964", "RFC 9964"),
    "C2SP": ("tlog-checkpoint, signed-note, tlog-cosignature and tlog-witness", "C2SP", "2024", "https://c2sp.org/tlog-checkpoint", None),
    "GR97": ("How to Sign Digital Streams", None, "1997", "https://doi.org/10.1007/BFb0052235", "LNCS 1294"),
    "HPKE-PQ": ("Post-Quantum and Post-Quantum/Traditional Hybrid Algorithms for HPKE", None, "2026-07", "https://datatracker.ietf.org/doc/draft-ietf-hpke-pq/05/", "Internet-Draft draft-ietf-hpke-pq-05"),
    "NOA-RECEIPT": ("A SCITT Profile for AI-Agent Action Receipts", None, "2026-08", "https://datatracker.ietf.org/doc/draft-noa-scitt-ai-agent-receipt/01/", "Internet-Draft draft-noa-scitt-ai-agent-receipt-01"),
    "ACTA-RECEIPT": ("Signed Decision Receipts for Machine-to-Machine Access Control", None, "2026-11", "https://datatracker.ietf.org/doc/draft-farley-acta-signed-receipts/04/", "Internet-Draft draft-farley-acta-signed-receipts-04"),
    "OTS": ("OpenTimestamps", "OpenTimestamps", "2016", "https://opentimestamps.org/", None),
    "REKOR": ("Rekor transparency log", "Sigstore", "2026", "https://docs.sigstore.dev/logging/overview/", None),
}
XWING_AUTHORS = ["D. Connolly", "P. Schwabe", "B. E. Westerbaan"]
PERSON_AUTHORS = {"XWING": XWING_AUTHORS, "JOSE-MLDSA": ["M. Prorock", "O. Steele"],
                  "GR97": ["R. Gennaro", "P. Rohatgi"], "HPKE-PQ": ["R. Barnes", "D. Connolly"],
                  "NOA-RECEIPT": ["T. Toraman"], "ACTA-RECEIPT": ["T. Farley"]}

ASCII = {"–": "-", "—": "-", "…": "...", "→": "->", " ": " "}


def yaml_ref(key):
    if re.fullmatch(r"RFC\d+", key):
        return f"  {key}:"
    title, org, date, target, series = EXTRA_REFS[key]
    lines = [f"  {key}:", f"    title: \"{title}\"", f"    target: {target}", f"    date: {date}"]
    if key in PERSON_AUTHORS:
        lines.append("    author:")
        lines += [f"      - name: {a}" for a in PERSON_AUTHORS[key]]
    else:
        lines += ["    author:", f"      - org: {org}"]
    if series:
        name, _, value = series.rpartition(" ")
        lines += ["    seriesinfo:", f"      \"{name}\": \"{value}\""]
    return "\n".join(lines)


def main():
    src = SRC.read_text().splitlines()
    text = "\n".join(src)
    for a, b in ASCII.items():
        text = text.replace(a, b)
    src = text.splitlines()

    def section(start_pat, end_pat):
        s = next(i for i, l in enumerate(src) if re.match(start_pat, l))
        e = next(i for i, l in enumerate(src) if i > s and re.match(end_pat, l))
        return src[s + 1:e]

    abstract = "\n".join(section(r"## Abstract", r"## ")).strip()
    changes = []
    in_changes = False
    for l in src:
        if l.startswith("Changes from draft -01"):
            in_changes = True
        if in_changes and l.strip() == "---":
            break
        if in_changes:
            changes.append(l)
    body = section(r"## 1\. Introduction", r"## 21\. References")
    body = ["## 1. Introduction"] + body
    appendix = section(r"## Appendix A\.", r"## Authors' Addresses")
    norm_keys = re.findall(r"^- \[([^\]]+)\]", "\n".join(section(r"### 21\.1", r"### 21\.2")), re.M)
    info_keys = re.findall(r"^- \[([^\]]+)\]", "\n".join(section(r"### 21\.2", r"## Appendix")), re.M)
    all_keys = set(norm_keys) | set(info_keys)

    def convert(lines):
        out = []
        fence = False
        lines = hash_tables(lines)
        for l in lines:
            if l.startswith("```"):
                fence = not fence
                out.append("~~~" + ("" if l[3:].strip() == "json" else l[3:]))
                continue
            if fence:
                out.append(l)
                continue
            m = re.match(r"^(#{2,4}) (\d+(?:\.\d+)*)\.? (.*)$", l)
            if m:
                depth = m.group(2).count(".") + 1
                out.append("#" * depth + " " + m.group(3))
                continue
            l = re.sub(r"\[([A-Z][A-Za-z0-9.-]+)\](?!\()",
                       lambda x: "{{" + x.group(1) + "}}" if x.group(1) in all_keys else x.group(0), l)
            out.append(l)
        return out

    body = bcp14(body)
    body_md = "\n".join(fold(convert(body)))
    app_md = "\n".join(fold(convert(appendix)))
    cited = set(re.findall(r"\{\{([A-Za-z0-9.-]+)\}\}", body_md + app_md + abstract))
    for k in sorted(all_keys - cited - {"RFC2119", "RFC8174"}):
        print(f"note: reference {k} is not cited in the body; left out", file=sys.stderr)
    front = FRONT.replace("@ABSTRACT@", abstract)
    front = front.replace("@NORMATIVE@", "\n".join(yaml_ref(k) for k in norm_keys if k in cited))
    front = front.replace("@INFORMATIVE@", "\n".join(yaml_ref(k) for k in info_keys if k in cited))

    back = ["", "--- back", "", "# Worked example: NQ version 2", "", app_md, "",
            "# Document history", "",
            "This is the third Internet-Draft. -00 was posted on 10 December 2026;",
            "-01 was posted on 13 December 2026.", ""]
    back += list(changes)
    out = front + body_md + "\n" + "\n".join(back) + "\n"
    md = HERE / f"{DOCNAME}.md"
    md.write_text(out)

    run(["kramdown-rfc", "--v3", str(md)], stdout=HERE / f"{DOCNAME}.xml")
    xml = HERE / f"{DOCNAME}.xml"
    raw = HERE / f"{DOCNAME}.raw.xml"
    xml.rename(raw)
    run(["xml2rfc", "-q", "--v2v3", str(raw), "-o", str(xml)])  # RFCXML v3, the submission form
    raw.unlink()
    run(["xml2rfc", "-q", "--text", "--html", str(xml), "-p", str(HERE)])
    print(f"built {DOCNAME}.md, .xml, .txt, .html in {HERE}")
    if "--check" in sys.argv:
        run([os.environ.get("IDNITS", "idnits"), str(HERE / f"{DOCNAME}.txt")])


def hash_tables(lines):
    """Tables with a full 64 hex SHA-256 cell exceed 72 columns as text: show them as a code block."""
    out, i = [], 0
    while i < len(lines):
        if lines[i].startswith("|") and i + 1 < len(lines) and re.match(r"^\|[-| ]+\|$", lines[i + 1]):
            j = i + 2
            rows = []
            while j < len(lines) and lines[j].startswith("|"):
                rows.append([c.strip().strip("`") for c in lines[j].strip("|").split("|")])
                j += 1
            if rows and all(re.fullmatch(r"[0-9a-f]{64}", r[-1]) for r in rows):
                out.append("~~~")
                for r in rows:
                    out += [" ".join(r[:-1]), "  " + r[-1]]
                out.append("~~~")
                i = j
                continue
        out.append(lines[i])
        i += 1
    return out


def bcp14(lines):
    """Swap the key-words paragraph for kramdown-rfc's exact BCP 14 boilerplate."""
    text = "\n".join(lines)
    m = re.search(r'The key words "MUST".*?as shown here\.', text, re.S)
    if m:
        text = text[:m.start()] + "{::boilerplate bcp14-tagged}" + text[m.end():]
    return text.splitlines()


def fold(lines, width=69):
    """RFC 8792 single-backslash folding for code lines that cannot be wrapped (long hex)."""
    out, block, fence = [], [], False
    for l in lines:
        if l.startswith("~~~"):
            if fence:
                if any(len(x) > width for x in block):
                    folded = ["NOTE: '\\' line wrapping per RFC 8792", ""]
                    for x in block:
                        while len(x) > width:
                            folded.append(x[:width - 1] + "\\")
                            x = x[width - 1:]
                        folded.append(x)
                    block = folded
                out += block + [l]
                block = []
            else:
                out.append(l)
            fence = not fence
            continue
        (block if fence else out).append(l)
    return out


def run(cmd, stdout=None):
    with open(stdout, "w") if stdout else open("/dev/null", "w") as f:
        r = subprocess.run(cmd, stdout=f if stdout else None, text=True)
    if r.returncode:
        sys.exit(f"failed: {' '.join(cmd)}")


if __name__ == "__main__":
    main()
