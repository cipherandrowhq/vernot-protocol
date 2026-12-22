# SPDX-License-Identifier: Apache-2.0
"""Audit packs and scheduled exports: the same verdict as TypeScript on every case in
test-vectors/vernot-audit-pack.json, whose packs VERNOT Cloud's own code made."""
import base64
import copy
import hashlib
import io
import json
import shutil
import subprocess
import zipfile
from pathlib import Path

import pytest

from vernot import cli, verify_audit_exports, verify_audit_pack
from vernot.audit_check import AUDIT_REASONS, audit_kind

ROOT = Path(__file__).resolve().parents[3]
DOC = json.loads((ROOT / "test-vectors" / "vernot-audit-pack.json").read_text("utf-8"))
FOLDER = {n: base64.b64decode(b) for n, b in DOC["folder"].items()}
PART = next(n for n in sorted(FOLDER) if n.endswith("001.zip"))


def unzip(b):
    with zipfile.ZipFile(io.BytesIO(b)) as z:
        return {i.filename: z.read(i) for i in z.infolist()}


def change(raw, changes):
    j = json.loads(raw)
    for c in changes:
        o = j
        for k in c["at"][:-1]:
            o = o[k]
        if c.get("remove"):
            del o[c["at"][-1]]
        else:
            o[c["at"][-1]] = copy.deepcopy(c["to"])
    return json.dumps(j).encode()


def edit(files, c):
    before = dict(files)
    for n, x in c.get("files", {}).items():
        if x is None:
            del files[n]
        else:
            files[n] = x.encode() if isinstance(x, str) else before[x["copy"]]


def run_case(c):
    trust = DOC["trust"][c["trust"]] if "trust" in c else None
    folder = dict(FOLDER)
    if "pack" in c:
        inside = unzip(folder[c["pack"]])
        if "bundle" in c:
            inside["bundle.json"] = change(inside["bundle.json"], c["bundle"])
            inside["manifest.json"] = change(inside["manifest.json"], [{"at": ["files", "bundle.json"], "to": hashlib.sha256(inside["bundle.json"]).hexdigest()}])
        edit(inside, c)
        return verify_audit_pack(inside, trust=trust)
    if "index" in c:
        folder[DOC["index"]] = change(folder[DOC["index"]], c["index"])
    edit(folder, c)
    return verify_audit_exports(list(folder), folder.__getitem__, trust=trust)


@pytest.mark.parametrize("c", DOC["cases"], ids=[c["id"] for c in DOC["cases"]])
def test_same_verdict_as_typescript(c):
    v = run_case(c)
    assert {k: x for k, x in v.items() if k not in ("key_ids", "warnings")} == c["expect"], v["warnings"]
    assert v["ok"] or v["reason"] in AUDIT_REASONS


def test_days_no_export_covers_and_a_damaged_part():
    ix = json.loads(FOLDER[DOC["index"]])
    later = {**ix, "range": {"from": "2026-12-20", "to": "2026-12-21"}, "receipts": 0, "undated": 0, "files": []}
    folder = {**FOLDER, "vernot-audit-export-2026-12-20-to-2026-12-21.json": json.dumps(later).encode()}
    v = verify_audit_exports(list(folder), folder.__getitem__)
    assert v["ok"] and v["gaps"] == [{"from": "2026-12-14", "to": "2026-12-19"}] and len(v["exports"]) == 2
    junk = b"not a zip"
    ix["files"][0]["sha256"] = hashlib.sha256(junk).hexdigest()
    folder = {**FOLDER, PART: junk, DOC["index"]: json.dumps(ix).encode()}
    v = verify_audit_exports(list(folder), folder.__getitem__)
    assert [(f["name"], f["reason"]) for f in v["failures"]] == [(PART, "export_part_failed")]


def test_says_what_a_folder_holds():
    assert audit_kind(list(FOLDER)) == "export"
    assert audit_kind(unzip(FOLDER[PART])) == "pack"
    assert audit_kind({"manifest.json": b'{"format":"vernot-evidence-pack/1"}'}) is None and audit_kind([]) is None


def run(*argv):
    out, err = [], []
    code = cli.main(list(argv), out.append, err.append)
    return code, "\n".join(out), "\n".join(err)


@pytest.fixture
def folder(tmp_path):
    d = tmp_path / "exports"
    d.mkdir()
    for n, b in FOLDER.items():
        (d / n).write_bytes(b)
    (d / "notes.txt").write_text("mine")
    (tmp_path / "trust.json").write_text(json.dumps(DOC["trust"]["published"]))
    return d


def test_the_command_takes_a_folder_or_one_zip(folder, tmp_path):
    trust = str(tmp_path / "trust.json")
    code, out, _ = run("verify-pack", str(folder), "--trust", trust)
    assert code == 0 and "ok     2026-12-07 to 2026-12-13: 7 receipts in 2 files" in out and "Keys used" not in out
    code, out, _ = run("verify-pack", str(folder / PART))
    assert code == 0 and "This is one part." in out and "Keys used (from the pack):" in out
    assert run("verify-pack", str(folder), "--ignore-cover")[0] == 2
    assert run("verify-pack", str(folder / PART), "--manifest-sha256", "00")[0] == 2
    (folder / PART).write_bytes(b"x")
    code, out, _ = run("verify-pack", str(folder))
    assert code == 1 and AUDIT_REASONS["export_part_changed"] in out


@pytest.mark.skipif(not (ROOT / "node_modules" / ".bin" / "tsx").exists() or shutil.which("node") is None, reason="needs the repository's node_modules")
@pytest.mark.parametrize("extra", [[], ["--json"], ["--trust"], ["--ignore-cover"]], ids=["pack keys", "json", "your keys", "wrong flag"])
def test_the_same_words_as_the_typescript_command(folder, tmp_path, extra):
    extra = extra + [str(tmp_path / "trust.json")] if extra == ["--trust"] else extra
    for target in (folder, folder / PART):
        script = "import { main } from './kit/vernot-sdk/bin/vernot'; main(process.argv.slice(1), { out: (s) => console.log(s), err: (s) => console.error(s) }).then((c) => process.exit(c));"
        ts = subprocess.run([str(ROOT / "node_modules/.bin/tsx"), "-e", script, "verify-pack", str(target), *extra], cwd=ROOT, capture_output=True, text=True, timeout=60)
        code, out, err = run("verify-pack", str(target), *extra)
        same = json.loads if extra == ["--json"] else str.strip
        assert (code, same(out), err.strip()) == (ts.returncode, same(ts.stdout), ts.stderr.strip())
