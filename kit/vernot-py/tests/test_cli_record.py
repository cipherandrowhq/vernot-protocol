# SPDX-License-Identifier: Apache-2.0
"""`vernot stamp`, `vernot verify record` and `vernot snapshot pull` in the Python command.

The stamper and the HTTP fetch are injected (CliDeps), so nothing here uses the network. The
snapshot tests build a real signed revocation log and a registry signed key record in Python."""
import base64
import hashlib
import json
import os
import time


from vernot import create_identity, mldsa44
from vernot.cli import CliDeps, main
from vernot.identity_file import load_or_create_identity
from vernot.jcs import jcs
from vernot.message import iso_ms
from vernot.offline_verify import load_trust
from vernot.receipts import CHECKPOINT_CONTEXT, leaf_hash, node_hash
from vernot.registry_feed import REGISTRY_SIG_CONTEXT
from vernot.stamp import StampOutcome
from vernot.verify import b64url

API_KEY = "test-key"
ORIGIN = "vernot.dev/revocations"


def run(args, deps=None):
    out, err = [], []
    code = main(args, out.append, err.append, deps)
    return code, "\n".join(out), "\n".join(err)


class FakeStamper:
    def __init__(self, outcome):
        self.outcome, self.calls, self.closed, self.cfg = outcome, [], False, None

    def stamp(self, wire, blind=None, signer_public_key=None):
        self.calls.append((bytes(wire), blind, signer_public_key))
        return self.outcome

    def close(self, timeout_s=10.0):
        self.closed = True
        return 0


def stamper_deps(outcome, env=None):
    fake = FakeStamper(outcome)

    def make(api_url, api_key):
        fake.cfg = (api_url, api_key)
        return fake
    return fake, CliDeps(env={"VERNOT_API_KEY": API_KEY} if env is None else env, stamper=make)


def files(tmp_path, **named):
    d = tmp_path / "files"
    d.mkdir(exist_ok=True)
    for n, b in named.items():
        (d / n).write_bytes(b)
    return d


def b64(b):
    return base64.b64encode(b).decode()


def trust_json(tmp_path, signer_pk=None, **extra):
    att_pk, _ = mldsa44.keygen()
    log_pk, _ = mldsa44.keygen()
    t = {"attester": {"public_key": b64(att_pk)}, "receipt_log": {"origin": "vernot.dev/log", "public_key": b64(log_pk)}, **extra}
    if signer_pk is not None:
        t["signers"] = [{"public_key": b64(signer_pk)}]
    p = tmp_path / "trust.json"
    p.write_text(json.dumps(t))
    return p


# ─── vernot stamp ──────────────────────────────────────────────────────────

def test_stamp_stamped_blind_by_default(tmp_path):
    d = files(tmp_path, **{"call.wav": b"\x01\x02\x03", "call.txt": b"Agent: hello"})
    ident = tmp_path / "id.json"
    fake, deps = stamper_deps(StampOutcome("stamped", receipt={"r": 1}))
    code, out, err = run(["stamp", str(d / "call.wav"), str(d / "call.txt"), "--identity", str(ident)], deps)
    assert code == 0, err
    me = json.loads(ident.read_text())["key_id"]
    bundle_path = d / "call.wav.vernot-record.json"
    assert out == f"stamped 2 files as one bundle, key {me}: {bundle_path}"
    b = json.loads(bundle_path.read_text())
    assert b["stamp"] == {"status": "stamped", "receipt": {"r": 1}}
    assert [i["name"] for i in b["manifest"]["items"]] == ["call.wav", "call.txt"]
    assert [i["kind"] for i in b["manifest"]["items"]] == ["recording", "transcript"]
    assert b["manifest"]["items"][0]["sha256"] == hashlib.sha256(b"\x01\x02\x03").hexdigest()
    assert len(fake.calls) == 1 and fake.calls[0][1] is True and fake.closed
    assert fake.cfg == ("https://api.vernot.dev", API_KEY)
    # The bundle holds no file content.
    assert "Agent: hello" not in bundle_path.read_text()


