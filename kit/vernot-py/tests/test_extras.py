# SPDX-License-Identifier: Apache-2.0
"""A missing optional extra names the pip command that installs it."""
import importlib
import sys

import pytest


def test_mcp_without_extra_says_how_to_install(monkeypatch):
    monkeypatch.setitem(sys.modules, "anyio", None)
    monkeypatch.delitem(sys.modules, "vernot.mcp", raising=False)
    with pytest.raises(ImportError, match=r'pip install "vernot\[mcp\]"'):
        importlib.import_module("vernot.mcp")
