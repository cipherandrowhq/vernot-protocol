# SPDX-License-Identifier: Apache-2.0
"""Proof packages (`vernot-proof-package/1`): the same verdict as TypeScript on every case in
test-vectors/vernot-proof-package.json, whose packages the TypeScript builder made."""
import base64
import hashlib
import json
import os
import zipfile
from pathlib import Path

import pytest

from vernot import cli
from vernot.jcs import jcs
from vernot.proof_cover import _fixed, _js_json, _pdf_string, _size, _wrap, utf8
from vernot.proof_package import PACK_REASONS, read_proof_package, verify_proof_package

DOC = json.loads((Path(__file__).resolve().parents[3] / "test-vectors" / "vernot-proof-package.json").read_text("utf-8"))


def data(d):
    return d["text"].encode() if "text" in d else base64.b64decode(d["b64"])


def package(name):
    return {n: data(d) for n, d in DOC["packages"][name].items()}


def edited(c):
    ren, sets = c.get("rename", {}), c.get("set", {})
    out = {ren.get(n, n): data(sets[n]) if n in sets else d for n, d in package(c["package"]).items() if n not in c.get("remove", [])}
    out.update({n: data(d) for n, d in sets.items() if n not in out})
    if c.get("reseal"):
        out.pop("manifest.json")
        m = {"format": "vernot-evidence-pack/1", "profile": DOC["format"], "generated_at": DOC["generated_at"],
             "files": [{"name": n, "sha256": hashlib.sha256(d).hexdigest(), "size": len(d)} for n, d in sorted(out.items())]}
        out["manifest.json"] = json.dumps(m).encode()
    return out


@pytest.mark.parametrize("c", DOC["cases"], ids=[c["id"] for c in DOC["cases"]])
def test_same_verdict_as_typescript(c):
    v = verify_proof_package(edited(c), trust=DOC["trust"][c["trust"]] if "trust" in c else None,
                             expected_manifest_sha256=c.get("manifest_sha256"), ignore_cover=c.get("ignore_cover", False))
    got = {k: v[k] for k in ("ok", "reason", "name", "failures", "keys_from", "pages_checked", "receipts", "files_matched") if k in v}
    assert got == c["expect"], v["warnings"]
    assert v["ok"] or v["reason"] in PACK_REASONS


def test_numbers_text_and_json_come_out_as_javascript_writes_them():
    assert [_fixed(x, 1) for x in (1.25, 1.35, 0.05, 2.0)] == ["1.3", "1.4", "0.1", "2.0"]
    assert [_size(n) for n in (0, 1023, 1024, 1280, 1_048_576)] == ["0 bytes", "1023 bytes", "1.0 KB", "1.3 KB", "1.0 MB"]
    # JSON.stringify({b: 1, "10": [], "2": {x: 1e21}, "01": -0, "4294967295": null}, null, 1)
    assert _js_json({"b": 1, "10": [], "2": {"x": 1e21}, "01": -0.0, "4294967295": None}) == \
        '{\n "2": {\n  "x": 1e+21\n },\n "10": [],\n "b": 1,\n "01": 0,\n "4294967295": null\n}'
    assert utf8("a\ud800b") == b"a\xef\xbf\xbdb"
    assert _pdf_string("\U0001F40E") == "??" and _wrap("\U0001F40E" * 101, 10, 0.25, 104)[0] != "\U0001F40E" * 101


def write_zip(path, files, top=""):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for n, d in files.items():
            z.writestr(top + n, d)


def run(*argv):
    out, err = [], []
    code = cli.main(list(argv), out.append, err.append)
    return code, "\n".join(out), "\n".join(err)


def test_the_command_reads_a_zip_or_a_folder(tmp_path):
    files = package("order")
    z, trust = str(tmp_path / "p.zip"), tmp_path / "trust.json"
    trust.write_text(json.dumps(DOC["trust"]["published"]))
    write_zip(z, files, "Order 7/")
    code, out, err = run("verify-pack", z, "--trust", str(trust))
    assert code == 0 and "5 receipts checked, 4 with the signed message, 1 fingerprint only, 1 with an outside timestamp" in out
    assert "1 file is listed in a stamped record" in out and "The cover pages match the receipts." in out
    code, out, _ = run("verify-pack", z)
    assert code == 0 and "Keys used (from the package)" in out
    d = tmp_path / "x"
    for n, b in {**{f"Order 7/{n}": b for n, b in files.items()}, "Order 7/.DS_Store": b"x", "__MACOSX/Order 7/._COVER.html": b"x"}.items():
        (d / n).parent.mkdir(parents=True, exist_ok=True)
        (d / n).write_bytes(b)
    code, out, _ = run("verify-pack", str(d), "--json")
    assert code == 0 and json.loads(out)["ok"] is True
    (d / "Order 7/COVER.html").write_text("changed")
    code, out, _ = run("verify-pack", str(d))
    assert code == 1 and "a file was changed after the package was made (COVER.html)" in out
    os.symlink(z, d / "link")
    assert run("verify-pack", str(d))[0] == 2


def test_bad_usage_and_unreadable_files(tmp_path):
    assert run("verify-pack")[0] == 2
    assert run("verify-pack", str(tmp_path / "nope.zip"))[0] == 2
    assert "unknown option --files" in run("verify-pack", "x", "--files", "y")[2]
    assert "--max-age" in run("verify-pack", "x", "--max-age", "soon")[2]
    junk = tmp_path / "junk.zip"
    junk.write_bytes(b"not a zip at all")
    assert run("verify-pack", str(junk))[0] == 2
    z = tmp_path / "p.zip"
    write_zip(z, package("order"))
    with pytest.raises(ValueError, match="too large"):
        read_proof_package(z, max_bytes=100)
    raw = bytearray(z.read_bytes())
    for i in range(60, len(raw), 997):  # a damaged zip is refused or fails its check, and nothing crashes
        b = bytearray(raw)
        b[i] ^= 0x55
        z.write_bytes(b)
        assert run("verify-pack", str(z))[0] in (0, 1, 2)


def test_junk_never_raises():
    base = package("order")
    for name in ("manifest.json", "about.json", "trust.json", "anchors.json", "receipts/0.receipt.json"):
        good = json.loads(base[name])
        for k in good:
            for bad in (None, 1, "x", [], {}, [1], ["x"], {"a": 1}, 1e400, "\ud800"):
                files = {**base, name: json.dumps({**good, k: bad}).encode()}
                if name != "manifest.json":
                    m = json.loads(files["manifest.json"])
                    for e in m["files"]:
                        e.update(sha256=hashlib.sha256(files[e["name"]]).hexdigest(), size=len(files[e["name"]]))
                    files["manifest.json"] = jcs(m).encode()
                for t in (None, DOC["trust"]["published"]):
                    assert isinstance(verify_proof_package(files, trust=t)["ok"], bool)
    assert verify_proof_package({})["reason"] == "pack_manifest_invalid"


@pytest.mark.parametrize("name", ["files/../COVER.html", "files/../../../.bashrc", "files/receipt\u202efdp.exe", "files/a\nb", "files//etc/x", "/etc/x"])
def test_unsafe_names_are_refused(name):
    files = {(name if k == "files/contract_v2.pdf" else k): v for k, v in package("order").items() if k != "manifest.json"}
    m = json.loads(package("order")["manifest.json"])
    m["files"] = [{"name": k, "sha256": hashlib.sha256(v).hexdigest(), "size": len(v)} for k, v in files.items()]
    files["manifest.json"] = jcs(m).encode()
    assert verify_proof_package(files, trust=DOC["trust"]["published"])["reason"] == "pack_manifest_invalid"