def test_stamp_not_stamped_saves_the_bundle_and_exits_1(tmp_path):
    d = files(tmp_path, **{"a.txt": b"x"})
    out_path = tmp_path / "b.json"
    _, deps = stamper_deps(StampOutcome("rejected", reason="key_unknown"),
                           env={"VERNOT_API_KEY": API_KEY, "VERNOT_API_URL": "https://example.test"})
    code, out, err = run(["stamp", str(d / "a.txt"), "--identity", str(tmp_path / "id.json"), "--out", str(out_path)], deps)
    assert code == 1 and out == ""
    assert err == f"signed 1 file as one bundle but not stamped (rejected, key_unknown); the bundle is saved at {out_path} with no receipt\n" \
                  f"VERNOT Cloud stamps only keys your account registered. Delete {out_path}, then run the same command with --register and a name for this key, " \
                  "for example --register my-agent. The API key needs the keys scope."
    assert json.loads(out_path.read_text())["stamp"]["status"] == "rejected"


def test_stamp_no_stamp_signs_only_and_needs_no_api_key(tmp_path):
    d = files(tmp_path, **{"a.txt": b"x"})
    fake, deps = stamper_deps(StampOutcome("stamped"), env={})
    code, out, err = run(["stamp", str(d / "a.txt"), "--identity", str(tmp_path / "id.json"), "--no-stamp"], deps)
    assert code == 0, err
    assert out.startswith("signed 1 file as one bundle (not stamped), key ")
    assert "stamp" not in json.loads((d / "a.txt.vernot-record.json").read_text())
    assert fake.calls == []
    deps.env, deps.cwd = {"VERNOT_CONFIG_DIR": str(tmp_path)}, str(tmp_path)
    code, _, err = run(["stamp", str(d / "a.txt"), "--identity", str(tmp_path / "id.json")], deps)
    assert code == 2 and "npx create-vernot-app --cloud to sign in" in err and "VERNOT_API_KEY" in err and "--no-stamp" in err


def test_stamp_uses_the_key_a_browser_sign_in_saved(tmp_path):
    live, test = "vn_live_" + "a" * 43, "vn_test_" + "b" * 43
    d, cfg, cwd = files(tmp_path, **{"a.txt": b"x"}), tmp_path / "cfg", tmp_path / "cwd"
    cfg.mkdir()
    (cwd / ".vernot").mkdir(parents=True)

    def stamp(**env):
        used = []
        fake, deps = stamper_deps(StampOutcome("stamped"), env={"VERNOT_CONFIG_DIR": str(cfg), **env})
        deps.cwd, deps.stamper = str(cwd), lambda url, key: used.append(key) or fake
        out = cwd / "b.json"
        code, text, err = run(["stamp", str(d / "a.txt"), "--identity", str(tmp_path / "id.json"), "--out", str(out)], deps)
        out.unlink(missing_ok=True)
        assert "vn_live_" not in text + err and "vn_test_" not in text + err
        return code, used, err

    (cwd / ".vernot" / "api-key").write_text(live + "\n")
    assert stamp()[:2] == (0, [live])
    (cfg / "api-key").write_text(test + "\n")
    assert stamp() == (0, [test], f"using the API key saved in {cfg / 'api-key'} (Test)")
    assert stamp(VERNOT_API_KEY=live) == (0, [live], "")
    # A saved key goes only to VERNOT Cloud or this computer.
    for url in ("https://api.example.invalid", "https://api.vernot.dev.example.invalid", "https://api.vernot.dev@example.invalid", "https://api.vernot.dev:8443", "::"):
        assert stamp(VERNOT_API_URL=url)[:2] == (2, [])
    (cfg / "api-key").write_text(test[:20] + "\n" + test[20:])
    code, used, err = stamp()
    assert (code, used) == (2, []) and str(cfg / "api-key") in err


