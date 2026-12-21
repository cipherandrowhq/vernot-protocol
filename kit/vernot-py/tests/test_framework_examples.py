# SPDX-License-Identifier: Apache-2.0
"""The framework examples run as shipped (scripted model, no network) and their trails verify."""
import os
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent.parent / "examples" / "frameworks"


@pytest.mark.parametrize("name,mod", [("langchain_agent.py", "langgraph"), ("openai_agents_agent.py", "agents"),
                                      ("crewai_agent.py", "crewai"), ("llamaindex_agent.py", "llama_index.core")])
def test_example_runs_and_trail_verifies(name, mod, tmp_path):
    pytest.importorskip(mod)
    env = {k: v for k, v in os.environ.items() if k != "VERNOT_API_KEY"}
    r = subprocess.run([sys.executable, str(HERE / name)], cwd=tmp_path, env=env, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    assert "ok=True" in r.stdout and "Refunded $18.00" in r.stdout
