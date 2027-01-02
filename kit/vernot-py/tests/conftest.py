"""Tests never ask the real VERNOT Cloud whether a grant was cancelled: to them it is unreachable. A receiver that names
no source must go on working then, so every older delegation test also checks that."""
import urllib.request

import pytest

_PATH = "https://api.vernot.dev/api/vernot/grant-revocations/"


@pytest.fixture(autouse=True)
def _no_grant_status_lookups(monkeypatch):
    real = urllib.request.urlopen

    def urlopen(req, *a, **k):
        if (req if isinstance(req, str) else req.full_url).startswith(_PATH):
            raise OSError("no network in tests")
        return real(req, *a, **k)
    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