def test_stamp_refuses_duplicate_names_and_overwrite(tmp_path):
    d1 = files(tmp_path, **{"a.txt": b"1"})
    d2 = tmp_path / "other"
    d2.mkdir()
    (d2 / "a.txt").write_bytes(b"2")
    _, deps = stamper_deps(StampOutcome("stamped"))
    code, _, err = run(["stamp", str(d1 / "a.txt"), str(d2 / "a.txt"), "--no-stamp"], deps)
    assert code == 2 and err == "two files are named a.txt: a bundle lists files by name, so rename one"
    taken = tmp_path / "taken.json"
    taken.write_text("keep me")
    code, _, err = run(["stamp", str(d1 / "a.txt"), "--no-stamp", "--identity", str(tmp_path / "id.json"), "--out", str(taken)], deps)
    assert code == 2 and err == f"{taken} already exists; pass another --out"
    assert taken.read_text() == "keep me"


def test_stamp_scope_skips_kinds_and_bad_usage(tmp_path):
    d = files(tmp_path, **{"a.wav": b"1"})
    fake, deps = stamper_deps(StampOutcome("stamped"))
    args = ["stamp", str(d / "a.wav"), "--kind", "recording", "--scope", "conversation", "--identity", str(tmp_path / "id.json")]
    code, out, err = run(args, deps)
    assert code == 1 and out == ""
    assert err == 'skipped a.wav: scope "conversation" leaves out kind recording\nnothing to stamp: scope "conversation" leaves out every file'
    assert fake.calls == [] and not (d / "a.wav.vernot-record.json").exists()
    assert run(["stamp", str(d / "a.wav"), "--kind", "video"], deps)[0] == 2
    assert run(["stamp", str(d / "a.wav"), "--scope", "all"], deps)[0] == 2
    assert run(["stamp"], deps)[0] == 2
    assert run(["stamp", str(d / "missing.wav"), "--no-stamp"], deps)[0] == 2
    code, _, err = run(["stamp", str(d / "a.wav"), "--files", "x"], deps)
    assert code == 2 and err.startswith("unknown option --files for stamp")


# ─── vernot verify record ──────────────────────────────────────────────────

def signed_bundle(tmp_path, **named):
    d = files(tmp_path, **named)
    ident = tmp_path / "id.json"
    code, _, err = run(["stamp", *[str(d / n) for n in named], "--no-stamp", "--identity", str(ident), "--out", str(tmp_path / "b.json")], CliDeps(env={}))
    assert code == 0, err
    from vernot.identity_file import load_or_create_identity
    me = load_or_create_identity(ident)
    return d, tmp_path / "b.json", trust_json(tmp_path, me.public_key), me


def test_verify_record_ok_and_edited_file_fails(tmp_path):
    d, b, t, me = signed_bundle(tmp_path, **{"a.txt": b"hello", "b.bin": b"\x00\x01"})
    code, out, err = run(["verify", "record", str(b), "--files", str(d), "--trust", str(t)])
    assert code == 0, err
    lines = out.split("\n")
    assert lines[:2] == ["a.txt  ok", "b.bin  ok"]
    assert lines[2].startswith(f"record ok: signed by {me.key_id} at ") and lines[2].endswith(", not stamped (no receipt: the signer's own time only)")
    (d / "a.txt").write_bytes(b"hellO")
    code, out, _ = run(["verify", "record", str(b), "--files", str(d), "--trust", str(t)])
    assert code == 1
    assert out.split("\n") == ["a.txt  content differs from the stamped file", "b.bin  ok",
                               "record failed: a.txt: content differs from the stamped file"]
    code, _, _ = run(["verify", "record", str(b), "--files", str(d), "--trust", str(t), "--require-stamped"])
    assert code == 1


