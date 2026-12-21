# SPDX-License-Identifier: Apache-2.0
"""vernot: check VERNOT receipts offline, from files you saved, and stamp files as one record.
Only `vernot stamp` (to send the stamp) and `vernot snapshot pull` use the network; every verify command is offline.

    vernot stamp <file>... [--kind file|recording|transcript|message] [--subject S] [--scope everything|conversation|tools] [--identity <identity.json>] [--out <bundle.json>] [--no-stamp]
    vernot verify record <bundle.json> --files <dir> --trust <trust.json> [--require-stamped] [--allow-missing] [--json]
    vernot verify receipt <receipt.json> --trust <trust.json> [--snapshot <snapshot.json>] [--max-age 24h] [--wire <file>] [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--policy <rules.json>] [--json]
    vernot verify dir <receipts-dir> --wires <wires-dir> --trust <trust.json> [--snapshot <snapshot.json>] [--max-age 24h] [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--warn-missing-wires] [--json]
    vernot snapshot pull --trust <trust.json> [--signer <key_id>]... [--out <snapshot.json>]
    vernot hooks ...

Also `python -m vernot ...`. Same options, output and exit codes as the TypeScript command.
verify receipt|dir: exit 0 when every receipt is ok; 1 when a receipt fails, a wire does not match, or
(unless --warn-missing-wires) a wire is missing; 2 on bad usage or an unreadable trust.json.

stamp hashes each file as a stream, signs one message that lists every file's name, kind, size and
SHA-256, and stamps it blind (one stamp for the bundle; Vernot Cloud sees a key id, a digest and a
signature, never a file or its name). The key is --identity (default ~/.vernot/identity.json, made on
first use). Stamping uses VERNOT_API_KEY and VERNOT_API_URL (default https://api.vernot.dev); --no-stamp
only signs. Naming files is asking to stamp them, so the scope defaults to "everything". Exit 0 stamped
(or signed with --no-stamp), 1 nothing in scope or the stamp did not come back (the bundle is still
written), 2 bad usage. verify record: 0 ok, 1 a check failed, 2 bad usage.

--snapshot takes a registry snapshot (made by `vernot snapshot pull`) and needs --max-age: a snapshot
older than that, or one that does not verify under the keys pinned in trust.json, is refused with exit 2
(fail closed). --max-age alone dates trust.json's own feed. snapshot pull fetches the whole revocation
feed (VERNOT_API_KEY) and each --signer's registry signed key record, and writes them only if they pass
the live 1 hour freshness rule.
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable, Optional, Union

from ._http import with_user_agent
from .witness import parse_witness_key
from .stamp_policy import parse_rules
from .offline_verify import Anchors, TrustError, WireIndex, format_line, load_anchors, load_trust, parse_max_age, verify_folder, verify_one

USAGE = """usage:
  vernot stamp <file>... [--kind file|recording|transcript|message] [--subject S] [--scope everything|conversation|tools] [--identity <identity.json>] [--out <bundle.json>] [--no-stamp]
  vernot verify record <bundle.json> --files <dir> --trust <trust.json> [--require-stamped] [--allow-missing] [--json]
  vernot verify receipt <receipt.json> --trust <trust.json> [--snapshot <snapshot.json>] [--max-age 24h] [--wire <file>] [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--policy <rules.json>] [--json]
  vernot verify dir <receipts-dir> --wires <wires-dir> --trust <trust.json> [--snapshot <snapshot.json>] [--max-age 24h] [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--warn-missing-wires] [--policy <rules.json>] [--json]
  vernot snapshot pull --trust <trust.json> [--signer <key_id>]... [--out <snapshot.json>]"""

DEFAULT_API_URL = "https://api.vernot.dev"
#: A feed of more pages than this is refused rather than fetched forever.
MAX_PAGES = 10_000
_KINDS = ("file", "recording", "transcript", "message")
Fetch = Callable[[str, dict], "tuple[int, bytes]"]


@dataclass
class CliDeps:
    """What the network commands use; tests pass their own."""
    #: Environment to read VERNOT_API_KEY and VERNOT_API_URL from. Default os.environ.
    env: Optional[dict] = None
    #: stamper(api_url, api_key) makes the stamper. Default a Stamper sending blind stamps.
    stamper: Optional[Callable[[str, str], Any]] = None
    #: fetch(url, headers) -> (status, body) for `snapshot pull`. Default urllib.
    fetch: Optional[Fetch] = None


def _default_fetch(url: str, headers: dict) -> "tuple[int, bytes]":
    req = urllib.request.Request(url, headers=with_user_agent(headers), method="GET")
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            return res.status, res.read()
    except urllib.error.HTTPError as x:
        return x.code, x.read()

_VALUE_FLAGS = {"trust", "wire", "wires", "anchors", "witness-quorum", "kind", "subject", "scope", "identity", "out", "files", "snapshot", "max-age", "policy"}
_REPEAT_FLAGS = {"require-witness", "signer"}
_BOOL_FLAGS = {"json", "require-anchor", "warn-missing-wires", "help", "no-stamp", "require-stamped", "allow-missing"}
_RECEIPT_FLAGS = ["trust", "snapshot", "max-age", "wire", "wires", "anchors", "witness-quorum", "require-witness", "policy", "json", "require-anchor", "warn-missing-wires", "help"]
# Options each command takes; any other is refused as unknown.
_ALLOWED = {
    "stamp": ["kind", "subject", "scope", "identity", "out", "no-stamp", "help"],
    "record": ["files", "trust", "require-stamped", "allow-missing", "json", "help"],
    "receipt": _RECEIPT_FLAGS,
    "dir": _RECEIPT_FLAGS,
    "pull": ["trust", "signer", "out", "help"],
}
Flags = dict[str, Union[str, bool]]


def _parse(argv: list[str]) -> Union[str, tuple[list[str], Flags, list[str], list[str]]]:
    pos: list[str] = []
    flags: Flags = {}
    witnesses: list[str] = []
    signers: list[str] = []
    i = 0
    while i < len(argv):
        a = argv[i]
        if not a.startswith("--"):
            pos.append(a)
        else:
            name = a[2:]
            if name in _BOOL_FLAGS:
                flags[name] = True
            elif name in _REPEAT_FLAGS or name in _VALUE_FLAGS:
                i += 1
                if i >= len(argv) or argv[i].startswith("--"):
                    return f"--{name} needs a value"
                if name in _REPEAT_FLAGS:
                    (signers if name == "signer" else witnesses).append(argv[i])
                else:
                    flags[name] = argv[i]
            else:
                return f"unknown option --{name}"
        i += 1
    return pos, flags, witnesses, signers


def _read_json(path: str) -> Any:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _dump(v: Any) -> str:
    return json.dumps(v, indent=2, ensure_ascii=False)


def _anchor_lines(r: dict[str, Any]) -> list[str]:
    cmd = (r.get("anchor") or {}).get("ots_command")
    return [f"  bitcoin (optional): save the anchor's ots field as a file, then run: {cmd}"] if cmd else []


def main(argv: list[str], out: Optional[Callable[[str], None]] = None, err: Optional[Callable[[str], None]] = None,
         deps: Optional[CliDeps] = None) -> int:
    """Runs the command; returns the exit code. `out` and `err` take one message each (default: print)."""
    if argv[:1] == ["hooks"]:
        from . import hooks
        return hooks.main(argv[1:])
    o = out or (lambda s: print(s))
    e = err or (lambda s: print(s, file=sys.stderr))
    d = deps or CliDeps()
    p = _parse(argv)
    if isinstance(p, str):
        e(f"{p}\n{USAGE}")
        return 2
    pos, flags, wkeys, signers = p
    cmd, what, target = (pos + [None, None, None])[:3]
    which = "stamp" if cmd == "stamp" else what if cmd == "verify" else "pull" if cmd == "snapshot" and what == "pull" else None
    used = [*flags, *(["require-witness"] if wkeys else []), *(["signer"] if signers else [])]
    bad = next((f for f in used if f not in _ALLOWED[which]), None) if which in _ALLOWED else None
    if bad:
        label = "stamp" if which == "stamp" else "snapshot pull" if which == "pull" else f"verify {which}"
        e(f"unknown option --{bad} for {label}\n{USAGE}")
        return 2
    if which == "pull" and not flags.get("help"):
        return snapshot_pull_command(pos[2:], flags, signers, o, e, d)
    if cmd == "stamp" and not flags.get("help"):
        return stamp_command(pos[1:], flags, o, e, d)
    if cmd == "verify" and what == "record" and not flags.get("help"):
        return verify_record_command(pos[2:], flags, o, e)
    if flags.get("help") or cmd != "verify" or what not in ("receipt", "dir") or not target:
        e(USAGE)
        return 2
    trust_path = flags.get("trust")
    if not isinstance(trust_path, str):
        e(f"--trust <trust.json> is required\n{USAGE}")
        return 2
    as_json = flags.get("json") is True
    require_anchor = flags.get("require-anchor") is True
    warn_missing = flags.get("warn-missing-wires") is True

    require_witness = None
    if wkeys:
        try:
            ws = [parse_witness_key(k) for k in wkeys]
            qs = flags.get("witness-quorum")
            q = len(ws)
            if isinstance(qs, str):
                if not re.fullmatch(r"[0-9]+", qs):
                    raise ValueError("bad quorum")
                q = int(qs)
            if q < 1 or q > len(ws):
                raise ValueError("--witness-quorum must be a whole number from 1 to the number of --require-witness keys")
            if len({w.name for w in ws}) != len(ws):
                raise ValueError("two --require-witness keys have the same name")
            require_witness = (ws, q)
        except ValueError as x:
            e(str(x))
            return 2
    elif isinstance(flags.get("witness-quorum"), str):
        e("--witness-quorum needs at least one --require-witness")
        return 2

    max_age_ms = None
    if isinstance(flags.get("max-age"), str):
        max_age_ms = parse_max_age(flags["max-age"])  # type: ignore[arg-type]
        if max_age_ms is None:
            e("--max-age must be a positive duration such as 90m, 24h or 7d")
            return 2
    snapshot = None
    if isinstance(flags.get("snapshot"), str):
        if max_age_ms is None:
            e("--snapshot needs --max-age (for example --max-age 24h): an undated snapshot cannot fail closed")
            return 2
        try:
            snapshot = _read_json(flags["snapshot"])  # type: ignore[arg-type]
        except Exception as x:
            e(f"cannot read snapshot file: {x}")
            return 2
    policy = None
    if isinstance(flags.get("policy"), str):
        try:
            policy = parse_rules(_read_json(flags["policy"]))  # type: ignore[arg-type]
        except ValueError as x:
            e(f"--policy: {x}")
            return 2
        except Exception as x:
            e(f"cannot read policy file: {x}")
            return 2
    try:
        trust = load_trust(_read_json(trust_path), snapshot=snapshot, max_age_ms=max_age_ms)
    except TrustError as x:
        e(str(x))
        return 2
    except Exception as x:
        e(f"cannot read trust file: {x}")
        return 2
    anchors: Optional[Anchors] = None
    if isinstance(flags.get("anchors"), str):
        try:
            anchors = load_anchors(_read_json(flags["anchors"]))  # type: ignore[arg-type]
        except Exception as x:
            e(f"cannot read anchors file: {x}")
            return 2
    if not as_json:
        for w in trust.warnings:
            e(f"warning: {w}")

    if what == "receipt":
        try:
            receipt = _read_json(target)
        except Exception as x:
            e(f"cannot read receipt: {x}")
            return 2
        wire: Optional[bytes] = None
        if isinstance(flags.get("wire"), str):
            try:
                with open(flags["wire"], "rb") as f:  # type: ignore[arg-type]
                    wire = f.read()
            except Exception as x:
                e(f"cannot read wire: {x}")
                return 2
        r = {"file": os.path.basename(target), **verify_one(receipt, wire, trust, anchors=anchors, require_anchor=require_anchor, require_witness=require_witness, policy=policy)}
        if as_json:
            o(_dump({**r, "feed_checked_at": trust.feed_checked_at, "warnings": trust.warnings}))
        else:
            o(format_line(r))
            for line in _anchor_lines(r):
                o(line)
        if r["status"] == "ok":
            return 0
        if r["status"] == "ok, wire missing":
            return 0 if warn_missing else 1
        return 1

    wires_dir = flags.get("wires")
    if not isinstance(wires_dir, str):
        e(f"--wires <wires-dir> is required for verify dir\n{USAGE}")
        return 2
    try:
        files = sorted(f for f in os.listdir(target) if f.endswith(".json") and os.path.isfile(os.path.join(target, f)))
        wire_files = sorted(f for f in os.listdir(wires_dir) if os.path.isfile(os.path.join(wires_dir, f)))
    except Exception as x:
        e(f"cannot read folder: {x}")
        return 2
    blobs = {}
    for f in wire_files:
        with open(os.path.join(wires_dir, f), "rb") as fh:
            blobs[f] = fh.read()
    receipts = []
    for f in files:
        try:
            receipts.append((f, _read_json(os.path.join(target, f))))
        except Exception:
            receipts.append((f, None))
    results, summary = verify_folder(receipts, WireIndex(blobs), trust, anchors=anchors, require_anchor=require_anchor, require_witness=require_witness, policy=policy)
    if as_json:
        o(_dump({"results": results, "summary": summary, "feed_checked_at": trust.feed_checked_at, "warnings": trust.warnings}))
    else:
        for r in results:
            o(format_line(r))
            for line in _anchor_lines(r):
                o(line)
        o(f"{summary['total']} receipts: {summary['ok']} ok, {summary['wire_missing']} wire missing, "
          f"{summary['wire_mismatch']} wire mismatch, {summary['failed']} failed" + (f", {summary['anchored']} anchored" if anchors else ""))
        if summary["wire_missing"]:
            o("A receipt with its wire missing is valid, but you cannot show what was signed without the wire.")
    if summary["failed"] or summary["wire_mismatch"]:
        return 1
    if summary["wire_missing"] and not warn_missing:
        return 1
    return 0


def _safe_name(n: Any) -> bool:
    """A name from a bundle that is safe to open inside --files: a plain file name, no folder, not hidden."""
    return isinstance(n, str) and len(n) > 0 and n == os.path.basename(n) and "\\" not in n and not n.startswith(".") and "\0" not in n


def _write_new(path: str, text: str) -> None:
    """Writes a new file; fails if anything is already there."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)


