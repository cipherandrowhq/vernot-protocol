"""The platform adapters: what they record, what they admit to missing, and that they never stop the robot.
The same adapters run against the real software in tests/platforms/."""
import asyncio
import json
import os
import types

import pytest
from vernot import Vernot, create_identity, public_record

from vernot_evidence import EvidenceRecorder, verify_evidence
from vernot_evidence._tap import Tap, encode
from vernot_evidence.files import check_files, seal_files

np = pytest.importorskip("numpy")


class Run:
    def __init__(self, tmp_path):
        self.id, self.log, self.mcap = create_identity(), str(tmp_path / "run.jsonl"), str(tmp_path / "run.mcap")
        self.rec = EvidenceRecorder(Vernot(self.id, [], format="binary"), self.log, "bot")
        self.salt = self.log + ".salt"

    def report(self):
        if not self.rec._closed:
            self.rec.close()
        return verify_evidence(self.log, [public_record(self.id, "bot", "ops")])

    def decisions(self):
        with open(self.log) as f:
            return [r for r in map(json.loads, f) if r["k"] == "d"]


@pytest.fixture
def run(tmp_path):
    return Run(tmp_path)


def streams(r):
    return [s.stream for s in sorted(r.samples.values(), key=lambda s: s.index)]


# ---- shared ----
def test_encode_is_the_same_for_the_same_values():
    assert encode({"b": 1, "a": (1, 2)}) == encode({"a": [1, 2], "b": 1}) == b'{"a":[1,2],"b":1}'
    assert encode({2: "x", "a": 1}) and encode({"s": {3, 1}, "o": object, "n": float("nan")})
    big = np.array([1.5, 2], dtype=">f4")
    assert encode(big) == encode(big.astype("<f4")) == b'{"dtype":"<f4","shape":[2]}\n' + np.array([1.5, 2], "<f4").tobytes()
    assert encode(np.zeros((2, 3))) != encode(np.zeros((3, 2)))
    a = np.arange(6).reshape(2, 3)
    assert encode(a.T) == encode(a.T.copy())  # memory layout does not matter


def test_a_value_that_cannot_be_recorded_is_a_gap_not_an_error(run):
    class Bad:
        @property
        def __dict__(self):
            raise RuntimeError("no")

    t = Tap(run.rec)
    assert t.put("x", Bad()) is None and t.errors == 1
    r = run.report()
    assert r.status == "incomplete" and r.lost_by_stream == {"x": 1}


def test_a_dead_recorder_never_raises_and_never_reads_complete(run):
    t = Tap(run.rec)
    t.put("x", 1)
    run.rec.checkpoint()
    run.rec._f.close()
    assert t.put("x", 2) is None and t.order("y", 1, model={}) is None
    t.lost("x", "z"), t.unknown("x", "z")
    with pytest.raises(Exception):
        run.rec.close()
    assert verify_evidence(run.log, [public_record(run.id, "bot", "ops")]).status == "unfinished"


def test_kept_payloads_match_the_log_and_secrets_stay_out(run):
    pytest.importorskip("mcap")
    from vernot_evidence.mcap_io import check_mcap

    t = Tap(run.rec, run.mcap)
    for i in range(5):
        t.put("s", {"i": i})
        t.put("s", b"hunter2", secret=True)
    t.before_close(lambda: t.put("s", "last"))  # an adapter's closing record still gets into the file
    r = run.report()
    assert r.clean and check_mcap(run.mcap, r, run.salt) == []
    raw = open(run.mcap, "rb").read()
    assert b"hunter2" not in raw and b"last" in raw
    assert ("s#withheld", 4) in r.samples
    with open(run.mcap, "wb") as f:
        f.write(raw.replace(b'{"i":3}', b'{"i":9}'))
    assert check_mcap(run.mcap, r, run.salt)


