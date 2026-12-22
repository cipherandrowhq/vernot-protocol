# SPDX-License-Identifier: Apache-2.0
"""File anchors (`vernot anchor` records): the same verdict as TypeScript on every shared vector, and the command."""
import builtins
import json
from pathlib import Path

import pytest

from vernot import check_file_anchor, cli, tsa_pin
from vernot.mldsa_levels import SlhDsaUnavailable

DOC = json.loads((Path(__file__).resolve().parents[3] / "test-vectors" / "vernot-file-anchor.json").read_text("utf-8"))
CASES = {c["name"]: c for c in DOC["cases"]}


def check(c, data=None):
    return check_file_anchor(c["record"], data or c.get("file", DOC["file"]).encode(), pins=c.get("pins"), min_tsa=c.get("min_tsa", 1))


@pytest.mark.parametrize("name", CASES)
def test_same_verdict_as_typescript(name):
    c = CASES[name]
    if "SLH-DSA" in name:
        pytest.importorskip("slhdsa")
    assert check(c).to_json() == c["expect"]


def test_a_missing_slh_dsa_package_is_said_not_hidden(monkeypatch):
    real = builtins.__import__

    def gone(name, *a, **k):
        if name.split(".")[0] == "slhdsa":
            raise ImportError(name)
        return real(name, *a, **k)

    monkeypatch.setattr(builtins, "__import__", gone)
    slh = CASES["SLH-DSA-SHA2-128f authority, pinned"]
    with pytest.raises(SlhDsaUnavailable, match=r"vernot\[slh\]"):
        check(slh)
    good = CASES["no Bitcoin proof"]["record"]
    assert check({"record": {**good, "tsa": [slh["record"]["tsa"][0], good["tsa"][0]]}}).ok  # enough others: not needed


def run(*argv):
    out, err = [], []
    return cli.main([str(a) for a in argv], out.append, err.append), "\n".join(out), "\n".join(err)


def test_command(tmp_path):
    f, rec = tmp_path / "a.txt", tmp_path / "a.txt.anchor.json"
    f.write_text(DOC["file"], "utf-8")
    done = CASES["Bitcoin proof finished by both calendars"]
    rec.write_text(json.dumps(done["record"]), "utf-8")
    code, out, err = run("verify-anchor", f, "--min-tsa", "2", "--ots-out", tmp_path / "a.ots")
    assert (code, err) == (0, "")
    assert "existed by 2026-12-04T09:16:0" in out and "signed by 2 time-stamp authorities" in out and "leads to block 978747" in out
    assert (tmp_path / "a.ots").read_bytes()[1:15] == b"OpenTimestamps"
    assert run("verify-anchor", f, "--ots-out", tmp_path / "a.ots")[0] == 2  # never replaces a file
    code, out, _ = run("verify-anchor", f, "--json")
    assert code == 0 and json.loads(out) == {**done["expect"], "sha256": done["record"]["sha256"]}

    other = tmp_path / "b.txt"
    other.write_text("b")
    code, out, _ = run("verify-anchor", other, "--anchor", rec)
    assert code == 1 and "[wrong_file]" in out
    rec.write_text("{}")
    for bad in ([f], [f, "--min-tsa", "0"], [other], [], [f, "--trust", "x"], [tmp_path, "--anchor", rec], [f, "--tsa-cert", f]):
        assert run("verify-anchor", *bad)[0] == 2, bad


def test_tsa_pin_refuses_what_is_not_a_certificate():
    for bad in (b"", b"x", b"-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----"):
        with pytest.raises(ValueError, match="X.509"):
            tsa_pin(bad)
