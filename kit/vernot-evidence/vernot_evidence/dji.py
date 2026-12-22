# SPDX-License-Identifier: Apache-2.0
"""DJI adapter: sign the messages of DJI's Cloud API, and flight record files after landing.

DJI's drones are closed: nothing here runs on one or sees its radio link. DJI Pilot 2 and DJI Dock can report to an MQTT
broker you run (DJI's "Cloud API"). This joins that broker as one more listener and signs what passes through it:
telemetry and state from the drone and dock, each order sent to them, and their answers.

    vernot-dji record --broker 10.0.0.5:1883 --out flight        # until Ctrl-C
    vernot-dji seal DJIFlightRecord_2026-12-22.txt --out landed  # a flight record copied off the controller
    vernot-dji verify flight --peers keys.json

or in Python: DjiRecorder(rec, "10.0.0.5", keep="flight.mcap").start()

It only listens. It never publishes, and it contains no DJI code. Streams are the MQTT topics.

A DJI message carries no counter, so a lost one cannot be seen. Every log therefore reads "incomplete" and says
"no_sequence_numbers". Losses that can be seen are recorded as well: an answer to an order that never arrived, a jump in
the joystick sequence, a dropped connection, a serial number that sent
nothing (a broker may refuse a listener silently). An order from the pilot's own sticks does not pass through the broker.
"""
from __future__ import annotations

import json
import os
import re
import secrets
import sys
import threading
import time
from typing import Any, Iterable, Optional, Union

from ._tap import McapStore, Tap
from .core import EvidenceRecorder

__all__ = ["DjiRecorder", "main"]

LINK, ALL = "dji:connection", "dji:messages"
# Field names in DJI's documents that hold a credential. Messages with one are signed but not written to the payload file.
SECRET = re.compile(r"secret|nonce|access_?key|token|password|app_key|app_license|credential", re.I)
# The same inside a text value: a livestream address (agentPassword=, token=), a signed link, user:password@host.
SECRET_TEXT = re.compile(r"(secret|access_?key\w*|token|password|passwd|pwd|signature)=|://[^/\s@]*:[^/\s@]*@", re.I)


def _has_secret(x: Any, depth: int = 0) -> bool:
    if isinstance(x, dict):
        return any(SECRET.search(str(k)) is not None or _has_secret(v, depth + 1) for k, v in x.items()) if depth < 20 else True
    if isinstance(x, list):
        return any(_has_secret(v, depth + 1) for v in x) if depth < 20 else True
    return isinstance(x, str) and SECRET_TEXT.search(x) is not None