def test_files_changed_missing_and_added(run, tmp_path):
    root = tmp_path / "data"
    (root / "sub").mkdir(parents=True)
    (root / "a.bin").write_bytes(b"x" * 10_000)
    (root / "sub" / "b").write_bytes(b"")
    (root / "c d.txt").write_text("hi")
    assert seal_files(run.rec, str(root)) == 3
    r = run.report()
    ok = lambda: check_files(str(root), r, run.salt)  # noqa: E731
    assert ok() == []
    (root / "sub" / "b").write_bytes(b"1")
    (root / "c d.txt").unlink()
    (root / "new").write_text("n")
    got = " | ".join(ok())
    assert "sub/b: changed" in got and "c d.txt" in got and "missing" in got and "new: not in the signed log" in got
    assert "salted" in check_files(str(root), r)[0]


def test_sealing_nothing_is_refused_and_the_log_does_not_seal_itself(run, tmp_path):
    (tmp_path / "empty").mkdir()
    with pytest.raises(ValueError):
        seal_files(run.rec, str(tmp_path / "empty"))
    (tmp_path / "f").write_text("x")
    assert seal_files(run.rec, str(tmp_path)) == 1
    (tmp_path / "f2").symlink_to("f")
    with pytest.raises(ValueError):
        seal_files(run.rec, str(tmp_path))  # a link could point anywhere


# ---- LeRobot ----
class Arm:
    """The parts of a LeRobot robot the adapter touches."""

    name = "arm"
    observation_features = {"j1.pos": float, "j2.pos": float, "top": (4, 4, 3)}
    action_features = {"j1.pos": float, "j2.pos": float}

    def __init__(self):
        self.k, self.fail = 0, None

    def get_observation(self):
        if self.fail == "read":
            raise ConnectionError("bus")
        self.k += 1
        return {"j1.pos": self.k * 0.1, "j2.pos": 1.0, "top": np.full((4, 4, 3), self.k, np.uint8)}

    def send_action(self, action):
        if self.fail == "send":
            raise ConnectionError("bus")
        return {n: min(v, 5.0) for n, v in action.items()}


def drive(robot, n):
    rows = []
    for _ in range(n):
        o = robot.get_observation()
        a = {"j2.pos": 9.0, "j1.pos": o["j1.pos"] * 2}
        robot.send_action(a)
        rows.append(([o["j1.pos"], o["j2.pos"]], [a["j1.pos"], a["j2.pos"]]))
    return rows


def write_dataset(root, episodes):
    pa, pq = pytest.importorskip("pyarrow"), pytest.importorskip("pyarrow.parquet")
    os.makedirs(root / "meta", exist_ok=True), os.makedirs(root / "data" / "chunk-000", exist_ok=True)
    ft = {k: {"dtype": "float32", "shape": [2], "names": ["j1.pos", "j2.pos"]} for k in ("observation.state", "action")}
    (root / "meta" / "info.json").write_text(json.dumps({"features": ft}))
    rows = [(e, i, s, a) for e, ep in enumerate(episodes) for i, (s, a) in enumerate(ep)]
    f32 = pa.list_(pa.float32(), 2)
    pq.write_table(pa.table({"episode_index": [r[0] for r in rows], "frame_index": [r[1] for r in rows],
                             "observation.state": pa.array([r[2] for r in rows], f32), "action": pa.array([r[3] for r in rows], f32)}),
                   root / "data" / "chunk-000" / "file-000.parquet")
    return str(root)


def test_lerobot_records_each_read_and_action(run):
    from vernot_evidence import lerobot

    arm = Arm()
    tap = lerobot.attach(arm, run.rec, model={"name": "act"})
    drive(arm, 3)
    r = run.report()
    assert r.clean and tap.errors == 0 and isinstance(arm, Arm)
    assert streams(r)[1:5] == ["observation.state", "observation.images.top", "action", "action.sent"]
    d = run.decisions()
    assert [x["model"] for x in d] == [{"name": "act"}] * 3
    assert [i["stream"] for i in d[2]["inputs"]] == ["observation.state", "observation.images.top", "action"]
    assert {i["seq"] for i in d[2]["inputs"]} == {2}
    assert r.samples[("action", 0)].sha256 != r.samples[("action.sent", 0)].sha256  # the driver's limit shows


