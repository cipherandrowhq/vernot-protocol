import os
import time

import pytest
from pymavlink.dialects.v20 import ardupilotmega as mav
from helpers import Rig, ack, arm, hb, interval, pos, setpoint, takeoff
from vernot import create_identity, public_record
from vernot_evidence import read_log

from vernot_mavlink import check_flight, timeline

S = 10**9


def fly(rig, t0=None):
    t = t0 or time.time_ns()
    rig.down(hb(), t)
    rig.down(pos(0), t + S // 10)
    rig.up(interval(), t + S // 5)
    rig.up(arm(), t + S // 2)
    rig.down(hb(armed=True), t + S)
    rig.up(takeoff(15), t + S * 2)
    rig.down(ack(), t + S * 2 + S // 100)
    rig.down(pos(5000), t + S * 3)
    return rig.close()


def chk(rig, **kw):
    return check_flight(rig.log, rig.tlog, rig.peers, salt=rig.salt, run="challenge-1", **kw)


def decisions(rig):
    return [r for r in read_log(rig.log)[0] if r["k"] == "d"]


def test_clean_flight_and_decisions(tmp_path):
    rig = Rig(tmp_path)
    fly(rig)
    r = chk(rig)
    assert r.clean, (r.status, r.problems, r.evidence.problems)
    assert r.frames_checked == 8
    d = decisions(rig)
    assert [x["note"] for x in d] == ["COMMAND_LONG MAV_CMD_COMPONENT_ARM_DISARM to 1/1", "COMMAND_LONG MAV_CMD_NAV_TAKEOFF to 1/1"]
    # each order names its own frame and the telemetry it was sent against
    assert d[0]["inputs"][0]["stream"] == "/mavlink/up/COMMAND_LONG"
    assert {i["stream"] for i in d[1]["inputs"]} >= {"/mavlink/down/HEARTBEAT", "/mavlink/down/GLOBAL_POSITION_INT"}
    assert d[1]["model"]["operator"] == "test pilot"


def test_routine_commands_are_samples_only(tmp_path):
    rig = Rig(tmp_path)
    rig.up(interval())
    rig.close()
    assert decisions(rig) == []
    assert chk(rig).clean


def test_routine_can_be_turned_off(tmp_path):
    rig = Rig(tmp_path, routine=frozenset())
    rig.up(interval())
    rig.close()
    assert len(decisions(rig)) == 1


def test_setpoint_stream_one_decision_per_start(tmp_path):
    rig = Rig(tmp_path)
    t = time.time_ns()
    for i in range(50):
        rig.up(setpoint(), t + i * S // 10)       # 5 s at 10 Hz
    rig.up(setpoint(), t + 10 * S)                 # after a quiet spell
    rig.close()
    assert len(decisions(rig)) == 2
    assert chk(rig).frames_checked == 51


def test_salt_is_not_in_the_log_and_needed_to_check_bytes(tmp_path):
    rig = Rig(tmp_path)
    fly(rig)
    assert open(rig.salt).read().strip() not in open(rig.log).read()
    r = check_flight(rig.log, rig.tlog, rig.peers, run="challenge-1")
    assert not r.clean and "salted" in r.problems[0]


def test_edited_tlog_frame_is_caught(tmp_path):
    rig = Rig(tmp_path)
    fly(rig)
    raw = bytearray(open(rig.tlog, "rb").read())
    i = raw.find(takeoff(15)[:8])  # the take-off order: change its altitude parameter
    raw[i + 8 + 10 + 24] ^= 0x01
    open(rig.tlog, "wb").write(raw)
    r = chk(rig)
    assert not r.clean and r.status == "invalid"


def test_removed_tlog_frame_is_caught(tmp_path):
    rig = Rig(tmp_path)
    fly(rig)
    raw = open(rig.tlog, "rb").read()
    f = takeoff(15)
    i = raw.find(f)
    open(rig.tlog, "wb").write(raw[:i - 8] + raw[i + len(f):])
    r = chk(rig)
    assert not r.clean and r.frames_missing >= 1


def test_inserted_tlog_frame_is_caught(tmp_path):
    rig = Rig(tmp_path)
    fly(rig)
    raw = open(rig.tlog, "rb").read()
    open(rig.tlog, "wb").write(raw + (b"\0" * 7 + b"\x01") + takeoff(99))
    r = chk(rig)
    assert not r.clean and r.frames_unsigned >= 1


def test_cut_tlog_is_caught(tmp_path):
    rig = Rig(tmp_path)
    fly(rig)
    raw = open(rig.tlog, "rb").read()
    open(rig.tlog, "wb").write(raw[:-30])
    assert not chk(rig).clean


def test_changed_time_is_caught(tmp_path):
    rig = Rig(tmp_path)
    fly(rig)
    raw = bytearray(open(rig.tlog, "rb").read())
    raw[7] ^= 0x01  # first frame's timestamp, last byte
    open(rig.tlog, "wb").write(raw)
    assert not chk(rig).clean


def test_edited_log_is_caught(tmp_path):
    rig = Rig(tmp_path)
    fly(rig)
    lines = open(rig.log, "rb").read().split(b"\n")
    k = next(i for i, ln in enumerate(lines) if b'"k":"d"' in ln)
    del lines[k]
    open(rig.log, "wb").write(b"\n".join(lines))
    r = chk(rig)
    assert not r.clean and r.status == "invalid"


def test_old_flight_cannot_pass_as_new(tmp_path):
    rig = Rig(tmp_path)
    fly(rig)
    assert not check_flight(rig.log, rig.tlog, rig.peers, salt=rig.salt, run="a-different-challenge").clean


def test_other_signer_is_not_trusted(tmp_path):
    rig = Rig(tmp_path)
    fly(rig)
    stranger = [public_record(create_identity(), "x", "y")]
    assert not check_flight(rig.log, rig.tlog, stranger, salt=rig.salt, run="challenge-1").clean


def test_unfinished_flight_is_never_clean(tmp_path):
    rig = Rig(tmp_path)
    t = time.time_ns()
    rig.down(hb(), t)
    rig.up(takeoff(), t + S)
    rig.fl.rec.checkpoint()
    rig.fl.flush()                      # the process dies here: no closing checkpoint
    r = chk(rig)
    assert r.status == "unfinished" and not r.clean


def _power_cut(tmp_path, cut):
    """Two frames are signed. The third reached the .tlog and not the signed log, and its last bytes were never written."""
    rig = Rig(tmp_path)
    t = time.time_ns()
    rig.down(hb(), t)
    rig.up(takeoff(), t + S)
    rig.fl.rec.checkpoint()
    rig.fl.tlog.write(t + 2 * S, pos(4000))
    rig.fl.flush()
    if cut:
        raw = open(rig.tlog, "rb").read()
        open(rig.tlog, "wb").write(raw[:-cut])
    return rig


@pytest.mark.parametrize("cut", [0, 9, 30])
def test_a_power_cut_is_unfinished_and_still_lists_its_orders(tmp_path, cut):
    rig = _power_cut(tmp_path, cut)
    r = chk(rig)
    assert r.status == "unfinished" and r.torn_tail and not r.clean and not r.problems, r.problems
    assert r.frames_checked == 2 and any("NAV_TAKEOFF" in x["text"] for x in timeline(rig.tlog, r))


def test_only_the_end_of_an_unfinished_flight_is_excused(tmp_path):
    rig = _power_cut(tmp_path, 0)
    raw = open(rig.tlog, "rb").read()
    extra = b"\0" * 7 + b"\x01" + takeoff(99)
    open(rig.tlog, "wb").write(extra + raw)  # put in before frames that are signed
    assert chk(rig).status == "invalid"


def test_a_clock_correction_in_flight_is_not_tampering(tmp_path):
    rig = Rig(tmp_path)
    t = time.time_ns()
    rig.down(hb(), t + 3600 * S)
    rig.down(hb(), t)  # GPS set the clock
    rig.up(arm(), t + S)
    rig.close()
    r = chk(rig)
    assert r.clean and r.evidence.clock_steps == [("/mavlink/down/HEARTBEAT", 3600 * S)], r.evidence.problems


def test_an_order_cites_its_own_vehicle_only(tmp_path):
    rig = Rig(tmp_path)
    two = mav.MAVLink(None, srcSystem=2, srcComponent=1)
    t = time.time_ns()
    rig.down(hb(), t)
    rig.down(hb(two), t + 1)
    rig.down(hb(), t + 2)
    order = bytes(mav.MAVLink_command_long_message(2, 1, mav.MAV_CMD_NAV_TAKEOFF, 0, 0, 0, 0, 0, 0, 0, 5).pack(two))
    rig.up(order, t + S)
    rig.up(bytes(mav.MAVLink_command_long_message(0, 1, mav.MAV_CMD_NAV_TAKEOFF, 0, 0, 0, 0, 0, 0, 0, 5).pack(two)), t + 2 * S)
    rig.close()
    assert chk(rig).clean
    one, everyone = decisions(rig)
    assert [i["seq"] for i in one["inputs"] if i["stream"].endswith("HEARTBEAT")] == [1]
    assert sorted(i["seq"] for i in everyone["inputs"] if i["stream"].endswith("HEARTBEAT")) == [1, 2]


def test_bad_bytes_become_gaps_and_stay_in_the_stream(tmp_path):
    rig = Rig(tmp_path)
    units = rig.fl.parse("up", b"\x01\x02\x03" + takeoff())
    assert b"".join(u.raw for u in units) == b"\x01\x02\x03" + takeoff()
    for u in units:
        rig.fl.record(u, time.time_ns())
    rig.close()
    r = chk(rig)
    assert r.clean and r.evidence.lost == 3


def test_timeline_lists_orders_and_answers(tmp_path):
    rig = Rig(tmp_path)
    fly(rig)
    rows = timeline(rig.tlog, chk(rig))
    texts = [x["text"] for x in rows]
    assert any("NAV_TAKEOFF" in t and "from 255/190" in t for t in texts)
    assert any(t.startswith("ack MAV_CMD_NAV_TAKEOFF: MAV_RESULT_ACCEPTED") for t in texts)
    assert "armed" in texts
    assert not any("511" in t or "SET_MESSAGE_INTERVAL" in t for t in texts)


def test_session_sample_names_the_operator(tmp_path):
    rig = Rig(tmp_path)
    rig.close()
    s = [r for r in read_log(rig.log)[0] if r["k"] == "s"][0]
    assert s["stream"] == "/mavlink/session" and s["meta"]["operator"] == "test pilot"


def test_a_vehicles_own_mission_frames_are_not_listed_as_orders(tmp_path):
    from pymavlink.dialects.v20 import ardupilotmega as mav
    from helpers import GCS, VEH, b
    rig = Rig(tmp_path)
    rig.up(b(mav.MAVLink_mission_request_list_message(1, 1, 0), GCS))
    rig.down(b(mav.MAVLink_mission_count_message(255, 190, 3, 0), VEH))     # the drone answers a mission download
    rig.up(b(mav.MAVLink_mission_count_message(1, 1, 3, 0), GCS))           # the ground station uploads one
    rig.close()
    rows = timeline(rig.tlog, chk(rig))
    assert [r["text"] for r in rows if r["who"] == "order"] == ["MISSION_COUNT to 1 from 255/190"]
    assert len(decisions(rig)) == 1


def test_two_vehicles_do_not_mix_their_arm_state(tmp_path):
    from helpers import GCS, VEH, b, hb
    from pymavlink.dialects.v20 import ardupilotmega as mav
    v2 = mav.MAVLink(None, srcSystem=2, srcComponent=1)
    rig = Rig(tmp_path)
    t = time.time_ns()
    for i in range(3):
        rig.down(hb(VEH, armed=False), t + i * 2 * S)
        rig.down(hb(v2, armed=True), t + i * 2 * S + 1)
    rig.down(hb(VEH, armed=True), t + 7 * S)
    rig.close()
    texts = [r["text"] for r in timeline(rig.tlog, chk(rig))]
    assert texts == ["armed"]                  # only vehicle 1 changed state; vehicle 2 stayed armed throughout


def test_arm_and_mode_change_in_one_heartbeat_both_show(tmp_path):
    from helpers import VEH, b
    from pymavlink.dialects.v20 import ardupilotmega as mav
    rig = Rig(tmp_path)
    t = time.time_ns()
    rig.down(b(mav.MAVLink_heartbeat_message(mav.MAV_TYPE_QUADROTOR, mav.MAV_AUTOPILOT_ARDUPILOTMEGA, 1, 4, 3, 3), VEH), t)
    rig.down(b(mav.MAVLink_heartbeat_message(mav.MAV_TYPE_QUADROTOR, mav.MAV_AUTOPILOT_ARDUPILOTMEGA, 1 | mav.MAV_MODE_FLAG_SAFETY_ARMED, 9, 3, 3), VEH), t + S)
    rig.close()
    texts = [r["text"] for r in timeline(rig.tlog, chk(rig))]
    assert texts == ["armed", "mode LAND"]


def test_order_bytes_are_in_the_tlog_file_before_it_is_closed(tmp_path):
    rig = Rig(tmp_path)
    rig.up(takeoff(15))
    assert takeoff(15) in open(rig.tlog, "rb").read()      # flushed at the order, with the process still running
    rig.close()


def test_an_existing_tlog_closes_the_evidence_log_cleanly(tmp_path):
    from helpers import Rig as R
    from vernot_evidence import verify_evidence
    open(tmp_path / "flight.tlog", "wb").close()
    with pytest.raises(FileExistsError):
        R(tmp_path)
    r = verify_evidence(str(tmp_path / "flight.jsonl"), [], run="challenge-1", vehicle="drone-1")
    assert r.status in ("invalid", "complete", "unfinished")      # a log file exists and was closed, not left open