class DjiRecorder:
    """Listens on the broker a DJI Cloud API setup uses and signs every message.

    serials: device and gateway serial numbers to follow; all of them if not given (the broker's rules may refuse that).
    keep: also keep the messages themselves in this MCAP file. operator: who runs the cloud side, if you know.
    """

    def __init__(self, rec: EvidenceRecorder, host: str, port: int = 1883, *, serials: Iterable[str] = (), username: Optional[str] = None,
                 password: Optional[str] = None, tls: bool = False, operator: str = "", keep: Union[str, McapStore, None] = None) -> None:
        self.tap = Tap(rec, keep)
        self._host, self._port = host, port
        sns = [s for s in serials if s]
        if any(c in s for s in sns for c in "+#/"):
            raise ValueError("a serial number cannot contain +, # or /")
        self._topics = [f"{p}/product/{s}/#" for s in sns or ["+"] for p in ("thing", "sys")]
        self._model = {"name": "dji-cloud-api", "operator": operator or "not given"}
        self._ready = threading.Event()
        self._error: Optional[str] = None
        self._stopping = self._down = self._listening = False
        self._heard: set[str] = set()
        self._latest: dict[str, Any] = {}
        self._orders: set[str] = set()
        self._answers: dict[str, str] = {}
        self._stick: dict[str, tuple[int, float]] = {}
        self.messages = 0
        # One id and a kept session let the broker hold QoS 1 messages through a short disconnect. The id is random: two
        # clients with the same one would keep throwing each other off.
        self._id, self._login, self._tls = f"vernot-{secrets.token_hex(8)}", (username, password), tls
        c = self._c = self._client(clean=False)
        c.reconnect_delay_set(1, 10)
        c.on_connect, c.on_subscribe, c.on_disconnect, c.on_message = self._connected, self._subscribed, self._disconnected, self._message
        self.tap.before_close(self.stop)

    # ---- the connection ----
    def _client(self, clean: bool) -> Any:
        import paho.mqtt.client as mqtt

        c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=self._id, clean_session=clean)
        if self._login[0]:
            c.username_pw_set(*self._login)
        if self._tls:
            c.tls_set()
        return c

    def _forget(self) -> None:
        """Asks the broker to drop the kept session, or it would go on queueing messages for a listener that is gone."""
        done = threading.Event()
        c = self._client(clean=True)
        c.on_connect = lambda *_: done.set()
        c.connect_timeout = 2.0
        try:
            c.connect(self._host, self._port, keepalive=30)
            c.loop_start()
            done.wait(2)
            c.disconnect()
            c.loop_stop()
        except (OSError, ValueError):  # the broker is away: its own expiry setting applies
            pass

    def start(self, timeout: float = 10.0) -> "DjiRecorder":
        """Connects and subscribes. Raises if the broker refuses, so a recording never starts deaf."""
        self._c.connect(self._host, self._port, keepalive=30)
        self._c.loop_start()
        if not self._ready.wait(timeout):
            self._error = self._error or "no answer from the broker"
        if self._error:
            self.tap.unknown(LINK, "not_connected")
            self._halt()
            raise ConnectionError(f"cannot listen on {self._host}:{self._port}: {self._error}")
        return self

    def _halt(self) -> None:
        self._stopping = True
        self._c.disconnect()
        self._c.loop_stop()
        if self._listening:
            self._forget()

    def stop(self) -> None:
        if self._stopping:
            return
        self._halt()
        for tid, topic in self._answers.items():
            if tid not in self._orders:
                self.tap.lost(topic, "answer_without_order")
        self._answers.clear()
        for t in self._topics:
            who = t[: -len("/#")]
            if t.startswith("thing/") and (who not in self._heard if "+" not in who else not self._heard):
                self.tap.unknown(who, "no_messages")

    def _connected(self, c: Any, _u: Any, _f: Any, code: Any, _p: Any = None) -> None:
        if code.is_failure:
            self._error = str(code)
            self._ready.set()
            return
        c.subscribe([(t, 1) for t in self._topics])

    def _subscribed(self, _c: Any, _u: Any, _mid: Any, codes: Any, _p: Any = None) -> None:
        refused = [t for t, r in zip(self._topics, codes) if r.is_failure]
        if refused:
            self._error = f"the broker refused {', '.join(refused)}"
            self.tap.unknown(LINK, "subscription_refused")
        else:
            self.tap.put(LINK, {"listening": self._topics, "again": self._down})
            if not self._ready.is_set():
                self.tap.unknown(ALL, "no_sequence_numbers")
            self._down, self._listening = False, True
        self._ready.set()

    def _disconnected(self, _c: Any, _u: Any, _f: Any, _code: Any, _p: Any = None) -> None:
        if not self._stopping and not self._down:
            self._down = True
            self.tap.unknown(LINK, "connection_lost")

    # ---- the messages ----
    def _message(self, _c: Any, _u: Any, m: Any) -> None:
        topic = "?"
        try:
            topic = m.topic
            self._note(topic, bytes(m.payload), m.retain, m.dup)
        except Exception as e:  # paho would drop it in silence
            self.tap._failed(topic, e)

    def _note(self, topic: str, raw: bytes, retained: bool, again: bool) -> None:
        self.messages += 1
        kind = topic.split("/", 3)[3] if topic.count("/") >= 3 else ""
        try:
            j = json.loads(raw)
        except (ValueError, RecursionError):
            j = None
        secret = j is None or _has_secret(j)  # what cannot be read may hold anything
        j = j if isinstance(j, dict) else {}
        data = j.get("data") if isinstance(j.get("data"), dict) else {}
        self._heard.add("/".join(topic.split("/", 3)[:3]))
        if retained:  # the broker's stored copy, sent some time before now
            self.tap.put(f"{topic}#retained", raw, secret=secret)
            return
        tid, method = str(j.get("tid") or ""), str(j.get("method") or "")
        if kind in ("services", "property/set") or kind == "drc/down" and method != "heart_beat" and self._new_stick(topic, method, data.get("seq", j.get("seq"))):
            what = method or ("set " + ", ".join(list(data)[:5]) if kind == "property/set" else "order")
            self.tap.order(topic, raw, context=list(self._latest.values()), model=self._model, secret=secret,
                           note=(what + (" (delivered again)" if again and tid in self._orders else ""))[:200])
            if tid:
                self._orders.add(tid)
            return
        ref = self.tap.put(topic, raw, secret=secret)
        if kind in ("osd", "state"):
            self._latest.pop(topic, None)
            self._latest[topic] = ref
            while len(self._latest) > 50:
                self._latest.pop(next(iter(self._latest)))
        elif kind in ("services_reply", "property/set_reply") and tid:
            self._answers[tid] = topic[: -len("_reply")]

    def _new_stick(self, topic: str, method: str, seq: Any) -> bool:
        """True if this is an order of its own. Joystick messages come many times a second: the first of a run counts."""
        if method not in ("stick_control", "drone_control"):  # DJI's current name for it, and the one it replaced
            return True
        now, last = time.monotonic(), self._stick.get(topic)
        if not isinstance(seq, int):
            seq = last[0] if last else 0
        self._stick[topic] = (seq, now)
        if last is not None and seq > last[0] + 1:
            self.tap.unknown(topic, "sequence_jump")
        return last is None or now - last[1] > 1.0 or seq < last[0]