def test_lerobot_failed_calls_still_raise_and_are_recorded(run):
    from vernot_evidence import lerobot

    arm = Arm()
    lerobot.attach(arm, run.rec)
    drive(arm, 1)
    for arm.fail, call in (("read", arm.get_observation), ("send", lambda: arm.send_action({"j1.pos": 0, "j2.pos": 0}))):
        with pytest.raises(ConnectionError):
            call()
    r = run.report()
    assert r.status == "incomplete" and r.lost_by_stream == {"observation.state": 1}
    assert ("robot.error", 1) in r.samples


def test_lerobot_odd_values_do_not_stop_the_robot(run):
    from vernot_evidence import lerobot

    arm = Arm()
    tap = lerobot.attach(arm, run.rec)
    assert arm.send_action({"j1.pos": 1.0, "extra": 2.0}) == {"j1.pos": 1.0, "extra": 2.0}
    assert tap.errors == 0 and run.report().clean


def test_lerobot_dataset_edits_are_found(run, tmp_path):
    pytest.importorskip("pyarrow")
    from vernot_evidence import lerobot

    arm = Arm()
    lerobot.attach(arm, run.rec)
    one = drive(arm, 6)
    drive(arm, 2)  # a reset phase nobody keeps
    two = drive(arm, 6)
    r = run.report()

    def check(name, *eps, **k):
        return lerobot.check_dataset(write_dataset(tmp_path / name, eps), r, run.salt, **k)

    assert check("same", one, two) == []
    assert check("later", two, episodes=[0]) == []
    edited = [(s, [a[0] + 0.01, a[1]]) if i == 3 else (s, a) for i, (s, a) in enumerate(one)]
    assert "frame 3" in check("edited", edited, two)[0]
    assert "removed" in check("cut", one[:2] + one[3:], two)[0]
    assert "moved" in check("swapped", two, one)[0]
    assert "repeated" in check("copied", one, one)[0]
    assert "not signed" not in check("same2", one, two) and "not in the dataset" in check("missing", one, episodes=[0, 1])[0]
    assert "unreadable" in lerobot.check_dataset(str(tmp_path / "nowhere"), r, run.salt)[0]


def test_lerobot_dataset_of_a_robot_that_stands_still(run, tmp_path):
    """Thousands of identical rows must neither confuse the check nor make it slow."""
    pytest.importorskip("pyarrow")
    from vernot_evidence import lerobot

    arm = Arm()
    arm.get_observation = lambda: {"j1.pos": 0.0, "j2.pos": 0.0}
    lerobot.attach(arm, run.rec)
    still = drive(arm, 3000)
    r = run.report()
    assert lerobot.check_dataset(write_dataset(tmp_path / "a", [still[:1500], still[1500:]]), r, run.salt) == []
    assert lerobot.check_dataset(write_dataset(tmp_path / "b", [still, still[:1]]), r, run.salt)


# ---- Gymnasium and Isaac Lab ----
def test_isaac_records_the_chosen_copies(run):
    gym = pytest.importorskip("gymnasium")
    from vernot_evidence.isaac import EvidenceEnv

    class Many(gym.Env):
        num_envs, observation_space, action_space = 3, gym.spaces.Box(-1, 1, (3, 2)), gym.spaces.Box(-1, 1, (3, 1))

        def reset(self, *, seed=None, options=None):
            return {"policy": np.arange(6.0).reshape(3, 2), "critic": {"x": np.zeros((3, 1))}}, {}

        def step(self, a):
            if a[0, 0] > 1:
                raise ValueError("out of range")
            return {"policy": np.ones((3, 2)), "critic": {"x": np.zeros((3, 1))}}, np.zeros(3), np.zeros(3, bool), np.zeros(3, bool), {}

    with pytest.raises(ValueError):
        EvidenceEnv(Many(), run.rec, env_ids=[3])
    env = EvidenceEnv(Many(), run.rec, model={"name": "ppo"}, env_ids=[2])
    env.reset(seed=1)
    env.step(np.zeros((3, 1)))
    with pytest.raises(ValueError):
        env.step(np.full((3, 1), 2.0))
    r = run.report()
    assert r.clean and env.tap.errors == 0
    names = set(streams(r))
    assert {"env2/observation.policy", "env2/observation.critic.x", "env2/action", "env2/reward", "env2/terminated", "env2/truncated", "env.error"} <= names
    assert not any(n.startswith("env0") for n in names)