# Control, bidi and invisible characters. Newline stays when asked.
_UNSAFE = frozenset(
    [*range(0x00, 0x20), *range(0x7F, 0xA0), 0x2028, 0x2029, *range(0x202A, 0x202F), *range(0x2066, 0x206A), 0x200B, 0x200E, 0x200F, 0xFEFF]
)


def clean_text(s: str, keep_newlines: bool = False) -> str:
    """Escapes control, bidi and invisible characters so a file name or a server message cannot drive the terminal."""
    return "".join("\\u%04x" % ord(c) if ord(c) in _UNSAFE and not (keep_newlines and c == "\n") else c for c in s)


def stamp_command(files: list[str], flags: Flags, o: Callable[[str], None], e: Callable[[str], None], deps: CliDeps) -> int:
    o_raw, e_raw = o, e
    o = lambda s: o_raw(clean_text(s))  # noqa: E731
    e = lambda s: e_raw(clean_text(s))  # noqa: E731
    from .identity_file import default_identity_path, load_or_create_identity
    from .record import hash_file, infer_kind, resolve_scope, stamp_record
    from .sdk import Vernot
    if not files:
        e("usage: vernot stamp <file>... [--kind file|recording|transcript|message] [--subject S] [--scope everything|conversation|tools] [--identity <identity.json>] [--out <bundle.json>] [--no-stamp]")
        return 2
    kind = flags["kind"] if isinstance(flags.get("kind"), str) else None
    if kind is not None and kind not in _KINDS:
        e(f"--kind must be one of {', '.join(_KINDS)}")
        return 2
    scope = "everything"
    if isinstance(flags.get("scope"), str):
        try:
            resolve_scope(flags["scope"])  # type: ignore[arg-type]
            scope = flags["scope"]  # type: ignore[assignment]
        except ValueError as x:
            e(str(x))
            return 2
    no_stamp = flags.get("no-stamp") is True
    env = deps.env if deps.env is not None else os.environ
    api_key = env.get("VERNOT_API_KEY")
    if not no_stamp and not api_key:
        e("set VERNOT_API_KEY to stamp, or pass --no-stamp to sign without stamping")
        return 2
    names = [os.path.basename(f) for f in files]
    dup = next((n for i, n in enumerate(names) if names.index(n) != i), None)
    if dup is not None:
        e(f"two files are named {dup}: a bundle lists files by name, so rename one")
        return 2
    items = []
    for f in files:
        try:
            if not os.path.isfile(f):
                raise OSError("not a file")
            items.append({"name": os.path.basename(f), "kind": kind or infer_kind(os.path.basename(f)), **hash_file(f)})
        except OSError as x:
            e(f"cannot read {f}: {x}")
            return 2
    out_path = flags["out"] if isinstance(flags.get("out"), str) else os.path.join(os.path.dirname(files[0]), f"{os.path.basename(files[0])}.vernot-record.json")
    if os.path.exists(out_path):  # type: ignore[arg-type]
        e(f"{out_path} already exists; pass another --out")
        return 2
    try:
        identity = load_or_create_identity(flags["identity"] if isinstance(flags.get("identity"), str) else default_identity_path())  # type: ignore[arg-type]
    except Exception as x:
        e(f"cannot load the signing key: {x}")
        return 2
    stamper = None
    if not no_stamp:
        from .stamp import Stamper
        make = deps.stamper or (lambda url, key: Stamper(url, key, blind=True))
        stamper = make(env.get("VERNOT_API_URL") or DEFAULT_API_URL, api_key)  # type: ignore[arg-type]
    try:
        res = stamp_record(Vernot(identity, []), items, scope=scope, stamper=stamper,
                           subject=flags["subject"] if isinstance(flags.get("subject"), str) else None)  # type: ignore[arg-type]
    except Exception as x:
        e(str(x))
        return 2
    finally:
        if stamper is not None and hasattr(stamper, "close"):
            try:
                stamper.close(timeout_s=0)
            except Exception:
                pass
    for sk in res.skipped:
        e(f'skipped {sk["name"]}: scope "{scope}" leaves out kind {sk["kind"]}')
    if res.bundle is None:
        e(f'nothing to stamp: scope "{scope}" leaves out every file')
        return 1
    try:
        _write_new(out_path, json.dumps(res.bundle, indent=2, ensure_ascii=False) + "\n")  # type: ignore[arg-type]
    except OSError as x:
        e(f"cannot write {out_path}: {x}")
        return 2
    n = len(res.bundle["manifest"]["items"])
    what = f"{n} file{'' if n == 1 else 's'} as one bundle"
    if no_stamp:
        o(f"signed {what} (not stamped), key {identity.key_id}: {out_path}")
        return 0
    st = res.stamp
    assert st is not None
    if st.status == "stamped":
        o(f"stamped {what}, key {identity.key_id}: {out_path}")
        return 0
    why = f", {st.reason}" if st.reason else ""
    e(f"signed {what} but not stamped ({st.status}{why}); the bundle is saved at {out_path} with no receipt")
    return 1


