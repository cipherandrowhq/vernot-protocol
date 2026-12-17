# SPDX-License-Identifier: Apache-2.0
"""VERNOT for agents hosted on Amazon Bedrock AgentCore Runtime (`bedrock-agentcore`): one signed trail per
AgentCore session, with the session id inside every signed record.

    from bedrock_agentcore.runtime import BedrockAgentCoreApp
    from strands import Agent
    from vernot.agentcore import VernotAgentCoreTrails

    app = BedrockAgentCoreApp()
    trails = VernotAgentCoreTrails(v, dir="/tmp/vernot", stamper=stamper)

    @app.entrypoint
    def invoke(payload, context):
        agent = Agent(model=model, tools=[quote], hooks=[trails.hooks(context)])
        return {"result": str(agent(payload["prompt"]))}

trails.hooks(context) is a vernot.strands.VernotStrandsHooks bound to the trail of context.session_id (the
X-Amzn-Bedrock-AgentCore-Runtime-Session-Id header; without a context it reads BedrockAgentCoreContext).
Every tool call and result carries vernot.agentcore_session_id in its signed metadata. Invocations of one session extend one
chain; with dir= each session's trail is the file agentcore-<session id>.jsonl, and a new process picks it up
with Trail.resume. A request with no session id gets a trail of its own. trails.trail(context) gives the bare
Trail for other frameworks (vernot.langchain, vernot.openai_agents, ...).

AgentCore keeps a session's files only while its microVM lives: copy or ship the trail file (or rely on stamped
receipts) if it has to outlive the session.
"""
from __future__ import annotations

import hashlib
import os
import re
import threading
from typing import TYPE_CHECKING, Any, Optional

from bedrock_agentcore.runtime.context import BedrockAgentCoreContext

from .sdk import Vernot
from .stamp import Stamper
from .trail import StampMode, Trail

if TYPE_CHECKING:
    from .strands import VernotStrandsHooks

__all__ = ["AGENTCORE_SESSION_META_KEY", "agentcore_session_id", "VernotAgentCoreTrails"]

AGENTCORE_SESSION_META_KEY = "vernot.agentcore_session_id"
_SAFE = re.compile(r"^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$")


def agentcore_session_id(context: Any = None) -> Optional[str]:
    """The AgentCore runtime session id of this request: context.session_id, else the request context var."""
    sid = getattr(context, "session_id", None) if context is not None else None
    return sid or BedrockAgentCoreContext.get_session_id() or None


class VernotAgentCoreTrails:
    """One Trail per AgentCore session, kept for the life of the process (and in dir=, if given)."""

    def __init__(self, v: Vernot, *, dir: Optional[str] = None, stamper: Optional[Stamper] = None,
                 stamp: StampMode = "best_effort", redactable: bool = False, allow_trace_ids_to_cloud: bool = False):
        self.v, self.dir, self.stamper, self.stamp = v, dir, stamper, stamp
        self.redactable, self.allow_trace_ids_to_cloud = redactable, allow_trace_ids_to_cloud
        self._trails: dict[str, Trail] = {}
        self._lock = threading.Lock()
        if dir:
            os.makedirs(dir, exist_ok=True)

    def path_for(self, session_id: str) -> Optional[str]:
        """The trail file of a session (None without dir). Unsafe ids are hashed."""
        if not self.dir:
            return None
        name = session_id if _SAFE.match(session_id) else hashlib.sha256(session_id.encode()).hexdigest()
        return os.path.join(self.dir, f"agentcore-{name}.jsonl")

    def _new(self, path: Optional[str]) -> Trail:
        kw: dict[str, Any] = {"stamper": self.stamper, "stamp": self.stamp, "redactable": self.redactable}
        if path and os.path.exists(path) and os.path.getsize(path) > 0:
            return Trail.resume(self.v, path, **kw)
        return Trail(self.v, path=path, **kw)

    def trail(self, context: Any = None) -> Trail:
        """The trail of this request's session."""
        sid = agentcore_session_id(context)
        if not sid:
            return self._new(None)
        with self._lock:
            t = self._trails.get(sid)
            if t is None:
                t = self._trails[sid] = self._new(self.path_for(sid))
            return t

    def meta(self, context: Any = None) -> dict[str, str]:
        """Signed metadata for this request: {vernot.agentcore_session_id: ...}, or {} with no session."""
        sid = agentcore_session_id(context)
        return {AGENTCORE_SESSION_META_KEY: sid} if sid else {}

    def hooks(self, context: Any = None, *, record_output: bool = True) -> "VernotStrandsHooks":
        """Strands hooks writing to this session's trail, with the session id in every tool record."""
        from .strands import VernotStrandsHooks  # strands is needed only here
        return VernotStrandsHooks(trail=self.trail(context), meta=self.meta(context), record_output=record_output,
                                  allow_trace_ids_to_cloud=self.allow_trace_ids_to_cloud)

    def close(self, session_id: str, *, seal: bool = False) -> Optional[Trail]:
        """Forgets a session's trail after waiting for its stamps; seal=True signs its closing record first."""
        with self._lock:
            t = self._trails.pop(session_id, None)
        if t is not None:
            if seal:
                t.seal()
            t.close()
        return t
