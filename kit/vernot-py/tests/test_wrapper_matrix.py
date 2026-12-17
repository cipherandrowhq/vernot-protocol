# SPDX-License-Identifier: Apache-2.0
"""Every Python wrapper with every key type, and delegation grants from every key type.
Wrappers: SDK (binary, json), MCP (real SDK), A2A (real a2a-sdk, send and stream).
Key types: ML-DSA-44, composite, ML-DSA-65, ML-DSA-87, SLH-DSA-SHAKE-128f. Add a row when one is added."""
import itertools

import pytest

from vernot import Vernot, create_identity, public_record
from vernot.delegation import check_message_delegation, issue_grant
from vernot.verify import StaticKeyResolver

KINDS = ["ML-DSA-44", "composite", "ML-DSA-65", "ML-DSA-87", "SLH-DSA-SHAKE-128f"]
PAIRS = list(itertools.product(KINDS, KINDS))


def make(kind):
    return create_identity(hybrid=True) if kind == "composite" else create_identity(alg=kind)


def msg(i):
    from datetime import datetime, timezone
    ts = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    return {"id": f"req_{i:012x}", "type": "tool_call", "content": "{}", "confidence": None, "metadata": {}, "timestamp": ts, "signature": ""}


@pytest.mark.parametrize("client,server", PAIRS)
def test_sdk_both_ways(client, server):
    c, s = make(client), make(server)
    peers = [public_record(c), public_record(s)]
    for n, fmt in enumerate(("binary", "json")):
        assert Vernot(s, peers).verify(Vernot(c, peers, format=fmt).sign(msg(2 * n), s.key_id), any_sender=True).verified
        assert Vernot(c, peers).verify(Vernot(s, peers, format=fmt).sign(msg(2 * n + 1), c.key_id), any_sender=True).verified


@pytest.mark.parametrize("client,server", PAIRS)
async def test_mcp(client, server):
    from test_mcp import run
    c, s = make(client), make(server)
    peers = [public_record(c), public_record(s)]
    (kind, res), calls = await run(Vernot(c, peers), Vernot(s, peers), s.key_id)
    assert kind == "ok", res
    assert calls == [("CHI-DAL", 100)]


@pytest.mark.parametrize("client,server", PAIRS)
@pytest.mark.parametrize("streaming", [False, True])
async def test_a2a(client, server, streaming):
    pytest.importorskip("a2a")
    import httpx
    from starlette.applications import Starlette
    from a2a.client import ClientConfig, ClientFactory
    from a2a.helpers.proto_helpers import new_text_message
    from a2a.server.request_handlers import DefaultRequestHandler
    from a2a.server.routes import create_jsonrpc_routes
    from a2a.server.tasks import InMemoryTaskStore
    from a2a.types import Role, SendMessageRequest
    from test_a2a_sdk import CARD, Rates
    from vernot.a2a import VernotA2AMiddleware, VernotA2ATransport

    c, s = make(client), make(server)
    cv, sv = Vernot(c, [public_record(s)]), Vernot(s, [public_record(c)])
    seen = []
    app = VernotA2AMiddleware(Starlette(routes=create_jsonrpc_routes(DefaultRequestHandler(Rates(seen), InMemoryTaskStore(), CARD), "/")), sv)
    http = httpx.AsyncClient(transport=VernotA2ATransport(cv, to=s.key_id, inner=httpx.ASGITransport(app=app)))
    events = [ev async for ev in ClientFactory(ClientConfig(httpx_client=http, streaming=streaming)).create(CARD)
              .send_message(SendMessageRequest(message=new_text_message("CHI-DAL", role=Role.ROLE_USER)))]
    await http.aclose()
    assert seen == ["CHI-DAL"] and events


@pytest.mark.parametrize("client,issuer", PAIRS)
@pytest.mark.parametrize("fmt", ["binary", "json"])
def test_delegation(client, issuer, fmt):
    jane, bot, bank = make(issuer), make(client), create_identity()
    recs = [public_record(jane, "jane", "acme"), public_record(bot, "bot", "acme"), public_record(bank, "bank", "bank")]
    g = issue_grant(jane, bot.key_id, ["mcp:tool:transfer_funds"], [{"type": "max", "field": "/amount", "value": 1000}])
    r = Vernot(bank, recs).verify(Vernot(bot, recs, format=fmt, delegation=[g]).sign(msg(7), bank.key_id), any_sender=True)
    assert r.verified

    def act(amount):
        return {"action": "mcp:tool:transfer_funds", "args": {"amount": amount}, "recipient": bank.key_id}
    res = StaticKeyResolver(recs)
    assert check_message_delegation(r.msg, r.key_id, act(999), res, [jane.key_id], required=True)["ok"]
    assert check_message_delegation(r.msg, r.key_id, act(1001), res, [jane.key_id])["reason"] == "delegation_caveat"
