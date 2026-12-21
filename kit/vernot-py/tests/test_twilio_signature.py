# SPDX-License-Identifier: Apache-2.0
"""Twilio request signature, and the recording status callback failing closed without it."""
import base64
import hashlib
import hmac

import pytest

from vernot import create_identity
from vernot.stamp import Stamper
from vernot.twilio import VernotLine, recording_callback, TwilioSignatureError, twilio_signature, verify_twilio_signature
from vernot.twilio_stamp import stamp_recording
from _trail_helpers import FakeStampService
from _voice_sim import FakeNet, ACCT, callback, ok

# Twilio's documented example (twilio.com/docs/usage/security#validating-requests).
DOC_URL = "https://mycompany.com/myapp.php?foo=1&bar=2"
DOC_PARAMS = {"CallSid": "CA1234567890ABCDE", "Caller": "+14158675310", "Digits": "1234", "From": "+14158675310", "To": "+18005551212"}
DOC_SIG = "GvWf1cFY/Q7PnoempGyD5oXAezc="
URL = "https://hooks.example/twilio/recording"


def make(scope="everything"):
    agent, svc = create_identity(), FakeStampService()
    stamper = Stamper("https://api.test", "test-key", signer_public_key=agent.public_key, mode="inline", post=svc)
    return VernotLine(agent, create_identity(), stamper=stamper, stamp_scope=scope), agent, svc


def test_documented_vector():
    assert twilio_signature("12345", DOC_URL, DOC_PARAMS) == DOC_SIG
    assert verify_twilio_signature("12345", DOC_URL, DOC_PARAMS, DOC_SIG)


def test_independent_computation():
    params = {"b": "2", "a": "1", "Z": "z"}
    want = base64.b64encode(hmac.new(b"tok", ("https://x.example/cb" + "Zz" + "a1" + "b2").encode(), hashlib.sha1).digest()).decode()
    # sorted by name in byte order: Z, a, b
    assert twilio_signature("tok", "https://x.example/cb", params) == want


def test_rejects_wrong_missing_and_tampered():
    v = lambda **k: verify_twilio_signature(**{"auth_token": "12345", "url": DOC_URL, "params": DOC_PARAMS, "signature": DOC_SIG, **k})
    assert v()
    assert not v(signature=None) and not v(signature="") and not v(signature=DOC_SIG[:-1]) and not v(signature="A" + DOC_SIG[1:])
    assert not v(auth_token="other") and not v(auth_token="")
    assert not v(url=DOC_URL + "&x=1")
    assert not v(params={**DOC_PARAMS, "Digits": "9999"}) and not v(params={**DOC_PARAMS, "Extra": "1"})
    assert not v(signature="\u00e9\u00e9")


def test_default_port_either_way():
    p = {"A": "1"}
    signed = twilio_signature("tok", "https://hooks.example:443/twilio/rec", p)
    assert verify_twilio_signature("tok", "https://hooks.example/twilio/rec", p, signed)
    assert not verify_twilio_signature("tok", "https://hooks.example:8443/twilio/rec", p, signed)


def test_callback_construction_without_url_or_opt_out_raises():
    line, _, _ = make()
    with pytest.raises(TypeError, match="url is required"):
        recording_callback(line, ACCT, "tok")
    with pytest.raises(TypeError, match="unsafe_skip_verify"):
        recording_callback(line, ACCT, "tok", unsafe_skip_verify=False)


def test_forged_missing_wrong_signatures_get_401_and_nothing_is_stamped(monkeypatch):
    net = FakeNet({"api.twilio.com": lambda p: ok()}).install(monkeypatch)
    line, _, svc = make()
    h = recording_callback(line, ACCT, "tok", url=URL)
    body = callback()
    for sig in (None, "", "AAAA", twilio_signature("wrong", URL, body), twilio_signature("tok", "https://evil.example/x", body)):
        assert h(body, sig) == (401, {"error": "unauthorized"})
    assert h({**body, "RecordingStatus": "completed", "Extra": "1"}, twilio_signature("tok", URL, body))[0] == 401
    assert net.hits == [] and svc.wires == []


def test_valid_signature_accepted_and_stamped_once(monkeypatch):
    FakeNet({"api.twilio.com": lambda p: ok()}).install(monkeypatch)
    line, _, svc = make()
    h = recording_callback(line, ACCT, "tok", url=URL)
    body = callback()
    sig = twilio_signature("tok", URL, body)
    assert h(body, sig) == (200, {"stamped": True})
    assert h(body, sig)[0] == 200
    assert len(svc.wires) == 1


def test_opt_out_accepts_unsigned(monkeypatch):
    FakeNet({"api.twilio.com": lambda p: ok()}).install(monkeypatch)
    line, _, svc = make()
    assert recording_callback(line, ACCT, "tok", unsafe_skip_verify=True)(callback(), None)[0] == 200
    assert len(svc.wires) == 1


def test_line_recording_and_stamp_recording_fail_closed(monkeypatch):
    net = FakeNet({"api.twilio.com": lambda p: ok()}).install(monkeypatch)
    line, agent, svc = make()
    with pytest.raises(TypeError, match="callback_url"):
        line.recording(callback(), ACCT, "tok")
    with pytest.raises(TypeError, match="unsafe_skip_verify"):
        stamp_recording(callback(), agent=agent, account_sid=ACCT, auth_token="tok", scope="everything")
    with pytest.raises(TwilioSignatureError):
        line.recording(callback(), ACCT, "tok", callback_url=URL, signature="nope")
    assert net.hits == [] and svc.wires == []
    body = callback()
    assert line.recording(body, ACCT, "tok", callback_url=URL, signature=twilio_signature("tok", URL, body)).bundle is not None
    assert len(svc.wires) == 1