def verify_record_command(pos: list[str], flags: Flags, o: Callable[[str], None], e: Callable[[str], None]) -> int:
    o_raw, e_raw, nl = o, e, flags.get("json") is True
    o = lambda s: o_raw(clean_text(s, nl))  # noqa: E731
    e = lambda s: e_raw(clean_text(s))  # noqa: E731
    from .record import hash_file, verify_record
    from .verify import StaticKeyResolver
    files_dir, trust_path = flags.get("files"), flags.get("trust")
    if len(pos) != 1 or not isinstance(files_dir, str) or not isinstance(trust_path, str):
        e("usage: vernot verify record <bundle.json> --files <dir> --trust <trust.json> [--require-stamped] [--allow-missing] [--json]")
        return 2
    as_json = flags.get("json") is True
    try:
        trust = load_trust(_read_json(trust_path))
    except TrustError as x:
        e(str(x))
        return 2
    except Exception as x:
        e(f"cannot read trust file: {x}")
        return 2
    if not as_json:
        for w in trust.warnings:
            e(f"warning: {w}")
    try:
        bundle = _read_json(pos[0])
    except Exception as x:
        e(f"cannot read bundle: {x}")
        return 2
    # Hash only the files the bundle names, inside --files, by plain name: a name with a folder in it is never opened.
    d = os.path.abspath(files_dir)
    held: dict[str, Any] = {}
    unsafe: set[str] = set()
    man = bundle.get("manifest") if isinstance(bundle, dict) else None
    listed = man.get("items") if isinstance(man, dict) and isinstance(man.get("items"), list) else []
    for it in listed:
        n = it.get("name") if isinstance(it, dict) else None
        if not _safe_name(n):
            unsafe.add(str(n))
            continue
        path = os.path.join(d, n)  # type: ignore[arg-type]
        try:
            if os.path.isfile(path):
                held[n] = hash_file(path)  # type: ignore[index]
        except OSError:
            pass
    r = verify_record(bundle, held, StaticKeyResolver(list(trust.signers.values())), receipt_resolver=StaticKeyResolver(trust.attesters),
                      receipt_logs=trust.logs, require_stamped=flags.get("require-stamped") is True, allow_missing=flags.get("allow-missing") is True)
    for i in r.items:
        if i["name"] in unsafe:
            i["reason"], i["ok"] = "unsafe name, not opened", False
            r.problems.append(f"{i['name']}: {i['reason']}")
            r.ok = False
    if as_json:
        rep: dict[str, Any] = {"ok": r.ok, "problems": r.problems, "signer": r.signer, "signedAt": r.signed_at, "stamped": r.stamped, "items": r.items}
        if r.stamped_at is not None:
            rep["stampedAt"] = r.stamped_at
        o(_dump({**rep, "feed_checked_at": trust.feed_checked_at, "warnings": trust.warnings}))
    else:
        for i in r.items:
            o(f"{i['name']}  {'ok' if i['ok'] else i.get('reason')}")
        if r.ok:
            o(f"record ok: signed by {r.signer} at {r.signed_at}" + (f", stamped at {r.stamped_at}" if r.stamped else ", not stamped (no receipt: the signer's own time only)"))
        else:
            o(f"record failed: {'; '.join(r.problems)}")
    return 0 if r.ok else 1