# ---- Viam ----
def test_viam_reads_commands_and_failures(run):
    pytest.importorskip("viam")
    from vernot_evidence.viam import ViamRecorder

    class Pin:
        name = "11"

        async def set(self, high, **kw):
            self.v = high

    class Part:
        name = "base"

        async def get_readings(self, *, extra=None, timeout=None):
            return {"a": 1}

        async def move_straight(self, distance, velocity, *, timeout=None, **kw):
            if distance < 0:
                raise RuntimeError("blocked")

        async def stop(self, **kw):
            return None

        async def pin_by_name(self, name):
            return Pin()

        async def stream_ticks(self, x):
            return iter(())

        async def is_moving(self):
            raise TimeoutError("late")

    async def go():
        p = ViamRecorder(run.rec, operator="me").attach(Part())
        assert await p.get_readings() == {"a": 1}
        await p.move_straight(10, velocity=5, timeout=1)
        with pytest.raises(RuntimeError):
            await p.move_straight(-1, 5)
        await p.stop()
        await (await p.pin_by_name("11")).set(True)
        with pytest.raises(TimeoutError):
            await p.is_moving()
        await p.stream_ticks(1)

    asyncio.run(go())
    r = run.report()
    d = run.decisions()
    assert [x["note"] for x in d] == ["base.move_straight", "base.move_straight", "base.stop", "base/11.set", "base.stream_ticks"]
    assert d[0]["inputs"][0]["stream"] == "viam/base/get_readings" and d[0]["model"]["operator"] == "me"
    assert ("viam:failed", 1) in r.samples
    assert r.status == "incomplete" and r.loss_unknown == {"viam/base/stream_ticks": "stream_not_recorded"} and r.lost_by_stream == {"viam/base/is_moving": 1}


# ---- DJI ----
def dji(run, **k):
    pytest.importorskip("paho.mqtt")
    from vernot_evidence.dji import DjiRecorder

    d = DjiRecorder(run.rec, "nowhere", **k)
    d._subscribed(None, None, 1, [types.SimpleNamespace(is_failure=False)] * len(d._topics))
    d.send = lambda topic, body, retain=False, dup=False: d._message(None, None, types.SimpleNamespace(
        topic=topic, payload=body if isinstance(body, bytes) else json.dumps(body).encode(), retain=retain, dup=dup))
    return d


GW = "thing/product/GW1/"


def test_dji_is_never_complete_even_when_nothing_arrives(run):
    dji(run, serials=["GW1"])
    r = run.report()
    assert r.status == "incomplete"
    assert r.loss_unknown == {"dji:messages": "no_sequence_numbers", "thing/product/GW1": "no_messages"}