def test_verify_record_never_opens_an_unsafe_name(tmp_path, monkeypatch):
    from vernot import Vernot
    from vernot.record import stamp_record
    d, _, t, me = signed_bundle(tmp_path, **{"a.txt": b"hello"})
    (tmp_path / "secret").write_bytes(b"s")
    for bad in ["../secret", ".hidden", "sub/a.txt", "a\\b"]:
        signed = stamp_record(Vernot(me, []), [{"name": bad, "kind": "file", "bytes": b"s"}], scope="everything").bundle
        b = tmp_path / "unsafe.json"
        b.write_text(json.dumps(signed))
        opened = []
        real = open

        def spy(p, *a, **k):
            opened.append(str(p))
            return real(p, *a, **k)
        monkeypatch.setattr("builtins.open", spy)
        code, out, _ = run(["verify", "record", str(b), "--files", str(d), "--trust", str(t), "--allow-missing"])
        monkeypatch.setattr("builtins.open", real)
        assert code == 1
        assert out.split("\n") == [f"{bad}  unsafe name, not opened", f"record failed: {bad}: unsafe name, not opened"]
        assert opened == [str(t), str(b)], opened


def test_verify_record_allow_missing_and_json(tmp_path):
    d, b, t, me = signed_bundle(tmp_path, **{"a.txt": b"hello", "b.txt": b"world"})
    os.remove(d / "b.txt")
    code, out, _ = run(["verify", "record", str(b), "--files", str(d), "--trust", str(t)])
    assert code == 1 and "b.txt  file not provided" in out
    code, out, _ = run(["verify", "record", str(b), "--files", str(d), "--trust", str(t), "--allow-missing"])
    assert code == 0 and "b.txt  file not provided" in out and "record ok" in out
    code, out, _ = run(["verify", "record", str(b), "--files", str(d), "--trust", str(t), "--allow-missing", "--json"])
    j = json.loads(out)
    assert code == 0 and list(j) == ["ok", "problems", "signer", "signedAt", "stamped", "items", "feed_checked_at", "warnings"]
    assert j["ok"] is True and j["signer"] == me.key_id and j["stamped"] is False
    assert j["items"] == [{"name": "a.txt", "kind": "transcript", "ok": True},
                          {"name": "b.txt", "kind": "transcript", "ok": False, "reason": "file not provided"}]
    assert run(["verify", "record", str(b), "--files", str(d)])[0] == 2
    assert run(["verify", "record", str(b), "--files", str(d), "--trust", str(tmp_path / "none.json")])[0] == 2


# ─── vernot snapshot pull ──────────────────────────────────────────────────

def _mth(leaves):
    if not leaves:
        return hashlib.sha256(b"").digest()
    if len(leaves) == 1:
        return leaves[0]
    k = 1
    while k * 2 < len(leaves):
        k *= 2
    return node_hash(_mth(leaves[:k]), _mth(leaves[k:]))


def _path(m, leaves):
    if len(leaves) == 1:
        return []
    k = 1
    while k * 2 < len(leaves):
        k *= 2
    if m < k:
        return _path(m, leaves[:k]) + [_mth(leaves[k:])]
    return _path(m - k, leaves[k:]) + [_mth(leaves[:k])]


def _checkpoint(log_pk, log_seed, size, root, t):
    body = f"{ORIGIN}\n{size}\n{b64(root)}\nvernot-time {t}\n"
    sig = mldsa44.sign(body.encode(), log_seed, CHECKPOINT_CONTEXT)
    return f"{body}\n— {ORIGIN} {b64(hashlib.sha256(log_pk).digest()[:4] + sig)}\n"


