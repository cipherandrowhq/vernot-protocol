# SPDX-License-Identifier: Apache-2.0
"""A2A wrapper behaviour the TypeScript wrappers already had: signed task reads, the signer headers,
batch refusal, delegation checks and A2A 0.3 role names."""
import json

import httpx
import pytest

from vernot import Vernot, create_identity, public_record
from vernot.a2a import SIGNER_HEADERS, VernotA2AMiddleware, VernotA2ATransport
from vernot.bindings import ERROR_CODE, META_KEY, a2a_message_to_vernot, bind_a2a_message
from vernot.delegation import DelegationPolicy, issue_grant

URL = "http://agent.test/"


class Agent:
    """A raw ASGI A2A 1.0 agent: answers sends with a task, serves it to GetTask, records request headers."""

    def __init__(self):
        self.tasks, self.headers, self.n = {}, [], 0

    async def __call__(self, scope, receive, send):
        body = b""
        while True:
            ev = await receive()
            body += ev.get("body", b"")
            if not ev.get("more_body"):
                break
        self.headers.append({k.decode(): v.decode() for k, v in scope["headers"]})
        req = json.loads(body)
        if req["method"] == "SendMessage":
            self.n += 1
            tid = f"task-{self.n}"
            task = {"id": tid, "contextId": "c1", "status": {"state": "TASK_STATE_COMPLETED", "message": {
                "messageId": f"st-{tid}", "role": "ROLE_AGENT", "parts": [{"text": "done"}], "taskId": tid, "contextId": "c1"}},
                "artifacts": [{"artifactId": "a1", "parts": [{"text": "CHI-DAL $2.15/mi"}]}]}
            self.tasks[tid] = task
            result = {"task": task}
        elif req["method"] == "GetTask":
            result = self.tasks[req["params"]["id"]]
        else:
            result = {"ok": True}
        data = json.dumps({"jsonrpc": "2.0", "id": req.get("id"), "result": result}).encode()
        await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"application/json")]})
        await send({"type": "http.response.body", "body": data})


class Edit(httpx.AsyncBaseTransport):
    def __init__(self, inner, edit):
        self.inner, self.edit = inner, edit

    async def handle_async_request(self, request):
        res = await self.inner.handle_async_request(request)
        raw = (await res.aread()).decode()
        method = json.loads(request.content).get("method")
        return httpx.Response(res.status_code, headers={"content-type": "application/json"}, content=self.edit(method, raw).encode())


def setup(policy=None, client_grants=None, edit=None):
    c, s, person = create_identity(), create_identity(), create_identity()
    peers = [public_record(c, "client", "acme"), public_record(person)]
    agent = Agent()
    app = VernotA2AMiddleware(agent, Vernot(s, peers), check_delegation=policy)
    inner = httpx.ASGITransport(app=app)
    if edit:
        inner = Edit(inner, edit)
    cv = Vernot(c, [public_record(s)], delegation=client_grants)
    return c, s, person, agent, httpx.AsyncClient(transport=VernotA2ATransport(cv, to=s.key_id, inner=inner))


def rpc(i, method, params):
    return {"jsonrpc": "2.0", "id": i, "method": method, "params": params}


def send_msg(mid="m1"):
    return {"message": {"messageId": mid, "role": "ROLE_USER", "parts": [{"text": "CHI-DAL"}]}}


def is_refusal(body, reason):
    return body.get("error", {}).get("code") == ERROR_CODE and body["error"]["data"]["vernot"] == reason


async def test_task_read_is_signed_and_checked():
    c, s, _, agent, http = setup()
    async with http:
        sent = (await http.post(URL, json=rpc(1, "SendMessage", send_msg()))).json()
        tid = sent["result"]["task"]["id"]
        got = (await http.post(URL, json=rpc(2, "GetTask", {"id": tid}))).json()
    assert "error" not in got, got
    m = got["result"]["status"]["message"]
    assert META_KEY in m["metadata"] and META_KEY in got["result"]["artifacts"][0]["metadata"]
    assert m["parts"][0]["text"] == "done"


