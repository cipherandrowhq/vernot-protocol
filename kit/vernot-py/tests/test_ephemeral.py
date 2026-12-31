# SPDX-License-Identifier: Apache-2.0
"""The short-lived container preset: queue at once, send blind, flush on exit and SIGTERM."""
import json
import os
import signal
import subprocess
import sys
import textwrap
import time

from vernot import Vernot, create_identity, ephemeral_stamper, public_record
from vernot.blind import BLIND_REQUEST

SECRET = "wire 40k to account 9921"


def _wire():
    a, b = create_identity(), create_identity()
    m = {"id": f"req_{os.urandom(16).hex()}", "type": "agent_message", "content": SECRET, "confidence": None,
         "metadata": {}, "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()), "signature": ""}
    return a, Vernot(a, [public_record(b)]).sign(m, b.key_id)


def _post(sent, down=False):
    def post(url, headers, body, timeout):
        if down:
            raise OSError("offline")
        sent.append(body)
        return 200, json.dumps({"stamped": True, "receipt": {"ok": 1}}).encode()
    return post


def test_queues_then_flushes_on_dispose_sending_only_a_blind_request():
    sent = []
    a, env = _wire()
    e = ephemeral_stamper("https://x.test", "k", post=_post(sent), signer_public_key=a.public_key, hook=False)
    assert e.stamper.stamp(env).status == "pending"
    assert sent == []
    assert e.dispose() == 0
    assert e.dispose() == 0
    assert len(sent) == 1 and sent[0][0] == BLIND_REQUEST and SECRET.encode() not in sent[0]


def test_gives_up_at_the_timeout_and_reports_unsent():
    left = []
    a, env = _wire()
    e = ephemeral_stamper("https://x.test", "k", post=_post([], down=True), signer_public_key=a.public_key,
                          timeout_s=0.3, base_delay_s=0.05, hook=False, on_unsent=left.append)
    e.stamper.stamp(env)
    t0 = time.time()
    assert e.dispose() == 1
    assert time.time() - t0 < 3 and left == [1]


def test_sigterm_flushes_then_ends_the_process(tmp_path):
    """A real child process: it queues a stamp, gets SIGTERM, flushes to a local server stand-in, and exits by the signal."""
    out = tmp_path / "sent.bin"
    code = textwrap.dedent(f"""
        import os, sys, time
        from vernot import Vernot, create_identity, public_record, ephemeral_stamper
        a, b = create_identity(), create_identity()
        def post(url, headers, body, timeout):
            open({str(out)!r}, "wb").write(body); return 200, b'{{"stamped": true, "receipt": {{}}}}'
        e = ephemeral_stamper("https://x.test", "k", post=post, signer_public_key=a.public_key)
        m = {{"id": "req_" + os.urandom(16).hex(), "type": "agent_message", "content": "hi", "confidence": None, "metadata": {{}},
              "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()), "signature": ""}}
        e.stamper.stamp(Vernot(a, [public_record(b)]).sign(m, b.key_id))
        print("ready", flush=True)
        for _ in range(3000):  # short sleeps: Python acts on a signal that lands just before a sleep only after it
            time.sleep(0.01)
    """)
    p = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True)
    assert p.stdout.readline().strip() == "ready"
    p.send_signal(signal.SIGTERM)
    assert p.wait(timeout=15) == -signal.SIGTERM  # ended by the signal, as without the preset
    assert out.exists() and out.read_bytes()[0] == BLIND_REQUEST
