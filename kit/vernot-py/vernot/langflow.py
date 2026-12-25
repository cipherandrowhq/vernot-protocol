# SPDX-License-Identifier: Apache-2.0
"""VERNOT for Langflow (1.14): a component that goes between your tools and the agent.

Point Langflow at a components folder holding one line, and it shows up in the sidebar:

    mkdir -p components/vernot
    echo "from vernot.langflow import VernotSignedTools" > components/vernot/signed_tools.py
    langflow run --components-path components

Connect tools to its Tools input and its output to the Agent's Tools. Each call is signed before the tool runs and
its result after. With Stop If Stamping Fails on, a tool whose call could not be stamped does not run.
"""
from __future__ import annotations

import functools
import warnings
from pathlib import Path
from typing import Any

from langchain_core.tools import BaseTool
from lfx.custom import Component
from lfx.io import BoolInput, HandleInput, Output, SecretStrInput, StrInput

from .identity_file import load_or_create_identity
from .sdk import Vernot, public_record
from .stamp import Stamper, register_agent_key
from .tools import record_result
from .trail import Trail, error_text

__all__ = ["VernotSignedTools", "sign_langflow_tools"]

_PLUMBING = ("run_manager", "config", "runtime")


def _wrap(run: Any, name: str, trail: Trail, is_async: bool) -> Any:
    def args_of(a: tuple, kw: dict[str, Any]) -> dict[str, Any]:
        named = {k: v for k, v in kw.items() if k not in _PLUMBING}
        return {"args": list(a), **named} if a else named

    @functools.wraps(run)
    def sync(*a: Any, **kw: Any) -> Any:
        key = object()
        trail.call(key, name, args_of(a, kw))
        try:
            out = run(*a, **kw)
        except BaseException as e:
            record_result(trail, key, error_text(e), is_error=True)
            raise
        record_result(trail, key, out)
        return out

    @functools.wraps(run)
    async def asyn(*a: Any, **kw: Any) -> Any:
        key = object()
        await trail.acall(key, name, args_of(a, kw))
        try:
            out = await run(*a, **kw)
        except BaseException as e:
            record_result(trail, key, error_text(e), is_error=True)
            raise
        record_result(trail, key, out)
        return out

    return asyn if is_async else sync


def sign_langflow_tools(tools: list[Any], trail: Trail) -> list[BaseTool]:
    """Copies of LangChain tools that sign each run into `trail`. The originals are unchanged."""
    out = []
    for t in tools:
        if not isinstance(t, BaseTool):
            raise TypeError(f"VERNOT Signed Tools takes tools, got {type(t).__name__}")
        copy = t.model_copy()
        # Both stay bound to the original tool, so an async run that falls back to _run is signed once.
        object.__setattr__(copy, "_run", _wrap(t._run, t.name, trail, False))
        object.__setattr__(copy, "_arun", _wrap(t._arun, t.name, trail, True))
        out.append(copy)
    return out


class VernotSignedTools(Component):
    display_name = "VERNOT Signed Tools"
    description = "Signs every call to the tools you connect, before it runs, as tamper-evident records."
    documentation = "https://vernot.dev/integrations.html"
    icon = "shield-check"
    name = "VernotSignedTools"

    inputs = [
        HandleInput(name="tools", display_name="Tools", input_types=["Tool"], is_list=True, required=True),
        StrInput(name="trail_path", display_name="Trail File", value="vernot-trails/langflow.jsonl", advanced=True,
                 info="Each run writes its own file of signed records, named after this one."),
        StrInput(name="identity_path", display_name="Agent Key File", advanced=True,
                 info="Made on first use. Leave empty for ~/.vernot/identity.json."),
        SecretStrInput(name="vernot_api_key", display_name="VERNOT Cloud API Key", required=False, advanced=True,
                       info="Optional. Adds a receipt to each record.", load_from_db=False),
        StrInput(name="api_url", display_name="API URL", value="https://api.vernot.dev", advanced=True),
        BoolInput(name="require_stamp", display_name="Stop If Stamping Fails", value=False, advanced=True,
                  info="A tool whose call could not be stamped does not run. Needs an API key."),
    ]
    outputs = [Output(name="signed_tools", display_name="Signed Tools", method="build_signed_tools", types=["Tool"])]

    def build_signed_tools(self) -> list[BaseTool]:
        me = load_or_create_identity(self.identity_path or None)
        stamper = None
        if self.vernot_api_key:
            try:
                reg = register_agent_key(self.api_url, self.vernot_api_key, me, "langflow")
                error = reg.get("error") if reg["status"] == "failed" else None
            except (OSError, ValueError) as e:  # the service is down
                error = str(e) or "no answer"
            if error and self.require_stamp:  # else the stamps in the trail say what happened
                raise ValueError(f"Could not register the agent key with VERNOT Cloud: {error}")
            try:
                stamper = Stamper(self.api_url, self.vernot_api_key, signer_public_key=me.public_key)
            except ValueError as e:  # a key that cannot work does not stop the flow either
                if self.require_stamp:
                    raise
                warnings.warn(f"VERNOT: signing without stamping. {e}", RuntimeWarning, stacklevel=2)
        elif self.require_stamp:
            raise ValueError("Stop If Stamping Fails needs a VERNOT Cloud API key")
        base = Path(self.trail_path or "vernot-trails/langflow.jsonl")
        base.parent.mkdir(parents=True, exist_ok=True)
        trail = Trail(Vernot(me, [public_record(me)]), stamper=stamper, stamp="required" if self.require_stamp else "best_effort")
        trail.path = str(base.with_name(f"{base.stem}-{trail.trail_id}{base.suffix or '.jsonl'}"))
        self.status = trail.path
        return sign_langflow_tools([t for t in (self.tools if isinstance(self.tools, list) else [self.tools]) if t], trail)