class Registry:
    """A revocation log and a registry signer, serving GET like api.vernot.dev."""

    def __init__(self, revoke):
        self.log_pk, self.log_seed = mldsa44.keygen()
        self.reg_pk, self.reg_seed = mldsa44.keygen()
        now = iso_ms(int(time.time() * 1000))
        self.entries = [jcs({"type": "revocation", "key_id": k, "revoked_at": now}) for k in revoke]
        leaves = [leaf_hash(e.encode()) for e in self.entries]
        root = _mth(leaves)
        cp = _checkpoint(self.log_pk, self.log_seed, len(leaves), root, now)
        self.pages = {0: {"since": 0, "checkpoint": cp, "entries": [
            {"index": i, "entry": e, "proof": [h.hex() for h in _path(i, leaves)]} for i, e in enumerate(self.entries)]},
            len(leaves): {"since": len(leaves), "checkpoint": cp, "entries": [], "consistency": []}}
        self.records = {}
        self.calls = []

    def add_signer(self, pk):
        kid = hashlib.sha256(pk).hexdigest()
        rec = {"key_id": kid, "public_key": b64url(pk), "algorithm": "ML-DSA-44", "agent_id": "a", "owner": "o",
               "registered_at": "2026-01-01T00:00:00.000Z"}
        issued = iso_ms(int(time.time() * 1000))
        sig = mldsa44.sign(jcs({"record": rec, "issued_at": issued}).encode(), self.reg_seed, REGISTRY_SIG_CONTEXT)
        self.records[kid] = {"record": rec, "issued_at": issued, "signature": b64url(sig)}
        return kid

    def fetch(self, url, headers):
        self.calls.append((url, dict(headers)))
        base = "https://api.vernot.dev/api/vernot/"
        assert url.startswith(base)
        path = url[len(base):]
        if path.startswith("revocations?since="):
            if headers.get("X-API-Key") != API_KEY:
                return 401, b"{}"
            page = self.pages.get(int(path.split("=")[1]))
            return (200, json.dumps(page).encode()) if page else (404, b"{}")
        kid = path.split("/")[1].split("?")[0]
        return (200, json.dumps(self.records[kid]).encode()) if kid in self.records else (404, b"{}")

    def trust(self, tmp_path):
        return trust_json(tmp_path, registry={"public_key": b64(self.reg_pk)},
                          revocation_log={"origin": ORIGIN, "public_key": b64(self.log_pk)})


def test_snapshot_pull_writes_a_snapshot_that_verify_accepts(tmp_path):
    revoked = create_identity()
    reg = Registry([revoked.key_id, "f" * 64])
    signer = create_identity()
    kid = reg.add_signer(signer.public_key)
    t = reg.trust(tmp_path)
    out_path = tmp_path / "snap.json"
    deps = CliDeps(env={"VERNOT_API_KEY": API_KEY}, fetch=reg.fetch)
    code, out, err = run(["snapshot", "pull", "--trust", str(t), "--signer", kid, "--out", str(out_path)], deps)
    assert code == 0, err
    snap = json.loads(out_path.read_text())
    cp_time = reg.pages[0]["checkpoint"].split("\n")[3].split(" ")[1]
    assert out == f"saved registry snapshot dated {cp_time}: 2 revocations, 1 signer record: {out_path}"
    assert len(snap["revocation_feed"]) == 2 and snap["signers"] == [reg.records[kid]]
    # Pages until an empty one; only the feed carries the API key.
    assert [c[0].rsplit("/", 1)[1] for c in reg.calls] == ["revocations?since=0", "revocations?since=2", f"{kid}?signed=1"]
    assert reg.calls[2][1] == {}
    # The saved snapshot is what `vernot verify --snapshot --max-age` takes.
    rd, wd = tmp_path / "receipts", tmp_path / "wires"
    rd.mkdir()
    wd.mkdir()
    code, out, err = run(["verify", "dir", str(rd), "--wires", str(wd), "--trust", str(t), "--snapshot", str(out_path), "--max-age", "1h"])
    assert code == 0, err
    assert out.startswith("0 receipts:")
    tr = load_trust(json.loads(t.read_text()), snapshot=snap, max_age_ms=3_600_000)
    assert kid in tr.signers and tr.feed_checked_at == cp_time
    # Refuses to overwrite.
    assert run(["snapshot", "pull", "--trust", str(t), "--out", str(out_path)], deps) == (2, "", f"{out_path} already exists; pass another --out")


