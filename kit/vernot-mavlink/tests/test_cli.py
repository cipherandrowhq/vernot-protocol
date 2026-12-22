import json
import socket
import subprocess
import sys
import time

from helpers import FakeVehicle, arm, free_port, hb, pos, takeoff, wait
from pymavlink.dialects.v10 import ardupilotmega as mav1
from vernot import Vernot, create_identity, public_record
from vernot.identity_file import load_or_create_identity

from vernot_mavlink import check_flight, timeline
from helpers import Rig



def test_mavlink_1_frames_are_recorded_and_verified(tmp_path):
    tx = mav1.MAVLink(None, srcSystem=255, srcComponent=190)
    cmd = bytes(mav1.MAVLink_command_long_message(1, 1, 22, 0, 0, 0, 0, 0, 0, 0, 15).pack(tx))
    assert cmd[0] == 0xFE
    rig = Rig(tmp_path)
    rig.up(cmd)
    rig.down(hb())
    rig.close()
    r = check_flight(rig.log, rig.tlog, rig.peers, salt=rig.salt, run="challenge-1")
    assert r.clean and r.frames_checked == 2
    r = check_flight(rig.log, rig.tlog, rig.peers, salt=rig.salt, run="challenge-1")
    assert any("NAV_TAKEOFF" in x["text"] for x in timeline(rig.tlog, r))


def test_record_verify_show_from_the_command_line(tmp_path):
    veh = FakeVehicle()
    gport = free_port()
    home = tmp_path / "home"
    key = tmp_path / "id.json"
    out = str(tmp_path / "flight")
    idt = load_or_create_identity(key)
    peers = tmp_path / "peers.json"
    peers.write_text(json.dumps(public_record(idt, "drone-1", "ops").to_json()))
    env = {"PYTHONPATH": ":".join(__import__("sys").path), "PATH": "/usr/bin:/bin", "HOME": str(home)}
    p = subprocess.Popen([sys.executable, "-m", "vernot_mavlink", "record", "--ground", f"tcpin:127.0.0.1:{gport}",
                          "--vehicle", f"tcp:127.0.0.1:{veh.port}", "--vehicle-id", "drone-1", "--out", out, "--key", str(key),
                          "--run", "cli-run", "--operator", "cli test", "--no-stamp"], env=env, stderr=subprocess.PIPE)
    try:
        for _ in range(100):
            try:
                g = socket.create_connection(("127.0.0.1", gport), 1)
                break
            except OSError:
                time.sleep(0.1)
        g.sendall(arm() + takeoff(10))
        assert wait(lambda: len(veh.got) == len(arm() + takeoff(10)))
        veh.send(hb() + hb(armed=True) + pos(2000))
        time.sleep(0.5)
        p.terminate()
        p.wait(20)
    finally:
        p.kill()
        veh.close()
    base = [sys.executable, "-m", "vernot_mavlink"]
    v = subprocess.run(base + ["verify", out, "--peers", str(peers), "--run", "cli-run"], env=env, capture_output=True, text=True)
    assert v.returncode == 0, v.stdout + v.stderr
    assert v.stdout.startswith("complete:")
    # record leaves the public key beside the flight, and a missing key file is an answer, not a traceback
    k = subprocess.run(base + ["verify", out, "--peers", str(tmp_path / "keys.json"), "--run", "cli-run"], env=env, capture_output=True, text=True)
    assert k.returncode == 0 and "secret" not in (tmp_path / "keys.json").read_text()
    k = subprocess.run(base + ["verify", out, "--peers", str(tmp_path / "none.json")], env=env, capture_output=True, text=True)
    assert k.returncode == 2 and "Traceback" not in k.stderr and "none.json" in k.stderr
    s = subprocess.run(base + ["show", out, "--peers", str(peers), "--run", "cli-run"], env=env, capture_output=True, text=True)
    assert s.returncode == 0 and "NAV_TAKEOFF" in s.stdout and "vehicle  armed" in s.stdout or "vehicle armed" in s.stdout
    bad = subprocess.run(base + ["verify", out, "--peers", str(peers), "--run", "somebody-elses"], env=env, capture_output=True, text=True)
    assert bad.returncode == 1


def test_record_refuses_to_reuse_an_output_name_and_exits_when_a_link_closes(tmp_path):
    env = {"PYTHONPATH": ":".join(sys.path), "PATH": "/usr/bin:/bin", "HOME": str(tmp_path / "h")}
    out = str(tmp_path / "flight")
    open(out + ".tlog", "wb").close()
    base = [sys.executable, "-m", "vernot_mavlink", "record", "--ground", f"tcpin:127.0.0.1:{free_port()}", "--vehicle-id", "d", "--key", str(tmp_path / "k.json")]
    r = subprocess.run(base + ["--vehicle", "tcp:127.0.0.1:9", "--out", out], env=env, capture_output=True, text=True)
    assert r.returncode == 2 and "already exists" in r.stderr and not (tmp_path / "flight.jsonl").exists()
    veh = FakeVehicle()
    out2 = str(tmp_path / "flight2")
    p = subprocess.Popen(base + ["--vehicle", f"tcp:127.0.0.1:{veh.port}", "--out", out2, "--no-stamp", "--no-reconnect"], env=env, stderr=subprocess.PIPE, text=True)
    assert wait(lambda: veh.conn is not None)
    veh.conn.close()
    assert p.wait(20) == 3
    assert "a link closed" in p.stderr.read()
    veh.close()