def snapshot_pull_command(pos: list[str], flags: Flags, signer_ids: list[str], o: Callable[[str], None], e: Callable[[str], None], deps: CliDeps) -> int:
    from .registry_feed import FEED_CHECKPOINT_MAX_AGE_MS
    usage = "usage: vernot snapshot pull --trust <trust.json> [--signer <key_id>]... [--out <snapshot.json>]"
    trust_path = flags.get("trust")
    if pos or not isinstance(trust_path, str):
        e(usage)
        return 2
    bad = next((k for k in signer_ids if not re.fullmatch(r"[0-9a-f]{64}", k)), None)
    if bad is not None:
        e(f"--signer must be a key_id (64 lowercase hex characters): {bad}")
        return 2
    env = deps.env if deps.env is not None else os.environ
    api_key = env.get("VERNOT_API_KEY")
    if not api_key:
        e("set VERNOT_API_KEY: the revocation feed needs an API key")
        return 2
    api = (env.get("VERNOT_API_URL") or DEFAULT_API_URL).rstrip("/")
    fetch = deps.fetch or _default_fetch
    out_path = flags["out"] if isinstance(flags.get("out"), str) else "vernot-snapshot.json"
    if os.path.exists(out_path):  # type: ignore[arg-type]
        e(f"{out_path} already exists; pass another --out")
        return 2
    try:
        trust = _read_json(trust_path)
    except Exception as x:
        e(f"cannot read trust file: {x}")
        return 2
    pin = lambda k: isinstance(trust, dict) and isinstance(trust.get(k), dict) and bool(trust[k].get("public_key"))  # noqa: E731
    if not pin("registry") or not pin("revocation_log"):
        e("trust.json must pin the registry and revocation_log keys (GET /api/vernot/trust-keys has both)")
        return 2

    def get(path: str, auth: bool) -> Any:
        status, body = fetch(f"{api}{path}", {"X-API-Key": api_key} if auth else {})
        if not 200 <= status < 300:
            raise RuntimeError(f"GET {path}: HTTP {status}")
        return json.loads(body)

    pages: list[Any] = []
    signers: list[Any] = []
    try:
        since = 0
        while True:
            if len(pages) >= MAX_PAGES:
                raise RuntimeError("revocation feed has too many pages")
            page = get(f"/api/vernot/revocations?since={since}", True)
            pages.append(page)
            # Each page is signed at its own end; page on until one comes back empty. load_trust checks every proof below.
            ents = page.get("entries") if isinstance(page, dict) else None
            n = len(ents) if isinstance(ents, list) else 0
            if n == 0:
                break
            since += n
        for k in signer_ids:
            signers.append(get(f"/api/vernot/public-keys/{k}?signed=1", False))
    except Exception as x:
        e(f"cannot pull the snapshot: {x}")
        return 1

    snapshot = {"v": 1, "signers": signers, "revocation_feed": pages}
    try:
        # A fresh pull must pass the live freshness rule (1 hour) before it is written.
        pins = {k: v for k, v in trust.items() if k not in ("revocation_feed", "signers")}
        checked = load_trust(pins, snapshot=snapshot, max_age_ms=FEED_CHECKPOINT_MAX_AGE_MS)
    except TrustError as x:
        e(f"pulled snapshot refused: {x}")
        return 1
    except Exception as x:
        e(f"cannot check the snapshot: {x}")
        return 1
    try:
        _write_new(out_path, json.dumps(snapshot, indent=2, ensure_ascii=False) + "\n")  # type: ignore[arg-type]
    except OSError as x:
        e(f"cannot write {out_path}: {x}")
        return 2
    total = sum(len(pg["entries"]) for pg in pages)
    o(f"saved registry snapshot dated {checked.feed_checked_at}: {total} revocations, {len(signers)} signer record{'' if len(signers) == 1 else 's'}: {out_path}")
    return 0


def run() -> None:
    """Console entry point."""
    sys.exit(main(sys.argv[1:]))


if __name__ == "__main__":
    run()