def test_snapshot_pull_refuses_a_tampered_feed(tmp_path):
    reg = Registry(["a" * 64, "b" * 64])
    page = reg.pages[0]
    page["entries"][1]["entry"] = jcs({"type": "revocation", "key_id": "c" * 64, "revoked_at": "2026-01-01T00:00:00.000Z"})
    t = reg.trust(tmp_path)
    out_path = tmp_path / "snap.json"
    code, out, err = run(["snapshot", "pull", "--trust", str(t), "--out", str(out_path)], CliDeps(env={"VERNOT_API_KEY": API_KEY}, fetch=reg.fetch))
    assert code == 1 and out == ""
    assert err.startswith("pulled snapshot refused: snapshot: revocation_feed")
    assert not out_path.exists()


def test_snapshot_pull_usage_and_api_key(tmp_path):
    reg = Registry([])
    t = reg.trust(tmp_path)
    o = str(tmp_path / "s.json")
    code, _, err = run(["snapshot", "pull", "--trust", str(t), "--out", o], CliDeps(env={}, fetch=reg.fetch))
    assert code == 2 and "the revocation feed needs an API key" in err and "VERNOT_API_KEY" in err
    assert reg.calls == []
    deps = CliDeps(env={"VERNOT_API_KEY": API_KEY}, fetch=reg.fetch)
    code, _, err = run(["snapshot", "pull", "--trust", str(t), "--signer", "ABC", "--out", o], deps)
    assert code == 2 and err == "--signer must be a key_id (64 lowercase hex characters): ABC"
    assert run(["snapshot", "pull", "--out", o], deps)[0] == 2
    (tmp_path / "bare").mkdir()
    bare = trust_json(tmp_path / "bare")
    code, _, err = run(["snapshot", "pull", "--trust", str(bare), "--out", o], deps)
    assert code == 2 and err.startswith("trust.json must pin the registry and revocation_log keys")
    # An HTTP error stops the pull with exit 1.
    code, _, err = run(["snapshot", "pull", "--trust", str(t), "--out", o], CliDeps(env={"VERNOT_API_KEY": "wrong"}, fetch=reg.fetch))
    assert code == 1 and err == "cannot pull the snapshot: GET /api/vernot/revocations?since=0: HTTP 401"


def test_usage_lists_the_new_commands():
    code, out, err = run(["--help"])
    assert code == 0 and not err
    for line in ["vernot stamp <file>...", "vernot verify record <bundle.json>", "vernot snapshot pull --trust <trust.json>"]:
        assert line in out


def test_infer_kind_from_extension():
    from vernot import infer_kind
    assert [infer_kind(n) for n in ["a.WAV", "a.mp3", "a.txt", "a.vtt", "a.eml", "a.pdf", "noext"]] == \
        ["recording", "recording", "transcript", "transcript", "message", "file", "file"]


def _register_args(tmp_path, *extra):
    d = files(tmp_path, **{"CA7.txt": b"hello"})
    return ["stamp", str(d / "CA7.txt"), "--identity", str(tmp_path / "id.json"), "--out", str(tmp_path / "reg.json"), *extra]


def test_stamp_names_the_next_step_for_an_unregistered_key(tmp_path):
    _, deps = stamper_deps(StampOutcome(status="rejected", reason="key_unknown"))
    code, _, err = run(_register_args(tmp_path), deps)
    assert code == 1 and "--register my-agent" in err and "keys scope" in err


def test_stamp_register_adds_the_key_first(tmp_path):
    fake, deps = stamper_deps(StampOutcome(status="stamped"))
    calls = []

    def register(api_url, api_key, identity, agent_id):
        calls.append((api_key, agent_id, len(fake.calls)))
        return {"status": "registered", "key_id": identity.key_id, "record": {}}
    deps.register = register
    code, out, _ = run(_register_args(tmp_path, "--register", "front-desk"), deps)
    assert code == 0 and calls == [(API_KEY, "front-desk", 0)] and "as front-desk" in out


