# SPDX-License-Identifier: Apache-2.0
"""The agents that `npx @vernotprotocol/mcp setup` registered on this computer, so `vernot stamp` can sign as one of them.
Same folders, order and words as the TypeScript command (kit/vernot-sdk/bin/agent.ts)."""
from __future__ import annotations

import hashlib
import json
import os
import re
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable, Optional
from urllib.parse import urlsplit

from ._http import with_user_agent
from .owner import _NoRedirect

CLOUD = "https://api.vernot.dev"
_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}")
_KEY_ID = re.compile(r"[0-9a-f]{64}")


@dataclass(frozen=True)
class SetupAgent:
    name: str
    key_id: str
    owner: str
    live: bool
    file: str

    @property
    def label(self) -> str:
        return f"{'live' if self.live else 'test'}/{self.name}"


def home_dir(env: Any) -> str:
    return env.get("VERNOT_HOME") or os.path.join(os.path.expanduser("~"), ".vernot")


def _base(env: Any) -> str:
    """The server's address as `new URL(...).href` writes it, with no slash at the end."""
    u = urlsplit(env.get("VERNOT_API_URL") or CLOUD)
    host = u.hostname or ""
    host = f"[{host}]" if ":" in host else host
    port = "" if u.port in (None, {"http": 80, "https": 443}.get(u.scheme)) else f":{u.port}"
    return f"{u.scheme}://{host}{port}{u.path}".rstrip("/")


def _place(env: Any, root: str) -> str:
    """Keys belong to the server they were made for: any other address has folders of its own."""
    b = _base(env)
    return root if b == CLOUD else os.path.join(root, "other-servers", hashlib.sha256(b.encode()).hexdigest()[:16])


def setup_agents(env: Any) -> "list[SetupAgent]":
    """Every agent set up here for this server, each with the key it has now."""
    try:
        root = _place(env, home_dir(env))
    except ValueError:
        return []
    found: "list[tuple[SetupAgent, Any]]" = []
    for mode in ("sandbox", "live"):
        folder = os.path.join(root, "agents", mode)
        try:
            names = sorted(f for f in os.listdir(folder) if f.endswith(".registered"))
        except OSError:
            continue
        for f in names:
            try:
                with open(os.path.join(folder, f), encoding="utf-8") as h:
                    m = json.load(h)
                if not _NAME.fullmatch(str(m.get("agent_id"))) or not _KEY_ID.fullmatch(str(m.get("key_id"))):
                    continue
            except (OSError, ValueError, AttributeError):
                continue
            file = os.path.join(folder, f[: -len(".registered")] + ".json")
            found.append((SetupAgent(str(m["agent_id"]), str(m["key_id"]), str(m.get("owner")), mode == "live", file), m.get("before")))
    replaced = {b for _, b in found}
    return [a for a, _ in found if a.key_id not in replaced]


def _list(agents: "list[SetupAgent]") -> str:
    return ", ".join(a.label for a in agents[:20])


def pick_agent(agents: "list[SetupAgent]", name: Optional[str], key: Optional[str]) -> "SetupAgent | str":
    """The one agent meant: by name, or the only one there is. Otherwise the reason, which is never a guess."""
    want = "test/" + name[len("sandbox/"):] if name is not None and name.startswith("sandbox/") else name
    named = agents if name is None else [a for a in agents if a.name == name or a.label == want]
    if not named:
        return f"no agent called {name} was set up on this computer." + (
            f" Set up here: {_list(agents)}" if agents else " To set one up: npx @vernotprotocol/mcp setup")
    # An API key given in the environment belongs to one side, and so does every agent.
    side = False if (key or "").startswith("vn_test_") else True if (key or "").startswith("vn_live_") else None
    fit = named if side is None else [a for a in named if a.live == side]
    if not fit:
        who = f"{named[0].label} is" if len(named) == 1 else "these agents are"
        return f"VERNOT_API_KEY is a {'Live' if side else 'Test'} key, and {who} on {'Test' if side else 'Live'}. Use a key of the same side"
    return fit[0] if len(fit) == 1 else f"more than one agent is set up here, so nothing was sent. Add --agent and one of these: {_list(fit)}"


def agent_identity(a: SetupAgent) -> Any:
    """The agent's own key. A missing file is never made anew: nobody registered that key."""
    from .identity_file import load_or_create_identity
    if not os.path.exists(a.file) or os.path.getsize(a.file) == 0:
        raise ValueError(f"the key file of {a.label} is gone ({a.file}). Put it back, or set up a new agent")
    me = load_or_create_identity(a.file)
    if me.key_id != a.key_id:
        raise ValueError(f"{a.file} does not hold the key registered for {a.label}")
    return me


def _get(url: str, headers: "dict[str, str]") -> "tuple[int, bytes]":
    """Follows no redirect: the request carries an API key."""
    req = urllib.request.Request(url, headers=with_user_agent(headers), method="GET")
    try:
        with urllib.request.build_opener(_NoRedirect).open(req, timeout=15) as res:
            return res.status, res.read(1_000_000)
    except urllib.error.HTTPError as x:
        return x.code, b""


def agent_api_key(a: SetupAgent, env: Any, user_dir: str, project_dir: str,
                  fetch: "Callable[[str, dict[str, str]], tuple[int, bytes]] | None" = None) -> "tuple[str, str] | None":
    """A saved API key of the agent's own account and side, and its file. The server says whose a key is, so a stamp
    never lands on another account."""
    base, folder, kind = _base(env), _place(env, user_dir), "vn_live_" if a.live else "vn_test_"
    try:
        names = sorted(f for f in os.listdir(folder) if re.fullmatch(r"api-key(-[\w-]+)?", f, re.ASCII))
    except OSError:
        names = []
    files = [os.path.join(folder, f) for f in sorted(names, key=lambda f: not f.endswith(f"-{a.owner}"))]
    if base == CLOUD:
        files.append(os.path.join(project_dir, ".vernot", "api-key"))
    for file in files:
        try:
            with open(file, encoding="utf-8") as h:
                key = h.read().strip()
        except (OSError, UnicodeDecodeError):
            continue
        if not key.startswith(kind) or not re.fullmatch(r"[\w-]+", key, re.ASCII):
            continue
        status, raw = (fetch or _get)(f"{base}/v1/account/usage", {"X-API-Key": key})
        try:
            body = json.loads(raw)
        except ValueError:
            body = None
        if 200 <= status < 300 and isinstance(body, dict) and body.get("company_id") == a.owner:
            return key, file
    return None
