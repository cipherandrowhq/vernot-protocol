# SPDX-License-Identifier: Apache-2.0
"""The name this SDK sends with its web requests. Python's own default ("Python-urllib/3.x") is refused by some
bot filters, Cloudflare's included, before the request reaches the service."""


def with_user_agent(headers: dict, note: str = "") -> dict:
    """A copy of headers that names the SDK, unless the caller already set a User-Agent. `note`: a word after the version."""
    if any(k.lower() == "user-agent" for k in headers):
        return dict(headers)
    from . import __version__
    return {**headers, "User-Agent": f"vernot-python/{__version__}{note}"}