def test_dji_orders_answers_and_losses(run):
    d = dji(run)
    d.send("thing/product/DR1/osd", {"data": {"height": 10}})
    d.send(GW + "services", {"tid": "1", "method": "return_home", "data": None})
    d.send(GW + "services_reply", {"tid": "1", "method": "return_home", "data": {"result": 0}})
    d.send(GW + "services_reply", {"tid": "2", "method": "fly_to_point", "data": {"result": 0}})
    d.send(GW + "property/set", {"tid": "3", "data": {"night_lights_state": 1}})
    for s in (1, 2, 3, 7, 8):
        d.send(GW + "drc/down", {"method": "drone_control", "data": {"seq": s}})
    d.send(GW + "drc/down", {"method": "heart_beat", "seq": 1})
    d.send(GW + "drc/down", {"method": "drone_emergency_stop", "data": {}})
    for odd in (b"\xff\x00", b"[" * 5000, b"[]", b'{"data":[]}', b"{}"):
        d.send(GW + "osd", odd)
    d.send("thing/product", b"{}")
    d.send(GW + "services", {"tid": "0", "method": "cover_open"}, retain=True)
    d._disconnected(None, None, None, None)
    d._disconnected(None, None, None, None)
    r = run.report()
    assert d.tap.errors == 0, d.tap.last_error
    assert [x["note"] for x in run.decisions()] == ["return_home", "set night_lights_state", "drone_control", "drone_emergency_stop"]
    assert run.decisions()[0]["inputs"][0]["stream"] == "thing/product/DR1/osd"
    assert r.lost_by_stream == {GW + "services": 1}
    assert r.loss_unknown == {"dji:messages": "no_sequence_numbers", "dji:connection": "connection_lost", GW + "drc/down": "sequence_jump"}
    assert (GW + "services#retained", 0) in r.samples


def test_dji_credentials_are_signed_but_not_kept(run):
    pytest.importorskip("mcap")
    from vernot_evidence.mcap_io import check_mcap

    d = dji(run, keep=run.mcap)
    d.send(GW + "requests_reply", {"data": {"output": {"credentials": {"access_key_secret": "s3cr3t"}}}})
    d.send(GW + "services", {"tid": "1", "method": "drc_mode_enter", "data": {"mqtt_broker": {"password": "s3cr3t"}}})
    d.send(GW + "services", {"tid": "2", "method": "cover_open"})
    r = run.report()
    assert check_mcap(run.mcap, r, run.salt) == [] and b"s3cr3t" not in open(run.mcap, "rb").read()
    assert (GW + "requests_reply#withheld", 0) in r.samples and len(run.decisions()) == 2


def test_dji_refused_subscription_is_an_error(run):
    d = dji(run)
    d._subscribed(None, None, 2, [types.SimpleNamespace(is_failure=True)] * 2)
    assert "refused" in d._error and run.report().loss_unknown["dji:connection"] == "subscription_refused"


def test_dji_secrets_inside_text_and_unreadable_messages_are_not_kept(run):
    pytest.importorskip("mcap")
    d = dji(run, keep=run.mcap)
    for url in ("serverIP=1.2.3.4&agentPassword=s3cr3t&localPort=7060", "channel=1&token=s3cr3t", "rtsp://me:s3cr3t@10.0.0.2/live",
                "https://x.example/a.kmz?Expires=1&Signature=s3cr3t"):
        d.send(GW + "services", {"tid": url, "method": "live_start_push", "data": {"url": url}})
    d.send(GW + "services", b'{"password": "s3cr3t"')
    d.send(GW + "services", {"tid": "9", "method": "cover_open", "data": {"url": "https://x.example/plain"}})
    r = run.report()
    raw = open(run.mcap, "rb").read()
    assert b"s3cr3t" not in raw and b"x.example/plain" in raw
    assert streams(r).count(GW + "services#withheld") == 5


@pytest.mark.parametrize("top", [False, True])
def test_dji_stick_control_is_one_order_per_run_and_shows_jumps(run, top):
    d = dji(run)
    for s in (1, 2, 3, 9, 10):
        d.send(GW + "drc/down", {"method": "stick_control", "data": {"roll": 1024}, "seq": s} if top else {"method": "stick_control", "data": {"seq": s}})
    r = run.report()
    assert len(run.decisions()) == 1 and streams(r).count(GW + "drc/down") == 5
    assert r.loss_unknown[GW + "drc/down"] == "sequence_jump"