def test_stamp_register_failure_signs_nothing(tmp_path):
    fake, deps = stamper_deps(StampOutcome(status="stamped"))
    deps.register = lambda *a: {"status": "failed", "key_id": "x", "http_status": 403, "error": "scope_required", "next": "Make a key with the keys scope."}
    code, _, err = run(_register_args(tmp_path, "--register", "front-desk"), deps)
    assert code == 1 and "scope_required" in err and fake.calls == [] and not os.path.exists(tmp_path / "reg.json")


def test_register_needs_a_stamp(tmp_path):
    code, _, _ = run(_register_args(tmp_path, "--register", "x", "--no-stamp"))
    assert code == 2


# ─── verify record --get-signer ────────────────────────────────────────────

def test_verify_record_get_signer(tmp_path):
    d, b, _, me = signed_bundle(tmp_path, **{"a.txt": b"hello"})
    reg_pk, reg_seed = mldsa44.keygen()
    _, other_seed = mldsa44.keygen()
    t = trust_json(tmp_path, registry={"public_key": b64(reg_pk)})
    args = ["verify", "record", str(b), "--files", str(d), "--trust", str(t)]

    def record(seed):
        rec = {"key_id": me.key_id, "public_key": b64url(me.public_key), "algorithm": "ML-DSA-44", "agent_id": "a", "owner": "o",
               "registered_at": "2026-01-01T00:00:00.000Z"}
        issued = iso_ms(int(time.time() * 1000))
        return {"record": rec, "issued_at": issued, "signature": b64url(mldsa44.sign(jcs({"record": rec, "issued_at": issued}).encode(), seed, REGISTRY_SIG_CONTEXT))}
    asked = []

    def cloud(body, status=200):
        def fetch(url, headers):
            asked.append((url, dict(headers)))
            return status, json.dumps(body).encode()
        return CliDeps(env={}, fetch=fetch)

    code, out, err = run(args, cloud(record(reg_seed)))
    assert code == 1 and asked == []  # offline unless asked
    assert "key_unknown" in out and me.key_id in err and "--get-signer" in err
    code, out, err = run([*args, "--get-signer"], cloud(record(reg_seed)))
    assert code == 0 and err == "" and f"record ok: signed by {me.key_id}" in out
    assert asked == [(f"https://api.vernot.dev/api/vernot/public-keys/{me.key_id}?signed=1", {})]
    for body, status, says in [(record(other_seed), 200, "not signed by the registry key"), ({"public_key": b64(me.public_key)}, 200, "not signed by the registry key"),
                               ({}, 404, "has no record of the key")]:
        code, out, err = run([*args, "--get-signer"], cloud(body, status))
        assert code == 1 and says in err and "record ok" not in out
    code, _, err = run(["verify", "record", str(b), "--files", str(d), "--trust", str(tmp_path / "none.json")])
    assert code == 2 and "curl -o trust.json https://api.vernot.dev/api/vernot/trust-keys" in err


# ─── vernot stamp signs as an agent that setup registered here ─────────────

LIVE, TEST, OTHER = "vn_live_" + "a" * 43, "vn_test_" + "b" * 43, "vn_live_" + "c" * 43


