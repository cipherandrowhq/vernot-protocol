# SPDX-License-Identifier: Apache-2.0
"""Stamp scope on a Twilio call. Mirrors kit/vernot-twilio/test/stamp.spec.ts."""
import json
import re
import hashlib
import io

import pytest

from vernot import create_identity, public_record
from vernot.record import verify_record
from vernot.stamp import Stamper
from vernot.twilio import VernotLine
from _trail_helpers import FakeStampService

SETUP = {"type": "setup", "callSid": "CA0123456789abcdef0123456789abcdef", "direction": "inbound", "from": "+14155550123", "to": "+14155550000"}
AUDIO = bytes(i % 251 for i in range(70_000))
STATUS = {"CallSid": SETUP["callSid"], "RecordingSid": "RE0123456789abcdef0123456789abcdef", "RecordingStatus": "completed",
          "RecordingUrl": "https://api.twilio.com/2010-04-01/Accounts/AC1/Recordings/RE0123456789abcdef0123456789abcdef", "RecordingDuration": "12"}


def make(scope=None, **kw):
    agent, svc = create_identity(), FakeStampService()
    stamper = Stamper("https://api.test", "test-key", signer_public_key=agent.public_key, mode="inline", post=svc)
    return VernotLine(agent, create_identity(), stamper=stamper, stamp_scope=scope, **kw), agent, svc


def test_default_scope_has_no_bundle_and_stamps_only_the_trail():
    line, _, svc = make()
    call = line.call(SETUP)
    call.relay({"type": "prompt", "voicePrompt": "What is the fee?", "last": True})
    call.say("agent", "There is no fee.")
    call.tool("lookup", lambda p: 1)({})
    closed = call.close()
    assert closed.record is None
    assert len(svc.wires) == len(call.trail.records)


def test_conversation_bundle_verifies_and_an_edited_turn_fails():
    line, agent, svc = make("conversation")
    call = line.call(SETUP)
    call.relay({"type": "setup", "callSid": SETUP["callSid"]})
    call.relay({"type": "prompt", "voicePrompt": "Is there a setup fee?", "last": True})
    call.relay({"type": "prompt", "voicePrompt": "Is there a", "last": False})
    call.relay({"type": "dtmf", "digit": "1"})
    call.say("agent", "No, there is no setup fee.")
    n = len(call.trail.records)
    rec = call.close().record
    assert rec.error is None
    assert rec.bundle["manifest"]["subject"] == SETUP["callSid"]
    assert [i["kind"] for i in rec.bundle["manifest"]["items"]] == ["message", "message", "transcript"]
    assert re.fullmatch(r"Caller: Is there a setup fee\?\nAgent: No, there is no setup fee\.\nsalt:[0-9a-f]{32}", rec.files[f"{SETUP['callSid']}-transcript.txt"])
    assert len(svc.wires) >= n + 1
    assert verify_record(rec.bundle, rec.files, [public_record(agent)]).ok
    name = f"{SETUP['callSid']}-turn-002-agent.json"
    edited = {**rec.files, name: rec.files[name].replace("no setup fee", "a $50 setup fee")}
    assert not verify_record(rec.bundle, edited, [public_record(agent)]).ok
    assert "setup fee" not in str(rec.bundle)  # hashes and names only


def test_explicit_transcript_replaces_joined_turns():
    line, _, _ = make("conversation")
    call = line.call(SETUP)
    call.say("caller", "hello")
    call.transcript("[00:01] Caller: hello")
    assert re.fullmatch(r"\[00:01\] Caller: hello\nsalt:[0-9a-f]{32}", call.close().record.files[f"{SETUP['callSid']}-transcript.txt"])




class _Ctx(io.BytesIO):
    status = 200
    def __enter__(self): return self
    def __exit__(self, *a): return False


def ctx_opener(seen):
    def open_(req, timeout=None):
        seen["url"], seen["auth"] = req.full_url, req.get_header("Authorization")
        return _Ctx(AUDIO)
    return open_


def test_recording_everything_hashes_the_download_and_stamps_one_bundle():
    line, agent, svc = make("everything")
    seen = {}
    r = line.recording(STATUS, "AC1", "tok", unsafe_skip_verify=True, opener=ctx_opener(seen))
    assert seen["url"] == STATUS["RecordingUrl"] + ".wav"
    assert seen["auth"] == "Basic QUMxOnRvaw=="
    item = r.bundle["manifest"]["items"][0]
    assert item["sha256"] == hashlib.sha256(AUDIO).hexdigest() and item["size"] == len(AUDIO) and item["kind"] == "recording"
    assert r.bundle["manifest"]["context"]["duration_s"] == 12
    assert len(svc.wires) == 1
    assert verify_record(r.bundle, {item["name"]: AUDIO}, [public_record(agent)]).ok


def test_recording_skips_outside_scope_or_status_and_refuses_non_twilio_url():
    line, _, _ = make("conversation")
    assert line.recording(STATUS, "AC1", "t", unsafe_skip_verify=True, opener=ctx_opener({})) is None
    line, _, _ = make("everything")
    assert line.recording({**STATUS, "RecordingStatus": "in-progress"}, "AC1", "t", unsafe_skip_verify=True, opener=ctx_opener({})) is None
    for bad in ("https://evil.example/x", "https://api.twilio.com.evil.example/x"):
        with pytest.raises(TypeError, match="twilio.com"):
            line.recording({**STATUS, "RecordingUrl": bad}, "AC1", "t", unsafe_skip_verify=True, opener=ctx_opener({}))


def test_each_turn_has_its_own_salt():
    line, _, _ = make("conversation")
    call = line.call(SETUP) if hasattr(line, "call") else None
    call.say("caller", "yes")
    call.say("caller", "yes")
    rec = call.close().record
    a, b = [i for i in rec.bundle["manifest"]["items"] if i["kind"] == "message"]
    assert a["sha256"] != b["sha256"]
    assert re.fullmatch(r"[0-9a-f]{32}", json.loads(rec.files[f"{SETUP['callSid']}-turn-001-caller.json"])["salt"])