async def test_edited_task_read_is_refused():
    _, _, _, _, http = setup(edit=lambda method, raw: raw.replace("$2.15", "$1.15") if method == "GetTask" else raw)
    async with http:
        tid = (await http.post(URL, json=rpc(1, "SendMessage", send_msg()))).json()["result"]["task"]["id"]
        got = (await http.post(URL, json=rpc(2, "GetTask", {"id": tid}))).json()
    assert is_refusal(got, "binding_mismatch")


async def test_unsigned_task_read_is_refused():
    def strip(method, raw):
        if method != "GetTask":
            return raw
        j = json.loads(raw)
        j["result"]["status"]["message"]["metadata"].pop(META_KEY)
        return json.dumps(j)
    _, _, _, _, http = setup(edit=strip)
    async with http:
        tid = (await http.post(URL, json=rpc(1, "SendMessage", send_msg()))).json()["result"]["task"]["id"]
        got = (await http.post(URL, json=rpc(2, "GetTask", {"id": tid}))).json()
    assert is_refusal(got, "signature_required")


async def test_agent_gets_the_verified_signer_and_never_a_callers_copy():
    c, _, _, agent, http = setup()
    async with http:
        await http.post(URL, json=rpc(1, "SendMessage", send_msg()), headers={SIGNER_HEADERS["keyId"]: "forged"})
        await http.post(URL, json=rpc(2, "other/method", {}), headers={SIGNER_HEADERS["keyId"]: "forged", SIGNER_HEADERS["owner"]: "x"})
    assert agent.headers[0][SIGNER_HEADERS["keyId"]] == c.key_id
    assert agent.headers[0][SIGNER_HEADERS["agentId"]] == "client" and agent.headers[0][SIGNER_HEADERS["owner"]] == "acme"
    assert SIGNER_HEADERS["keyId"] not in agent.headers[1] and SIGNER_HEADERS["owner"] not in agent.headers[1]


async def test_send_inside_a_batch_is_refused():
    _, s, _, agent, _ = setup()
    app = VernotA2AMiddleware(agent, Vernot(s, []))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app)) as raw:
        res = (await raw.post(URL, json=[rpc(1, "SendMessage", send_msg())])).json()
    assert is_refusal(res, "signature_required") and agent.headers == []


@pytest.mark.parametrize("granted", [True, False])
async def test_delegation_policy(granted):
    c, s, person = create_identity(), create_identity(), create_identity()
    grants = [issue_grant(person, c.key_id, ["a2a:task_request"])] if granted else None
    agent = Agent()
    app = VernotA2AMiddleware(agent, Vernot(s, [public_record(c), public_record(person)]),
                              check_delegation=DelegationPolicy(trusted_roots=[person.key_id]))
    cv = Vernot(c, [public_record(s)], delegation=grants)
    async with httpx.AsyncClient(transport=VernotA2ATransport(cv, to=s.key_id, inner=httpx.ASGITransport(app=app))) as http:
        res = (await http.post(URL, json=rpc(1, "SendMessage", send_msg()))).json()
    if granted:
        assert res["result"]["task"]["status"]["state"] == "TASK_STATE_COMPLETED"
    else:
        assert is_refusal(res, "delegation_required") and agent.headers == []


def test_a2a_03_role_names_sign_as_10_roles():
    m03 = {"messageId": "m1", "role": "user", "parts": [{"text": "hi"}]}
    m10 = {**m03, "role": "ROLE_USER"}
    a, b = a2a_message_to_vernot(m03, "2026-12-10T00:00:00.000Z"), a2a_message_to_vernot(m10, "2026-12-10T00:00:00.000Z")
    assert a == b
    assert bind_a2a_message(m03, a)[0]


def test_message_signed_again_binds_by_its_signed_message_id():
    m = {"messageId": "st-1", "role": "ROLE_AGENT", "parts": [{"text": "done"}], "taskId": "t1"}
    vm = a2a_message_to_vernot(m, "2026-12-10T00:00:00.000Z", "m1", vernot_id="msg_fresh")
    assert vm["id"] == "msg_fresh" and vm["metadata"]["a2a_message_id"] == "st-1"
    assert bind_a2a_message(m, vm, "m1", None, "k", ["k"])[0]
    assert not bind_a2a_message({**m, "messageId": "st-2"}, vm, "m1", None, "k", ["k"])[0]