class Computer:
    def __init__(self, tmp_path, agents, keys):
        self.home, self.cfg, self.cwd, self.ids, self.n = tmp_path / "home", tmp_path / "cfg", tmp_path / "cwd", {}, 0
        self.cfg.mkdir()
        self.cwd.mkdir()
        (self.cwd / "a.txt").write_bytes(b"hello")
        for side, name in agents:
            f = self.home / "agents" / side / f"{name}-0.json"
            me = load_or_create_identity(f)
            f.with_suffix(".registered").write_text(json.dumps({"agent_id": name, "key_id": me.key_id, "owner": "co_1"}))
            self.ids[f"{side}/{name}"] = me.key_id
        for f, k in keys.items():
            (self.cfg / f).write_text(k + "\n")

    def stamp(self, *args, reason=None, **env):
        used, out = [], self.cwd / f"{self.n}.json"
        self.n += 1

        def fetch(url, headers):
            o = {LIVE: "co_1", TEST: "co_1", OTHER: "co_2"}.get(headers["X-API-Key"])
            return (200 if o else 401), json.dumps({"company_id": o}).encode()

        def make(url, key):
            used.append(key)
            return FakeStamper(StampOutcome(status="rejected", reason=reason) if reason else StampOutcome(status="stamped"))
        deps = CliDeps(env={"VERNOT_HOME": str(self.home), "VERNOT_CONFIG_DIR": str(self.cfg), **env}, stamper=make, fetch=fetch, cwd=str(self.cwd))
        code, o, e = run(["stamp", str(self.cwd / "a.txt"), "--out", str(out), *args], deps)
        assert "vn_live_" not in o + e and "vn_test_" not in o + e
        return code, used, json.loads(out.read_text())["envelope"]["key_id"] if out.exists() else None, e


def test_stamp_works_right_after_setup(tmp_path):
    c = Computer(tmp_path, [("live", "billing")], {"api-key": OTHER, "api-key-live-co_1": LIVE})
    code, used, signer, err = c.stamp()
    assert (code, used, signer) == (0, [LIVE], c.ids["live/billing"]) and "signing as live/billing" in err
    assert not (c.home / "identity.json").exists()
    code, used, signer, err = c.stamp("--agent", "nobody")
    assert (code, used, signer) == (2, [], None) and "live/billing" in err


def test_stamp_never_guesses_the_agent_or_the_side(tmp_path):
    c = Computer(tmp_path, [("live", "billing"), ("sandbox", "billing")], {"api-key-live-co_1": LIVE, "api-key-sandbox-co_1": TEST})
    for args in ([], ["--agent", "billing"]):
        code, used, signer, err = c.stamp(*args)
        assert (code, used, signer) == (2, [], None) and "test/billing, live/billing" in err
    assert c.stamp("--agent", "test/billing")[:3] == (0, [TEST], c.ids["sandbox/billing"])
    assert c.stamp("--agent", "live/billing")[:3] == (0, [LIVE], c.ids["live/billing"])
    assert c.stamp(VERNOT_API_KEY=TEST)[:3] == (0, [TEST], c.ids["sandbox/billing"])
    assert c.stamp("--agent", "live/billing", VERNOT_API_KEY=TEST)[:3] == (2, [], None)


def test_stamp_keeps_the_key_that_signed_before(tmp_path):
    c = Computer(tmp_path, [("live", "billing")], {"api-key": LIVE})
    mine = load_or_create_identity(c.home / "identity.json").key_id
    assert c.stamp()[:3] == (0, [LIVE], mine)
    assert "--agent live/billing" in c.stamp(reason="key_unknown")[3]
    assert c.stamp("--no-stamp")[:3] == (0, [], mine)
    assert c.stamp("--agent", "billing", "--no-stamp")[:3] == (0, [], c.ids["live/billing"])
    assert c.stamp("--agent", "billing", "--register", "x")[0] == 2


def test_stamp_uses_no_other_accounts_key_and_makes_no_new_agent_key(tmp_path):
    c = Computer(tmp_path, [("live", "billing")], {"api-key": OTHER})
    code, used, signer, err = c.stamp()
    assert (code, used, signer) == (2, [], None) and "set VERNOT_API_KEY" in err
    f = c.home / "agents" / "live" / "billing-0.json"
    f.unlink()
    code, used, signer, err = c.stamp(VERNOT_API_KEY=LIVE)
    assert (code, used, signer) == (2, [], None) and "is gone" in err and not f.exists()
