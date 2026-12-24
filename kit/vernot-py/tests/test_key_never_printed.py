"""A secret never shows up in an error, which often ends in a log."""
import traceback

import pytest

from vernot import create_identity
from vernot.identity_file import load_or_create_identity
from vernot.stamp import Stamper, register_agent_key

BAD = "vn_live_SECRET\nSECRET2"


def said(f):
    with pytest.raises(ValueError) as e:
        f()
    return "".join(traceback.format_exception(e.value)) + repr(e.value)


@pytest.mark.parametrize("f", [lambda: Stamper("http://x", BAD),
                               lambda: register_agent_key("http://127.0.0.1:9", BAD, create_identity(), "a")])
def test_an_api_key_with_a_line_break_inside_it(f):
    text = said(f)
    assert "API key" in text and "SECRET2" not in text


@pytest.mark.parametrize("raw", [b'{"seed":"5ec2e7', b"5ec2e7\xff", b'{"vernot_identity":1,"alg":"ML-DSA-44","seed":"5ec2e7zz"}', b"[]"])
def test_a_damaged_identity_file(tmp_path, raw):
    p = tmp_path / "identity.json"
    p.write_bytes(raw)
    text = said(lambda: load_or_create_identity(p))
    assert "not a VERNOT identity file" in text and "5ec2e7" not in text


def test_line_breaks_around_an_api_key_are_dropped():
    sent = []
    s = Stamper("http://x", "vn_k\r\n", blind=False,
                post=lambda u, h, b, t: (sent.append(h["X-API-Key"]), (200, b'{"stamped": true, "receipt": {}}'))[1])
    assert s.stamp(b"\x09\x01").status == "stamped" and sent == ["vn_k"]


def test_the_command_line_says_so_without_the_key(tmp_path):
    import os
    import subprocess
    import sys
    f = tmp_path / "a.txt"
    f.write_text("x")
    p = subprocess.run([sys.executable, "-m", "vernot.cli", "stamp", str(f)], capture_output=True, text=True, timeout=60,
                       env={**os.environ, "VERNOT_API_KEY": BAD, "VERNOT_HOME": str(tmp_path / "home")})
    assert p.returncode == 2 and "VERNOT_API_KEY" in p.stderr and "SECRET" not in p.stderr + p.stdout
