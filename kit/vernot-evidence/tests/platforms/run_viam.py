"""viam-server with its fake parts: a program using the Python SDK, and the module it starts itself.
Usage: run_viam.py /path/to/viam-server (the AppImage from Viam's site; it needs no account)"""
import asyncio
import glob
import json
import os
import signal
import struct
import subprocess
import sys
import tempfile
import time

from common import Run, count, expect, finish
from viam.components.arm import Arm
from viam.components.base import Base, Vector3
from viam.components.board import Board
from viam.components.sensor import Sensor
from viam.robot.client import RobotClient
from viam.rpc.dial import DialOptions

from vernot_evidence import verify_evidence
from vernot_evidence._cli import read_peers
from vernot_evidence.mcap_io import check_mcap
from vernot_evidence.viam import ViamRecorder, _messages, check_capture

D, PORT = tempfile.mkdtemp(), 18083
MODULE = D + "/vernot.sh"
with open(MODULE, "w") as f:
    f.write(f'#!/bin/sh\ncd {D} && PYTHONPATH="{os.environ.get("PYTHONPATH", "")}" exec {sys.executable} -m vernot_evidence.viam "$@"\n')
os.chmod(MODULE, 0o700)
capture = [{"type": "data_manager", "attributes": {"capture_methods": [{"method": "Readings", "capture_frequency_hz": 10}]}}]
fake = [{"name": n, "api": f"rdk:component:{k}", "model": "rdk:builtin:fake", "attributes": x} for n, k, x in
        (("s1", "sensor", {}), ("base", "base", {}), ("board", "board", {}), ("arm", "arm", {"arm-model": "ur5e"}))]
with open(D + "/c.json", "w") as f:
    json.dump({"network": {"bind_address": f"127.0.0.1:{PORT}"}, "modules": [{"name": "vernot", "executable_path": MODULE, "type": "local"}],
               "components": [*fake, {"name": "signed", "api": "rdk:component:sensor", "model": "vernot:evidence:sensor", "service_configs": capture,
                                      "attributes": {"sensor": "s1", "log_dir": D + "/logs", "machine": "m1", "keep": True}}],
               "services": [{"name": "dm", "api": "rdk:service:data_manager", "model": "rdk:builtin:builtin", "attributes": {"capture_dir": D + "/cap", "sync_disabled": True}}]}, f)
server = subprocess.Popen([sys.argv[1], "-config", D + "/c.json"], stdout=open(D + "/server.log", "w"), stderr=subprocess.STDOUT,
                          env={**os.environ, "APPIMAGE_EXTRACT_AND_RUN": "1"}, start_new_session=True)


def logs():
    return sorted(glob.glob(D + "/logs/*.jsonl"), key=lambda p: os.stat(p + ".salt").st_mtime_ns)


def wait_for(n):
    end = time.time() + 40
    while len(logs()) < n and time.time() < end:
        time.sleep(0.2)
    time.sleep(3)


def kill_module():
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            args = open(f"/proc/{pid}/cmdline").read().split("\0")
            if args[1:3] == ["-m", "vernot_evidence.viam"] and os.path.samefile(f"/proc/{pid}/cwd", D):
                os.kill(int(pid), signal.SIGKILL)
        except OSError:
            pass


async def client():
    m = await RobotClient.at_address(f"127.0.0.1:{PORT}", RobotClient.Options(dial_options=DialOptions(insecure=True, disable_webrtc=True)))
    run = Run("m1")
    v = ViamRecorder(run.rec, operator="test", keep=run.mcap)
    base, sensor, board, arm = (v.attach(k.from_robot(m, n)) for k, n in ((Base, "base"), (Sensor, "signed"), (Board, "board"), (Arm, "arm")))
    for i in range(20):
        await sensor.get_readings()
        await base.set_velocity(linear=Vector3(x=0, y=100.0 * i, z=0), angular=Vector3(x=0, y=0, z=0))
    await base.stop()
    await (await board.gpio_pin_by_name("1")).set(True)
    await arm.move_to_joint_positions(await arm.get_joint_positions())
    await arm.get_end_position()
    await m.close()
    r = run.report()
    expect("program: complete, nothing failed to record", r.status == "complete" and v.tap.errors == 0, v.tap.last_error or f"{r.records} records")
    expect("program: every reading and command", count(r, "viam/signed/get_readings") == 20 and count(r, "viam/base/set_velocity") == 20 and len(run.decisions()) == 23)
    expect("program: kept payloads match", run.payload_problems(r) == [])


try:
    wait_for(1)
    asyncio.run(client())
    kill_module()  # viam-server starts it again
    wait_for(2)
    os.killpg(server.pid, signal.SIGINT)
    server.wait(30)
    end = time.time() + 30
    while time.time() < end:  # the AppImage's wrapper leaves before viam-server has closed its parts
        os.killpg(server.pid, 0)
        time.sleep(0.2)
    os.killpg(server.pid, signal.SIGKILL)
except ProcessLookupError:
    pass

found = [(p, verify_evidence(p, read_peers(D + "/logs/keys.json"))) for p in logs()]
expect("module: the killed one reads unfinished, the next one complete", [r.status for _, r in found] == ["unfinished", "complete"], [r.status for _, r in found])
p, r = found[-1]
expect("module: kept payloads match", check_mcap(p[:-6] + ".mcap", r, p + ".salt") == [])
files = sorted(glob.glob(D + "/cap/**/*.capture", recursive=True))
captured = [len(list(_messages(f))) - 1 for f in files]
signed = [count(r, "viam/signed/get_readings") for _, r in found]
unsigned = sum(captured) - sum(signed)
got = check_capture(D + "/cap", [(r, p + ".salt") for p, r in found])
expect("data manager's files: only what the killed module had not yet signed is reported", len(got) == max(unsigned, 0) and unsigned < 15, f"captured {captured}, signed {signed}, reported {len(got)}")


def varint(n):
    out = b""
    while True:
        b, n = n & 127, n >> 7
        out += bytes([b | 128 if n else b])
        if not n:
            return out


messages = list(_messages(files[-1]))
messages[5] = messages[5].replace(struct.pack("<d", 2.0), struct.pack("<d", 2.5))
with open(D + "/edited.capture", "wb") as f:
    f.write(b"".join(varint(len(m)) + m for m in messages))
got = check_capture(D + "/edited.capture", r, p + ".salt")
expect("data manager's files: one edited reading", len(got) == 1 and "not a reading the log signed" in got[0], got)
finish()
