# SPDX-License-Identifier: Apache-2.0
"""sign_tools and vernot_handler on a real LangGraph loop (scripted model, real tools, real signatures)."""
import json

import pytest
from langchain_core.callbacks import CallbackManager
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage
from langchain_core.tools import tool
from langgraph.prebuilt import ToolNode, create_react_agent
from vernot import create_identity, public_record

from langchain_vernot import VernotCallbackHandler, load_trail, sign_tools, verify_trail, vernot_handler


class ScriptedModel(GenericFakeChatModel):
    def bind_tools(self, tools, **kw):
        return self


@tool
def issue_refund(order_id: str, amount_cents: int) -> str:
    """Refund part of an order."""
    return f"refunded {amount_cents} cents on {order_id}"


@tool
def broken(x: int) -> str:
    """Always fails."""
    raise ValueError("no such order")


def agent(tools):
    msgs = iter([
        AIMessage(content="", tool_calls=[{"name": "issue_refund", "args": {"order_id": "A-1", "amount_cents": 1800}, "id": "c1"},
                                          {"name": "broken", "args": {"x": 1}, "id": "c2"}]),
        AIMessage(content="Refunded $18.00."),
    ])
    return create_react_agent(ScriptedModel(messages=msgs), ToolNode(tools, handle_tool_errors=True))


@pytest.fixture
def idt():
    return create_identity()


def test_handler_signs_calls_results_and_answer(tmp_path, idt):
    path = str(tmp_path / "t.jsonl")
    h = vernot_handler("refund-agent", identity=idt, path=path, api_key="")
    agent([issue_refund, broken]).invoke({"messages": [("user", "refund")]}, config={"callbacks": [h]})
    h.flush()
    recs = load_trail(path)
    rep = verify_trail(recs, [public_record(idt)])
    assert rep.ok, rep.problems
    kinds = [r["kind"] for r in recs]
    assert kinds.count("tool_call") == 2 and kinds.count("tool_result") == 2 and kinds[-1] == "agent_output"
    assert rep.unanswered_calls == []


def test_a_removed_record_is_detected(tmp_path, idt):
    path = tmp_path / "t.jsonl"
    h = vernot_handler("a", identity=idt, path=str(path), api_key="")
    agent([issue_refund, broken]).invoke({"messages": [("user", "refund")]}, config={"callbacks": [h]})
    h.flush()
    lines = path.read_text().splitlines()
    del lines[1]  # drop a signed record: the chain must break
    path.write_text("\n".join(lines) + "\n")
    assert not verify_trail(load_trail(str(path)), [public_record(idt)]).ok


def test_sign_tools_needs_no_run_config(tmp_path, idt):
    h = vernot_handler("a", identity=idt, api_key="")
    tools = sign_tools([issue_refund, broken], h)
    assert issue_refund.callbacks is None  # originals untouched
    agent(tools).invoke({"messages": [("user", "refund")]})
    kinds = [r["kind"] for r in h.trail.records]
    assert kinds.count("tool_call") == 2 and kinds.count("tool_result") == 2
    assert verify_trail(h.trail.records, [public_record(idt)]).ok


def test_sign_tools_is_idempotent_and_keeps_a_callback_manager(idt):
    h = vernot_handler("a", identity=idt, api_key="")
    once = sign_tools([issue_refund], h)
    assert sign_tools(once, h)[0] is once[0]
    mgr_tool = issue_refund.model_copy(update={"callbacks": CallbackManager([])})
    wrapped = sign_tools([mgr_tool], h)[0]
    assert h in wrapped.callbacks.handlers and mgr_tool.callbacks.handlers == []


def test_required_stamping_needs_a_key(idt):
    with pytest.raises(ValueError):
        vernot_handler("a", identity=idt, api_key="", stamp="required")


def test_cloud_key_registers_and_stamps(monkeypatch, tmp_path, idt):
    calls = []

    def fake_register(url, key, identity, agent_id, **kw):
        calls.append(("register", url, key, agent_id))
        return {"status": "registered"}

    monkeypatch.setattr("langchain_vernot._handler.register_agent_key", fake_register)
    h = vernot_handler("refund-agent", identity=idt, api_key="k_test", api_url="https://cloud.test")
    assert calls == [("register", "https://cloud.test", "k_test", "refund-agent")]
    assert h.trail.stamper is not None and h.trail.stamper.api_url == "https://cloud.test"
    h.trail.stamper.close(0)


def test_cloud_registration_failure_is_loud(monkeypatch, idt):
    monkeypatch.setattr("langchain_vernot._handler.register_agent_key",
                        lambda *a, **k: {"status": "failed", "error": "bad key"})
    with pytest.raises(RuntimeError, match="bad key"):
        vernot_handler("a", identity=idt, api_key="nope")


def test_handler_extends_the_sdk_handler():
    from vernot.langchain import VernotCallbackHandler as Sdk
    assert issubclass(VernotCallbackHandler, Sdk)
    json.dumps({"ok": True})


@pytest.mark.parametrize("mode", ["best_effort", "required"])
def test_vernot_handler_keeps_each_receipt_on_its_record(monkeypatch, tmp_path, mode):
    import langchain_vernot._handler as h
    from _trail_helpers import FakeStampService
    from vernot import Stamper

    svc = FakeStampService()
    monkeypatch.setattr(h, "register_agent_key", lambda *a, **k: {"status": "registered"})
    monkeypatch.setattr(h, "Stamper", lambda *a, **k: Stamper(*a, **k, post=svc))
    handler = vernot_handler("a", identity=create_identity(), api_key="test-key", stamp=mode)
    handler.trail.call("k", "t", {})
    handler.trail.result("k", "ok")
    handler.flush()
    assert [r["stamp"]["status"] for r in handler.trail.records] == ["stamped", "stamped"]
