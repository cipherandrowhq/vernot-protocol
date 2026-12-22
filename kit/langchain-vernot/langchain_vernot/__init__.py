# SPDX-License-Identifier: Apache-2.0
"""VERNOT for LangChain: a tamper-evident, post-quantum signed record of every tool call and result.

    from langchain.agents import create_agent
    from langchain_vernot import VernotMiddleware
    from vernot import Vernot, create_identity

    mw = VernotMiddleware(Vernot(create_identity(), []), path="run-1.jsonl")
    agent = create_agent(model, tools, middleware=[mw])

Two entry points, same signed trail (verify it with `verify_trail`):
  VernotMiddleware        LangChain v1 agent middleware. Signs each call before the tool runs, so with
                          stamp="required" a call that could not be stamped never runs.
  VernotCallbackHandler   A callback handler for any runnable, chain or LangGraph graph.
"""
from ._handler import VernotCallbackHandler, sign_tools, vernot_handler
from vernot.stamp import Stamper
from vernot.trail import Trail, load_trail, verify_trail

from .middleware import VernotMiddleware

__version__ = "0.1.0"
__all__ = ["VernotMiddleware", "VernotCallbackHandler", "sign_tools", "vernot_handler", "Trail", "Stamper", "load_trail", "verify_trail", "__version__"]