# ---- the command line ----
def _record(a: Any) -> int:
    import signal

    from ._cli import missing, open_recording

    if missing("vernot-dji", {"paho": "vernot-evidence[dji]", "mcap": "vernot-evidence[dji]"}):
        return 2
    host, _, port = a.broker.partition(":")
    rec = open_recording(a.out + ".jsonl", a.name, key=a.key, run=a.run)
    try:
        d = DjiRecorder(rec, host, int(port or (8883 if a.tls else 1883)), serials=a.sn, username=a.user,
                        password=os.environ.get("DJI_MQTT_PASSWORD"), tls=a.tls, operator=a.operator, keep=a.out + ".mcap").start()
    except (OSError, ValueError) as e:
        print(f"vernot-dji: {e}", file=sys.stderr)
        rec.close()
        return 2
    done = threading.Event()
    for s in (signal.SIGINT, signal.SIGTERM):
        signal.signal(s, lambda *_: done.set())
    while not done.wait(0.5) and not rec.failed:
        pass
    out = rec.close()
    print(f"vernot-dji: {d.messages} messages, {out['records']} records, {d.tap.errors} could not be recorded", file=sys.stderr)
    return 2 if d.tap.errors else 0


def _seal(a: Any) -> int:
    from ._cli import open_recording
    from .files import seal_files

    rec = open_recording(a.out + ".jsonl", a.name, key=a.key, run=a.run)
    n = seal_files(rec, a.path, exclude=a.exclude)
    rec.close()
    print(f"vernot-dji: signed {n} files", file=sys.stderr)
    return 0


def _verify(a: Any) -> int:
    from ._cli import missing, read_peers, show_report
    from .core import verify_evidence
    from .files import check_files
    from .mcap_io import check_mcap

    log = a.out + ".jsonl"
    salt = a.salt or (log + ".salt" if os.path.exists(log + ".salt") else None)
    r = verify_evidence(log, read_peers(a.peers), run=a.run)
    kept = any(s.kind == "mcap" for s in r.samples.values())
    if kept and missing("vernot-dji", {"mcap": "vernot-evidence[dji]"}):
        return 2
    problems = check_mcap(a.out + ".mcap", r, salt) if kept else []
    return show_report(r, problems + (check_files(a.files, r, salt) if a.files else []))


def main(argv: Optional[list[str]] = None) -> int:
    import argparse

    ap = argparse.ArgumentParser(prog="vernot-dji", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("record", help="sign what passes through the broker, until Ctrl-C")
    r.add_argument("--broker", required=True, metavar="HOST[:PORT]"), r.add_argument("--sn", action="append", default=[], help="serial number to follow; repeatable; all if not given")
    r.add_argument("--user", help="broker user name; the password is read from DJI_MQTT_PASSWORD"), r.add_argument("--tls", action="store_true"), r.add_argument("--operator", default="")
    s = sub.add_parser("seal", help="sign flight record files after landing")
    s.add_argument("path"), s.add_argument("--exclude", action="append", default=[], metavar="NAME", help="a file in the folder to leave out; repeatable")
    for p in (r, s):
        p.add_argument("--out", required=True), p.add_argument("--name", default="dji"), p.add_argument("--key"), p.add_argument("--run")
    v = sub.add_parser("verify", help="exit 0 only if nothing is wrong and nothing may be missing")
    v.add_argument("out"), v.add_argument("--peers", required=True), v.add_argument("--run"), v.add_argument("--salt"), v.add_argument("--files", help="the sealed files, to compare")
    a = ap.parse_args(argv)
    return {"record": _record, "seal": _seal, "verify": _verify}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
