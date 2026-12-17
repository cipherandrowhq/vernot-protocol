# SPDX-License-Identifier: Apache-2.0
"""VernotAgentCoreTrails inside a real BedrockAgentCoreApp, called in process through Starlette's TestClient
(POST /invocations with the AgentCore session header). A scripted Strands model; no AWS calls, no deploy."""
import json

import pytest

pytest.importorskip("bedrock_agentcore")
pytest.importorskip("strands")
from starlette.testclient import TestClient  # noqa: E402

from bedrock_agentcore.runtime import BedrockAgentCoreApp  # noqa: E402
from bedrock_agentcore.runtime.models import SESSION_HEADER  # noqa: E402
from strands import Agent  # noqa: E402

from vernot import Vernot  # noqa: E402
from vernot.agentcore import AGENTCORE_SESSION_META_KEY, VernotAgentCoreTrails, agentcore_session_id  # noqa: E402
from vernot.trail import _decode, load_trail, verify_trail  # noqa: E402

from _framework_helpers import ME, PEERS, by_kind  # noqa: E402
from test_strands import Scripted, quote  # noqa: E402

SESSION_A = "sess-a-0123456789abcdef0123456789abcdef"
SESSION_B = "sess-b-0123456789abcdef0123456789abcdef"


def make_app(trails, seen):
    app = BedrockAgentCoreApp()

    @app.entrypoint
    def invoke(payload, context):
        seen.append(agentcore_session_id(context))
        model = Scripted([[(payload["id"], "quote", {"lane": payload["lane"], "miles": 100})], "quoted"])
        agent = Agent(model=model, tools=[quote], hooks=[trails.hooks(context)], callback_handler=None)
        return {"result": str(agent(f"quote {payload['lane']}")).strip()}

    return app


def post(client, session, lane, use_id):
    headers = {SESSION_HEADER: session} if session else {}
    r = client.post("/invocations", json={"lane": lane, "id": use_id}, headers=headers)
    assert r.status_code == 200, r.text
    assert r.json() == {"result": "quoted"}


def meta(rec):
    return _decode(rec, Vernot(ME, PEERS, format="json"))["metadata"]


def test_one_trail_per_session_with_the_session_id_signed(tmp_path):
    seen = []
    trails = VernotAgentCoreTrails(Vernot(ME, PEERS, format="json"), dir=str(tmp_path))
    with TestClient(make_app(trails, seen)) as client:
        post(client, SESSION_A, "CHI-DAL", "tu_1")
        post(client, SESSION_B, "LAX-PHX", "tu_2")
        post(client, SESSION_A, "ATL-MIA", "tu_3")
    assert seen == [SESSION_A, SESSION_B, SESSION_A]

    a = load_trail(trails.path_for(SESSION_A))
    b = load_trail(trails.path_for(SESSION_B))
    assert [r["kind"] for r in a] == ["tool_call", "tool_result", "agent_output"] * 2
    assert [r["kind"] for r in b] == ["tool_call", "tool_result", "agent_output"]
    assert len({r["trail"] for r in a}) == 1 and a[0]["trail"] != b[0]["trail"]
    for recs, sid in ((a, SESSION_A), (b, SESSION_B)):
        rep = verify_trail(recs, PEERS)
        assert rep.ok and rep.unanswered_calls == [], rep.problems
        assert all(meta(r)[AGENTCORE_SESSION_META_KEY] == sid for r in recs if r["kind"] != "agent_output")
    assert [c["arguments"]["lane"] for c in by_kind(a)["tool_call"]] == ["CHI-DAL", "ATL-MIA"]
    assert [meta(r)["vernot.tool_use_id"] for r in a if r["kind"] == "tool_call"] == ["tu_1", "tu_3"]


def test_a_new_process_resumes_the_session_trail(tmp_path):
    v = Vernot(ME, PEERS, format="json")
    with TestClient(make_app(VernotAgentCoreTrails(v, dir=str(tmp_path)), [])) as client:
        post(client, SESSION_A, "CHI-DAL", "tu_1")
    trails = VernotAgentCoreTrails(v, dir=str(tmp_path))  # a restart: nothing in memory
    with TestClient(make_app(trails, [])) as client:
        post(client, SESSION_A, "ATL-MIA", "tu_2")
    recs = load_trail(trails.path_for(SESSION_A))
    assert [r["seq"] for r in recs] == list(range(6)) and len({r["trail"] for r in recs}) == 1
    assert verify_trail(recs, PEERS).ok


def test_no_session_header_gets_its_own_trail(tmp_path):
    seen, trails = [], VernotAgentCoreTrails(Vernot(ME, PEERS, format="json"), dir=str(tmp_path))
    with TestClient(make_app(trails, seen)) as client:
        post(client, None, "CHI-DAL", "tu_1")
    assert seen == [None] and list(tmp_path.iterdir()) == []


def test_unsafe_session_ids_are_hashed_into_the_file_name(tmp_path):
    trails = VernotAgentCoreTrails(Vernot(ME, PEERS), dir=str(tmp_path))
    p = trails.path_for("../../etc/passwd")
    assert p.startswith(str(tmp_path)) and "/" not in p[len(str(tmp_path)) + 1:] and ".." not in p
    assert json.dumps(trails.meta(type("C", (), {"session_id": "s1"})())) == json.dumps({AGENTCORE_SESSION_META_KEY: "s1"})