def test_dji_listeners_with_similar_run_names_do_not_share_an_id(tmp_path):
    pytest.importorskip("paho.mqtt")
    from vernot_evidence.dji import DjiRecorder

    ids = []
    for n in "ab":
        rec = EvidenceRecorder(Vernot(create_identity(), [], format="binary"), str(tmp_path / n), "d", run=f"2026-12-22-flight-dock-{n}")
        ids.append(DjiRecorder(rec, "nowhere")._id)
        rec.close()
    assert ids[0] != ids[1] and all(len(i) <= 23 for i in ids)  # 23: the most every MQTT 3.1.1 broker must take


# ---- found in review ----
def test_a_value_with_only_private_fields_is_a_gap(run):
    class Hidden:
        def __init__(self, v):
            self._v = v

    class Mixed(Hidden):
        x = property(lambda self: 1)

        def __init__(self):
            self._v, self.shown = 2, 3

    t = Tap(run.rec)
    assert t.put("x", {"a": Hidden(1)}) is None and t.errors == 1
    assert encode(Mixed()) == b'{"_not_recorded":["_v"],"shown":3}'


def test_threads_on_one_stream_do_not_look_like_a_clock_change(run):
    import threading

    pytest.importorskip("mcap")
    plain, kept = Tap(run.rec), Tap(run.rec, run.mcap)
    ts = [threading.Thread(target=lambda: [(plain.put("s", i), kept.put("k", i)) for i in range(1500)]) for _ in range(6)]
    [t.start() for t in ts], [t.join() for t in ts]
    r = run.report()
    assert r.clean and r.clock_steps == [] and len(r.samples) == 18_001


def test_sealing_a_folder_that_holds_the_recording_itself(run, tmp_path):
    pytest.importorskip("mcap")
    from vernot_evidence.mcap_io import check_mcap

    t = Tap(run.rec, run.mcap)
    t.put("s", 1)
    (tmp_path / "f").write_text("x"), (tmp_path / "notes").write_text("x")
    assert seal_files(run.rec, str(tmp_path), exclude=["notes"]) == 1
    r = run.report()
    assert check_files(str(tmp_path), r, run.salt) == [] and check_mcap(run.mcap, r, run.salt) == []
    assert {"file-left-out:run.jsonl", "file-left-out:run.mcap", "file-left-out:notes"} <= set(streams(r))
    (tmp_path / "later").write_text("x")
    assert check_files(str(tmp_path), r, run.salt) == ["later: not in the signed log (added later)"]


def test_a_folder_that_cannot_be_listed_is_not_passed_over(run, tmp_path, monkeypatch):
    root = tmp_path / "d"
    (root / "videos").mkdir(parents=True)
    (root / "a").write_text("x")
    seal_files(run.rec, str(root))
    real = os.scandir

    def scandir(p):
        if str(p).endswith("videos"):
            raise PermissionError(13, "no", str(p))
        return real(p)

    monkeypatch.setattr(os, "scandir", scandir)
    with pytest.raises(PermissionError):
        seal_files(run.rec, str(root))
    assert any("folder cannot be read" in p for p in check_files(str(root), run.report(), run.salt))


