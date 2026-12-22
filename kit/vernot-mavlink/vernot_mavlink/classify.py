# SPDX-License-Identifier: Apache-2.0
"""Names MAVLink frames, and says which ones are orders.

up = ground station to vehicle, down = vehicle to ground station. Streams are `/mavlink/up/<NAME>` and
`/mavlink/down/<NAME>`; the sample is the whole raw frame, so the evidence log and a .tlog file of the same
frames can be checked against each other.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Optional

from pymavlink.dialects.v20 import ardupilotmega as mav

UP, DOWN = "up", "down"

#: Discrete orders: each one gets a decision record that names the telemetry it was sent against.
ORDERS = frozenset({
    "COMMAND_LONG", "COMMAND_INT", "SET_MODE", "MISSION_COUNT", "MISSION_ITEM", "MISSION_ITEM_INT",
    "MISSION_CLEAR_ALL", "MISSION_SET_CURRENT", "MISSION_WRITE_PARTIAL_LIST", "PARAM_SET", "PARAM_EXT_SET",
    "SET_GPS_GLOBAL_ORIGIN", "SET_HOME_POSITION", "FILE_TRANSFER_PROTOCOL", "SERIAL_CONTROL", "LOG_ERASE",
    "FENCE_POINT", "SET_MAG_OFFSETS", "GPS_INJECT_DATA", "GPS_RTCM_DATA",
})
#: Continuous setpoints and sticks: samples only, plus one decision when such a stream starts.
STREAMING_SETPOINTS = frozenset({
    "MANUAL_CONTROL", "RC_CHANNELS_OVERRIDE", "SET_POSITION_TARGET_LOCAL_NED", "SET_POSITION_TARGET_GLOBAL_INT",
    "SET_ATTITUDE_TARGET", "SET_ACTUATOR_CONTROL_TARGET", "MANUAL_SETPOINT",
})
#: COMMAND_LONG / COMMAND_INT ids that only ask for data (message intervals, capability requests). Samples only.
ROUTINE_COMMANDS = frozenset({
    511,  # SET_MESSAGE_INTERVAL
    512,  # REQUEST_MESSAGE
    519,  # REQUEST_PROTOCOL_VERSION
    520,  # REQUEST_AUTOPILOT_CAPABILITIES
})
#: Telemetry a decision names as the state the order was sent against.
CONTEXT = ("HEARTBEAT", "GLOBAL_POSITION_INT", "SYS_STATUS", "GPS_RAW_INT")

_CMD = mav.enums["MAV_CMD"]
_MODE = mav.enums["MAV_MODE_FLAG"]


def command_name(cmd: int) -> str:
    e = _CMD.get(cmd)
    return e.name if e is not None else f"CMD_{cmd}"


@dataclass
class Unit:
    """One thing seen on the link."""
    direction: str
    kind: str                 # "frame" | "bad"
    raw: bytes
    name: str = ""
    msg: Any = None
    sysid: int = 0
    compid: int = 0

    @property
    def stream(self) -> str:
        return f"/mavlink/{self.direction}/{self.name}"


def classify(direction: str, m: Any) -> Unit:
    """Wraps one pymavlink message (or BAD_DATA run) as a Unit."""
    t = m.get_type()
    if t == "BAD_DATA":
        return Unit(direction, "bad", bytes(m.data))
    return Unit(direction, "frame", bytes(m.get_msgbuf()), t, m, m.get_srcSystem(), m.get_srcComponent())


def command_of(u: Unit) -> Optional[int]:
    if u.name in ("COMMAND_LONG", "COMMAND_INT"):
        return int(u.msg.command)
    return None


def target_system(u: Unit) -> int:
    """The vehicle a frame is for; 0 is every vehicle."""
    t = getattr(u.msg, "target_system", getattr(u.msg, "target", 0))
    return t if isinstance(t, int) else 0


def is_order(u: Unit, routine: frozenset[int] = ROUTINE_COMMANDS) -> bool:
    if u.direction != UP or u.kind != "frame" or u.name not in ORDERS:
        return False
    c = command_of(u)
    return not (c is not None and c in routine)


def describe(u: Unit) -> str:
    """Short text for a decision note. Names only; parameters and positions stay in the hashed frame."""
    if u.name in ("COMMAND_LONG", "COMMAND_INT"):
        return f"{u.name} {command_name(int(u.msg.command))} to {u.msg.target_system}/{u.msg.target_component}"
    if u.name == "SET_MODE":
        return f"SET_MODE to {u.msg.target_system}"
    tgt = getattr(u.msg, "target_system", None)
    return u.name if tgt is None else f"{u.name} to {tgt}"


# ---- what to hold when the recorder cannot log ----
def _cmd_id(x: Any) -> int:
    if isinstance(x, int):
        return x
    e = mav.enums["MAV_CMD"]
    for k, v in e.items():
        if v.name in (x, "MAV_CMD_" + str(x)):
            return int(k)
    raise ValueError(f"unknown MAVLink command {x!r}")


@dataclass
class HoldPolicy:
    """Which orders are held back (not forwarded) when the recorder cannot log them. Everything else, and all telemetry,
    keeps flowing. messages: MAVLink message names, held whatever they carry. commands: MAV_CMD ids or names carried by
    COMMAND_LONG / COMMAND_INT. arm_only: hold ARM_DISARM only when it arms (param1 = 1), so a disarm is never held.
    everything: hold every uplink frame except the ground station's HEARTBEAT (the old --fail-closed)."""
    messages: frozenset[str] = frozenset()
    commands: frozenset[int] = frozenset()
    arm_only: bool = True
    everything: bool = False

    @staticmethod
    def of(messages: Any = (), commands: Any = (), **kw: Any) -> "HoldPolicy":
        return HoldPolicy(frozenset(messages), frozenset(_cmd_id(c) for c in commands), **kw)

    def holds(self, u: Unit) -> bool:
        if u.direction != UP or u.kind != "frame":
            return False
        if self.everything:
            return u.name != "HEARTBEAT"
        if u.name in self.messages:
            return True
        c = command_of(u)
        if c is None or c not in self.commands:
            return False
        if c == 400 and self.arm_only:  # MAV_CMD_COMPONENT_ARM_DISARM
            return float(u.msg.param1) == 1.0 if u.name == "COMMAND_LONG" else False
        return True


#: Held by default: arming, take-off, missions and geofences, parameters, files, and payload or actuator commands
#: (servo, relay, gripper, winch, actuator set). Never held by default, because holding them could make a flight less
#: safe: disarm, land, return to launch, mode changes, parachute and flight termination.
DEFAULT_HOLD = HoldPolicy.of(
    messages=("MISSION_COUNT", "MISSION_ITEM", "MISSION_ITEM_INT", "MISSION_CLEAR_ALL", "MISSION_WRITE_PARTIAL_LIST", "MISSION_SET_CURRENT",
              "FENCE_POINT", "PARAM_SET", "PARAM_EXT_SET", "FILE_TRANSFER_PROTOCOL", "SERIAL_CONTROL", "LOG_ERASE", "SET_ACTUATOR_CONTROL_TARGET"),
    commands=("COMPONENT_ARM_DISARM", "NAV_TAKEOFF", "DO_SET_SERVO", "DO_REPEAT_SERVO", "DO_SET_RELAY", "DO_REPEAT_RELAY", "DO_GRIPPER",
              "DO_WINCH", "DO_SET_ACTUATOR", "DO_ENGINE_CONTROL", "DO_FENCE_ENABLE", "DO_SET_HOME", "PREFLIGHT_CALIBRATION"))
NO_HOLD = HoldPolicy()
