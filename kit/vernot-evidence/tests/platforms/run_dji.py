"""vernot-dji's listener on a real Mosquitto broker. With --docs, also every message sample in DJI's Cloud API documents
(git clone https://github.com/dji-sdk/Cloud-API-Doc; not copied here)."""
import glob
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time

import paho.mqtt.client as mqtt
from common import Run, expect, finish, together

from vernot_evidence.dji import SECRET, DjiRecorder

GW = "thing/product/GW1/"
NO_SEQ = {"dji:messages": "no_sequence_numbers"}


def broker(port, *lines):
    d = tempfile.mkdtemp()
    os.chmod(d, 0o755)
    with open(d + "/c", "w") as f:
        f.write("\n".join([f"listener {port} 127.0.0.1", *(lines or ["allow_anonymous true"])]) + "\n")
    start = lambda: (subprocess.Popen(["mosquitto", "-c", d + "/c"], stderr=subprocess.DEVNULL), time.sleep(0.5))[0]  # noqa: E731
    return start(), start


def cloud(port):
    c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    c.connect("127.0.0.1", port)
    c.loop_start()

    def send(topic, body, **k):
        c.publish(topic, body if isinstance(body, (bytes, str)) else json.dumps(body), 1, **k).wait_for_publish(10)
    return send


def listen(run, port, **k):
    return DjiRecorder(run.rec, "127.0.0.1", port, keep=run.mcap, **k).start(5)


def documented(root):
    out = []
    for f in sorted(glob.glob(root + "/docs/en/60.api-reference/*/00.mqtt/**/*.md", recursive=True)):
        topic = None
        for m in re.finditer(r"(?i)topic\*?\*?:\*?\*?\s*(\S+)|```json\n(.*?)```", open(f, encoding="utf-8").read(), re.S):
            if m[1]:
                topic = re.sub(r"\*?\{\w+\}\*?", "GW1", m[1].replace("</b>", "")).strip("*`")
            elif topic and topic.startswith(("thing/", "sys/")):
                try:
                    json.loads(m[2])
                    out.append((topic, m[2]))
                except ValueError:
                    pass
    return out


def docs(port):
    if "--docs" not in sys.argv:
        return
    p, _ = broker(port)
    run, samples = Run("dji"), documented(sys.argv[sys.argv.index("--docs") + 1])
    d, send = listen(run, port), cloud(port)
    for t, b in samples:
        send(t, b)
    time.sleep(0.5)
    r = run.report()
    expect("documents: every sample recorded", d.messages == len(samples) > 400 and d.tap.errors == 0, f"{len(samples)} messages, {len(run.decisions())} orders")
    raw = open(run.mcap, "rb").read()
    expect("documents: kept payloads match, with no credentials in them", run.payload_problems(r) == [] and not re.search(rb"agentPassword=|token=|Signature=", raw)
           and not [k for k in re.findall(r'"(\w+)"\s*:', raw.decode("utf-8", "replace")) if SECRET.search(k)])
    p.kill()


def outage(port):
    p, start = broker(port)
    run = Run("dji")
    listen(run, port)
    cloud(port)(GW + "services", {"tid": "1", "method": "return_home"})
    p.kill(), p.wait(), time.sleep(1)
    p = start()
    time.sleep(3)
    send = cloud(port)
    for tid in "12":
        send(GW + "services_reply", {"tid": tid, "data": {"result": 0}})
    time.sleep(0.4)
    r = run.report()
    expect("outage: the connection and the order missed are both in the log", r.loss_unknown == {**NO_SEQ, "dji:connection": "connection_lost"} and r.lost_by_stream == {GW + "services": 1}, r.lost_by_stream)
    p.kill()


def refused(port):
    p, _ = broker(port, "allow_anonymous false")
    run = Run("dji")
    try:
        listen(run, port)
        expect("refused login raises", False)
    except ConnectionError as e:
        expect("refused login raises", True, e)
    expect("refused login: not complete", run.report().status == "incomplete")
    p.kill()


def silent(port):
    d = tempfile.mkdtemp()
    os.chmod(d, 0o755)
    with open(d + "/acl", "w") as f:
        f.write("topic read other/#\n")
    p, _ = broker(port, "allow_anonymous true", f"acl_file {d}/acl")
    run = Run("dji")
    listen(run, port, serials=["GW1"])
    cloud(port)(GW + "osd", {})
    time.sleep(0.4)
    r = run.report()
    expect("a broker that hides messages: the log says it heard nothing", r.loss_unknown == {**NO_SEQ, "thing/product/GW1": "no_messages"}, r.loss_unknown)
    p.kill()


def sticks(port):
    p, _ = broker(port)
    send = cloud(port)
    send("sys/product/GW1/status", {"data": {"device_secret": "s"}}, retain=True)
    run = Run("dji")
    d = listen(run, port)
    send("thing/product/DR1/osd", {"data": {"height": 3}})
    for s in [*range(1, 50), *range(60, 90)]:
        send(GW + "drc/down", {"method": "drone_control", "data": {"seq": s}})
    send(GW + "drc/down", {"method": "drone_emergency_stop", "data": {}})
    send(GW + "osd", b"\xff\x00")
    time.sleep(0.4)
    r = run.report()
    expect("joystick: one order for the run, one for the stop, and the jump noted", [x["note"] for x in run.decisions()] == ["drone_control", "drone_emergency_stop"]
           and r.loss_unknown.get(GW + "drc/down") == "sequence_jump" and d.tap.errors == 0)
    expect("joystick: kept payloads match", run.payload_problems(r) == [])
    p.kill()


def session(port):
    p, _ = broker(port)
    run = Run("dji")
    d = listen(run, port)
    run.report()
    kept, seen = [], threading.Event()
    c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=d._id, clean_session=False)
    c.on_connect = lambda _c, _u, flags, *_: (kept.append(flags.session_present), seen.set())
    c.connect("127.0.0.1", port), c.loop_start(), seen.wait(5)
    expect("after closing, the broker keeps no session for the listener", kept == [False], kept)
    p.kill()


together([(f, (21890 + i,)) for i, f in enumerate((docs, outage, refused, silent, sticks, session))])
finish()
