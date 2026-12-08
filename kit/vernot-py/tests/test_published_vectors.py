# SPDX-License-Identifier: Apache-2.0
"""Published vectors test-vectors/vernot-bqe5-stream.json: BQE suite 0x05 (spec 9.8) and signed A2A streaming (spec 6.5)."""
import base64
import json
from datetime import datetime
from pathlib import Path

import httpx
import pytest

from vernot import Vernot, create_identity, public_record
from vernot import bqe
from vernot.a2a import VernotA2ATransport
from vernot.verify import KeyRecord, ReplayGuard, StaticKeyResolver, VerifyOptions, verify_envelope, to_envelope

DOC = json.loads((Path(__file__).resolve().parents[3] / "test-vectors" / "vernot-bqe5-stream.json").read_text())
TS = int(datetime.fromisoformat(DOC["clock"].replace("Z", "+00:00")).timestamp() * 1000)
B = DOC["bqe5"]
S = DOC["streaming"]


def now():
    return TS


def b64(s):
    return base64.b64decode(s)


def _record(r):
    k = B["keys"]["sender"]
    return KeyRecord(k["key_id"], b64(k["public_key_b64"]), r["algorithm"], "vector-sender", "test",
                     "2026-01-01T00:00:00Z", None, None, r.get("formats"))


@pytest.mark.parametrize("case", B["cases"], ids=[c["description"] for c in B["cases"]])
def test_bqe5(case):
    opts = VerifyOptions(StaticKeyResolver([_record(case["record"])]), ReplayGuard(now=now), now=now,
                         xwing_keys=[bqe.XWingKey(bytes.fromhex(B["keys"]["recipient_xwing"]["seed_hex"]))])
    v = verify_envelope(to_envelope(b64(case["wire_b64"])), opts)
    if case["expect"] == "verified":
        assert v.reject_reason is None and v.verified
        assert {**v.msg, "signature": ""} == B["message"]
    else:
        assert not v.verified and v.reject_reason == case["expect"]


def test_xwing_public_key_matches():
    assert bqe.XWingKey(bytes.fromhex(B["keys"]["recipient_xwing"]["seed_hex"])).public_key == b64(B["keys"]["recipient_xwing"]["public_key_b64"])


def test_disclosure_key_opens_the_first_case():
    ok, m = bqe.verify_disclosure(b64(B["cases"][0]["wire_b64"]), b64(B["keys"]["sender"]["public_key_b64"]), b64(B["disclosure_key_b64"]))
    assert ok and m["content"] == B["message"]["content"]


STREAM_CASES = [(s, c) for s in S["streams"] for c in s["cases"]]


@pytest.mark.parametrize("stream,case", STREAM_CASES, ids=[f'{s["agent"]}: {c["description"]}' for s, c in STREAM_CASES])
async def test_stream(stream, case):
    keys = S["keys"]
    client = create_identity(seed=bytes.fromhex(keys["client"]["seed_hex"]))
    agent_key = keys[stream["agent"]]
    agent = create_identity(hybrid=agent_key["algorithm"] == "MLDSA44-Ed25519", seed=bytes.fromhex(agent_key["seed_hex"]))
    assert agent.key_id == agent_key["key_id"] and client.key_id == keys["client"]["key_id"]
    v = Vernot(client, [public_record(client), public_record(agent)], format=stream["format"], now=now)

    def reply(request):
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=case["sse"].encode())
    transport = VernotA2ATransport(v, to=agent.key_id, inner=httpx.MockTransport(reply))
    got = []
    async with httpx.AsyncClient(transport=transport) as http:
        async with http.stream("POST", "https://agent.example/a2a", json=S["request"]) as r:
            async for line in r.aiter_lines():
                if line.startswith("data:"):
                    j = json.loads(line[5:])
                    got.append(f'error:{j["error"]["data"]["vernot"]}' if "error" in j else "ok")
    assert got == case["expect"]
