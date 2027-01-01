# SPDX-License-Identifier: Apache-2.0
"""The agreement examples run as shipped, against this repository's own MCP server."""
import base64
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
HERE = ROOT / "kit/vernot-py/examples/agreements"
TSX, SERVER = ROOT / "node_modules/.bin/tsx", ROOT / "kit/vernot-mcp/src/server.ts"
pytestmark = pytest.mark.skipif(not TSX.exists() or shutil.which("node") is None, reason="needs the TypeScript checkout (npm ci)")


@pytest.mark.parametrize("name,mods", [("openai_agents_agreement.py", ["agents"]), ("langchain_agreement.py", ["langchain", "langchain_mcp_adapters.client"])])
def test_the_agent_drafts_and_a_person_gets_the_link(name, mods, tmp_path):
    for m in mods:  # langchain-mcp-adapters fails to import beside mcp 2.x
        pytest.importorskip(m, exc_type=ImportError)
    env = {**{k: v for k, v in os.environ.items() if not k.startswith("VERNOT_")}, "HOME": str(tmp_path), "VERNOT_HOME": str(tmp_path), "VERNOT_CONFIG_DIR": str(tmp_path), "VERNOT_MCP": f"{TSX} {SERVER}"}
    r = subprocess.run([sys.executable, str(HERE / name)], cwd=tmp_path, env=env, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    link = re.search(r"https://dash\.vernot\.dev/account/#draft=([\w-]+)", r.stdout)
    assert link, r.stdout + r.stderr
    draft = json.loads(base64.urlsafe_b64decode(link[1] + "=" * (-len(link[1]) % 4)))
    assert draft["title"] == "Product photos" and draft["steps"][0]["price"] == "180.00" and draft["currency"] == "USD"