def test_a_recording_cut_off_is_unfinished_not_invalid(run, tmp_path, capsys):
    pytest.importorskip("mcap")
    from vernot_evidence._cli import show_report
    from vernot_evidence.mcap_io import check_mcap

    t = Tap(run.rec, run.mcap)
    for i in range(50):
        t.put("s", {"i": i})
    run.rec.checkpoint()
    for i in range(50, 60):
        t.put("s", {"i": i})
    run.rec._f.flush(), t.store._f.flush()
    log, mcap = str(tmp_path / "cut.jsonl"), str(tmp_path / "cut.mcap")
    open(log, "wb").write(open(run.log, "rb").read())
    raw = open(run.mcap, "rb").read()[:-7]
    open(mcap, "wb").write(raw)
    r = verify_evidence(log, [public_record(run.id, "bot", "ops")])
    assert r.status == "unfinished" and check_mcap(mcap, r, run.salt) == []
    assert show_report(r, check_files(str(tmp_path), r, run.salt)) == 1
    assert capsys.readouterr().out.startswith("unfinished:")
    open(mcap, "wb").write(raw.replace(b'{"i":7}', b'{"i":8}'))  # an edit to what was signed still shows
    assert check_mcap(mcap, r, run.salt)
    open(mcap, "wb").write(raw[: len(raw) // 2])
    assert any("missing" in p for p in check_mcap(mcap, r, run.salt))
    run.rec.close()


@pytest.mark.parametrize("held", ['{"openai": "x"}', "[{", "[1]"])
def test_someone_elses_keys_file_does_not_stop_a_recording(tmp_path, held):
    from vernot_evidence._cli import open_recording, read_peers

    (tmp_path / "keys.json").write_text(held)
    log = str(tmp_path / "a.jsonl")
    open_recording(log, "bot", key=str(tmp_path / "id.json")).close()
    assert (tmp_path / "keys.json").read_text() == held
    assert verify_evidence(log, read_peers(log + ".keys.json")).clean


def test_lerobot_depth_pictures_and_episode_ranges(run, tmp_path):
    pa, Image = pytest.importorskip("pyarrow"), pytest.importorskip("PIL.Image")
    import io

    import pyarrow.parquet as pq

    from vernot_evidence.lerobot import ACTION, IMAGES, STATE, _episodes, attach, check_dataset

    class Depth(Arm):
        observation_features = {"j.pos": float, "d": (3, 4, 1)}
        action_features = {"j.pos": float}

        def get_observation(self):
            self.n = getattr(self, "n", 0) + 1
            return {"j.pos": float(self.n), "d": np.full((3, 4, 1), self.n * 300, np.uint16)}

        def send_action(self, a):
            return a

    bot, rows = Depth(), []
    attach(bot, run.rec)
    for i in range(4):
        o = bot.get_observation()
        bot.send_action({"j.pos": 1.0 + i})
        b = io.BytesIO()
        Image.fromarray(o["d"][:, :, 0]).save(b, "PNG")
        rows.append({"episode_index": 0, "frame_index": i, STATE: [o["j.pos"]], ACTION: [1.0 + i], IMAGES + "d": {"bytes": b.getvalue()}})
    (tmp_path / "ds" / "data").mkdir(parents=True), (tmp_path / "ds" / "meta").mkdir()
    pq.write_table(pa.Table.from_pylist(rows), tmp_path / "ds" / "data" / "f.parquet")
    (tmp_path / "ds" / "meta" / "info.json").write_text(json.dumps({"features": {
        STATE: {"dtype": "float32"}, ACTION: {"dtype": "float32"}, IMAGES + "d": {"dtype": "image", "shape": [3, 4, 1]}}}))
    assert check_dataset(str(tmp_path / "ds"), run.report(), run.salt) == []
    assert _episodes("0-2,7") == [0, 1, 2, 7]


def test_formant_signs_the_contents_of_a_file_posted_by_path(run, tmp_path):
    pytest.importorskip("formant.protos.model.v1")
    from formant.protos.model.v1 import datapoint_pb2, media_pb2

    from vernot_evidence.formant import _Interceptor

    (tmp_path / "frame.jpg").write_bytes(b"picture")
    i = _Interceptor(Tap(run.rec), "")
    i.posted(datapoint_pb2.Datapoint(stream="front", tags={"url": "x"}, image=media_pb2.Image(url=str(tmp_path / "frame.jpg"))))
    i.posted(datapoint_pb2.Datapoint(stream="web", image=media_pb2.Image(url="https://x.example/a.jpg")))
    i.posted(datapoint_pb2.Datapoint(stream="raw", image=media_pb2.Image(raw=b"1")))
    r = run.report()
    assert r.samples[("formant/front#file", 0)].size == 7
    assert r.loss_unknown == {"formant/web": "linked_file_not_recorded"}


def test_viam_nested_pictures_callbacks_and_attaching_twice(run):
    pytest.importorskip("viam.services.vision")
    from viam.components.input import Control, Event, EventType
    from viam.media.video import CameraMimeType, ViamImage
    from viam.services.vision import CaptureAllResult

    from vernot_evidence.viam import ViamRecorder

    class Eye:
        name = "eye"
        n = 0

        async def capture_all_from_camera(self, camera_name, **kw):
            Eye.n += 1
            return CaptureAllResult(image=ViamImage(b"pic%d" % Eye.n, CameraMimeType.VIAM_RAW_DEPTH), extra={})

    class Pad:
        name = "pad"

        def register_control_callback(self, control, triggers, function, **kw):
            self.f = function

    v, got = ViamRecorder(run.rec), []
    eye, pad = v.attach(v.attach(Eye())), v.attach(Pad())
    pad.register_control_callback(Control.ABSOLUTE_X, [EventType.ALL_EVENTS], got.append)
    pad.register_control_callback(Control.ABSOLUTE_X, [EventType.ALL_EVENTS], pad.f)  # as the SDK does after a reconnect
    pad.f(Event(1.0, EventType.POSITION_CHANGE_ABSOLUTE, Control.ABSOLUTE_X, 0.5))
    asyncio.run(eye.capture_all_from_camera("c")), asyncio.run(eye.capture_all_from_camera("c"))
    r = run.report()
    assert v.tap.errors == 0, v.tap.last_error
    shas = [s.sha256 for s in r.samples.values() if s.stream == "viam/eye/capture_all_from_camera"]
    assert len(shas) == 2 and shas[0] != shas[1] and all(s.size > 60 for s in r.samples.values() if "capture_all" in s.stream)
    assert len(got) == 1 and streams(r).count("viam/pad/event") == 1
    assert r.loss_unknown == {"viam/pad/event": "no_sequence_numbers"}


def test_viam_two_signed_sensors_on_one_source_keep_separate_logs(tmp_path):
    pytest.importorskip("viam.components.sensor")
    from viam.components.sensor import Sensor
    from viam.proto.app.robot import ComponentConfig
    from viam.utils import dict_to_struct

    from vernot_evidence.viam import _sensor_model

    class Lidar(Sensor):
        async def get_readings(self, *, extra=None, timeout=None, **kw):
            return {"d": 1.0}

    src, model = Lidar("lidar"), _sensor_model()
    conf = lambda n: ComponentConfig(name=n, attributes=dict_to_struct({"sensor": "lidar", "log_dir": str(tmp_path / n)}))  # noqa: E731
    a, b = (model.new(conf(n), {Sensor.get_resource_name("lidar"): src}) for n in ("a", "b"))
    assert asyncio.run(a.get_readings()) == {"d": 1.0}
    asyncio.run(a.close()), asyncio.run(b.close())
    lines = {n: next((tmp_path / n).glob("*.jsonl")).read_text().count("/get_readings") for n in "ab"}
    assert lines == {"a": 1, "b": 0}


def test_a_missing_package_is_named_before_a_log_is_started(tmp_path, monkeypatch, capsys):
    import importlib.util

    from vernot_evidence import dji, lerobot

    real = importlib.util.find_spec
    monkeypatch.setattr(importlib.util, "find_spec", lambda name, *a: None if name in ("paho", "mcap", "lerobot", "pyarrow") else real(name, *a))
    assert dji.main(["record", "--broker", "127.0.0.1:1", "--out", str(tmp_path / "flight")]) == 2
    assert capsys.readouterr().err.count("pip install 'vernot-evidence[dji]'") == 1
    assert lerobot.main(["record", f"--vernot.log={tmp_path / 'run.jsonl'}", "--robot.type=x"]) == 2
    assert "pip install 'lerobot'" in capsys.readouterr().err
    assert lerobot.main(["verify", str(tmp_path / "run.jsonl"), "--peers", "keys.json", "--dataset", "d"]) == 2
    assert "pip install 'pyarrow'" in capsys.readouterr().err
    assert list(tmp_path.iterdir()) == []
