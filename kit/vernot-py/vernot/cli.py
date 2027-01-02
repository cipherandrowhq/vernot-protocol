# SPDX-License-Identifier: Apache-2.0
"""vernot: check VERNOT receipts offline, from files you saved, and stamp files as one record.
Only `vernot stamp` (to send the stamp), `vernot snapshot pull` and `verify record --get-signer` (to read the signer's public
key record) use the network; every other verify is offline.

    vernot stamp <file>... [--kind file|recording|transcript|message] [--subject S] [--scope everything|conversation|tools] [--agent <name> | --identity <identity.json>] [--out <bundle.json>] [--register <agent name>] [--no-stamp]
    vernot verify record <bundle.json> --files <dir> --trust <trust.json> [--get-signer] [--require-stamped] [--allow-missing] [--json]
    vernot verify receipt <receipt.json> --trust <trust.json> [--snapshot <snapshot.json>] [--max-age 24h] [--wire <file>] [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--policy <rules.json>] [--json]
    vernot verify dir <receipts-dir> --wires <wires-dir> --trust <trust.json> [--snapshot <snapshot.json>] [--max-age 24h] [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--warn-missing-wires] [--json]
    vernot verify-pack <proof package, audit pack or folder of scheduled exports> [--trust <trust.json>] [--max-age 24h] [--manifest-sha256 <hex>] [--ignore-cover] [--json]
    vernot verify-anchor <file> [--anchor <file.anchor.json>] [--tsa-cert <cert.pem>] [--min-tsa 2] [--ots-out <file.ots>] [--json]
    vernot snapshot pull --trust <trust.json> [--signer <key_id>]... [--out <snapshot.json>]
    vernot hooks ...

Also `python -m vernot ...`. Same options, output and exit codes as the TypeScript command.
verify receipt|dir: exit 0 when every receipt is ok; 1 when a receipt fails, a wire does not match, or
(unless --warn-missing-wires) a wire is missing; 2 on bad usage or an unreadable trust.json.

stamp hashes each file as a stream, signs one message that lists every file's name, kind, size and
SHA-256, and stamps it blind (one stamp for the bundle; Vernot Cloud sees a key id, a digest and a
signature, never a file or its name). The key is the one of an agent set up here (--agent, as name, live/name
or test/name), or --identity. With neither it is ~/.vernot/identity.json when that is there and an API key is,
else the only agent set up here, else a new ~/.vernot/identity.json. Several agents: it asks which, never
guesses. Stamping uses VERNOT_API_KEY, else the key saved by a browser sign in
(npx create-vernot-app --cloud), and VERNOT_API_URL (default https://api.vernot.dev); --no-stamp only signs. Naming files is asking to stamp them, so the scope defaults to "everything". Exit 0 stamped
(or signed with --no-stamp), 1 nothing in scope or the stamp did not come back (the bundle is still
written), 2 bad usage. verify record: 0 ok, 1 a check failed, 2 bad usage.

--snapshot takes a registry snapshot (made by `vernot snapshot pull`) and needs --max-age: a snapshot
older than that, or one that does not verify under the keys pinned in trust.json, is refused with exit 2
(fail closed). --max-age alone dates trust.json's own feed. snapshot pull fetches the whole revocation
feed (it needs an API key too) and each --signer's registry signed key record, and writes them only if they pass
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
from urllib.parse import urlparse

from ._http import with_user_agent
from .witness import parse_witness_key
from .stamp_policy import parse_rules
from .offline_verify import Anchors, TrustError, WireIndex, format_line, load_anchors, load_trust, parse_max_age, verify_folder, verify_one

USAGE = """usage:
  vernot stamp <file>... [--kind file|recording|transcript|message] [--subject S] [--scope everything|conversation|tools] [--agent <name> | --identity <identity.json>] [--out <bundle.json>] [--register <agent name>] [--no-stamp]
  vernot verify record <bundle.json> --files <dir> --trust <trust.json> [--get-signer] [--require-stamped] [--allow-missing] [--json]
  vernot verify receipt <receipt.json> --trust <trust.json> [--snapshot <snapshot.json>] [--max-age 24h] [--wire <file>] [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--policy <rules.json>] [--json]
  vernot verify dir <receipts-dir> --wires <wires-dir> --trust <trust.json> [--snapshot <snapshot.json>] [--max-age 24h] [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--warn-missing-wires] [--policy <rules.json>] [--json]
  vernot verify-pack <proof package, audit pack or folder of scheduled exports> [--trust <trust.json>] [--max-age 24h] [--manifest-sha256 <hex>] [--ignore-cover] [--json]
  vernot verify-anchor <file> [--anchor <file.anchor.json>] [--tsa-cert <cert.pem>] [--min-tsa 2] [--ots-out <file.ots>] [--json]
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
    #: register(api_url, api_key, identity, agent_id) for --register. Default register_agent_key.
    register: Optional[Callable[..., dict]] = None
    #: fetch(url, headers) -> (status, body) for `snapshot pull` and for checking whose a saved API key is.
    fetch: Optional[Fetch] = None
    #: Folder to look for .vernot/api-key in. Default the working folder.
    cwd: Optional[str] = None


def _default_fetch(url: str, headers: dict) -> "tuple[int, bytes]":
    req = urllib.request.Request(url, headers=with_user_agent(headers), method="GET")
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            return res.status, res.read()
    except urllib.error.HTTPError as x:
        return x.code, x.read()

_VALUE_FLAGS = {"register", "agent", "trust", "wire", "wires", "anchors", "witness-quorum", "kind", "subject", "scope", "identity", "out", "files", "snapshot", "max-age", "policy", "manifest-sha256", "anchor", "tsa-cert", "min-tsa", "ots-out"}
_REPEAT_FLAGS = {"require-witness", "signer"}
_BOOL_FLAGS = {"json", "require-anchor", "warn-missing-wires", "help", "no-stamp", "require-stamped", "allow-missing", "ignore-cover", "get-signer"}
_RECEIPT_FLAGS = ["trust", "snapshot", "max-age", "wire", "wires", "anchors", "witness-quorum", "require-witness", "policy", "json", "require-anchor", "warn-missing-wires", "help"]
# Options each command takes; any other is refused as unknown.
_ALLOWED = {
    "stamp": ["kind", "subject", "scope", "agent", "identity", "out", "register", "no-stamp", "help"],
    "record": ["files", "trust", "get-signer", "require-stamped", "allow-missing", "json", "help"],
    "receipt": _RECEIPT_FLAGS,
    "dir": _RECEIPT_FLAGS,
    "verify-pack": ["trust", "max-age", "manifest-sha256", "ignore-cover", "json", "help"],
    "verify-anchor": ["anchor", "tsa-cert", "min-tsa", "ots-out", "json", "help"],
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
    if flags.get("help"):
        o(USAGE)
        return 0
    cmd, what, target = (pos + [None, None, None])[:3]
    if cmd and cmd not in ("stamp", "verify", "verify-pack", "verify-anchor", "snapshot"):
        e(f"unknown command {cmd}\n{USAGE}")
        return 2
    which = cmd if cmd in ("stamp", "verify-pack", "verify-anchor") else what if cmd == "verify" else "pull" if cmd == "snapshot" and what == "pull" else None
    used = [*flags, *(["require-witness"] if wkeys else []), *(["signer"] if signers else [])]
    bad = next((f for f in used if f not in _ALLOWED[which]), None) if which in _ALLOWED else None
    if bad:
        label = which if which in ("stamp", "verify-pack", "verify-anchor") else "snapshot pull" if which == "pull" else f"verify {which}"
        e(f"unknown option --{bad} for {label}\n{USAGE}")
        return 2
    if which == "pull":
        return snapshot_pull_command(pos[2:], flags, signers, o, e, d)
    if cmd == "stamp":
        return stamp_command(pos[1:], flags, o, e, d)
    if cmd == "verify-pack":
        return verify_pack_command(pos[1:], flags, o, e)
    if cmd == "verify-anchor":
        return verify_anchor_command(pos[1:], flags, o, e)
    if cmd == "verify" and what == "record":
        return verify_record_command(pos[2:], flags, o, e, d)
    if cmd != "verify" or what not in ("receipt", "dir") or not target:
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


NO_KEY = ("no API key: run npx create-vernot-app --cloud to sign in (you pick Live or Test when you approve, and it saves the key outside the project), or set VERNOT_API_KEY. "
          "With VERNOT_API_URL set to another address, a saved key is not used: set VERNOT_API_KEY for that address.")


def user_config_dir(env: Any) -> str:
    """Where a browser sign in saves this user's API keys."""
    if env.get("VERNOT_CONFIG_DIR"):
        return env["VERNOT_CONFIG_DIR"]
    if sys.platform == "win32" and env.get("APPDATA"):
        return os.path.join(env["APPDATA"], "vernot")
    return os.path.join(env.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config"), "vernot")


def find_api_key(env: Any, cwd: "str | None" = None) -> "tuple[str, str | None]":
    """(key, file it was saved in). VERNOT_API_KEY, else the key a browser sign in saved for this user, else
    .vernot/api-key in the working folder. Same order and folders as the TypeScript command (bin/link.ts)."""
    if (env.get("VERNOT_API_KEY") or "").strip():
        return env["VERNOT_API_KEY"].strip(), None
    try:
        u = urlparse(env.get("VERNOT_API_URL") or DEFAULT_API_URL)
        # A saved key goes only to VERNOT Cloud or this computer.
        may_go = (u.scheme == "https" and u.hostname == "api.vernot.dev" and u.port in (None, 443) and "@" not in u.netloc) \
            or (u.scheme in ("http", "https") and u.hostname in ("localhost", "127.0.0.1", "::1"))
    except ValueError:
        may_go = False
    if not may_go:
        return "", None
    for f in (os.path.join(user_config_dir(env), "api-key"), os.path.join(cwd or os.getcwd(), ".vernot", "api-key")):
        if os.path.exists(f):
            with open(f, encoding="utf-8") as h:
                key = h.read().strip()
            if key:
                return key, f
    return "", None


def _cli_key(env: Any, cwd: "str | None") -> "tuple[str, str | None]":
    """find_api_key with the key checked. A ValueError names where the bad key is, never the key."""
    from .stamp import clean_api_key
    try:
        key, file = find_api_key(env, cwd)
    except (OSError, UnicodeDecodeError) as x:
        raise ValueError(f"cannot read the saved API key: {type(x).__name__}") from None
    try:
        return clean_api_key(key), file
    except ValueError as x:
        raise ValueError(f"{file or 'VERNOT_API_KEY'}: {x}") from None


def stamp_command(files: list[str], flags: Flags, o: Callable[[str], None], e: Callable[[str], None], deps: CliDeps) -> int:
    o_raw, e_raw = o, e
    o = lambda s: o_raw(clean_text(s))  # noqa: E731
    e = lambda s: e_raw(clean_text(s))  # noqa: E731
    from ._setup_agents import agent_api_key, agent_identity, home_dir, pick_agent, setup_agents
    from .identity_file import load_or_create_identity
    from .record import hash_file, infer_kind, resolve_scope, stamp_record
    from .sdk import Vernot
    if not files:
        e("usage: vernot stamp <file>... [--kind file|recording|transcript|message] [--subject S] [--scope everything|conversation|tools] [--agent <name> | --identity <identity.json>] [--out <bundle.json>] [--register <agent name>] [--no-stamp]")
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
    register_as = flags["register"] if isinstance(flags.get("register"), str) else None
    if no_stamp and register_as is not None:
        e("--register is for stamping; leave out --no-stamp")
        return 2
    agent_name = flags["agent"] if isinstance(flags.get("agent"), str) else None
    if agent_name is not None and (register_as is not None or "identity" in flags):
        e("--agent signs with that agent's own key; leave out --identity and --register")
        return 2
    env = deps.env if deps.env is not None else os.environ
    here = setup_agents(env)
    try:
        api_key, key_file = ("", None) if no_stamp else _cli_key(env, deps.cwd)
    except ValueError as x:
        e(str(x))
        return 2
    api_url = env.get("VERNOT_API_URL") or DEFAULT_API_URL
    identity_file = flags["identity"] if isinstance(flags.get("identity"), str) else os.path.join(home_dir(env), "identity.json")
    agent = None
    # A key that worked before setup made agents goes on signing. Without one, or without an API key for it, an agent set up here does.
    if agent_name is not None or (not no_stamp and here and "identity" not in flags and register_as is None
                                  and not (api_key and os.path.exists(identity_file))):  # type: ignore[arg-type]
        got = pick_agent(here, agent_name, None if key_file or no_stamp else api_key)  # type: ignore[arg-type]
        if isinstance(got, str):
            e(got)
            return 2
        agent = got
        if not no_stamp and (key_file or not api_key):
            try:
                saved = agent_api_key(agent, env, user_config_dir(env), deps.cwd or os.getcwd(), deps.fetch)
            except Exception as x:
                e(f"could not reach VERNOT Cloud to check the saved API keys: {x}; nothing was signed or stamped")
                return 1
            if saved is None:
                e(f"no API key saved on this computer works for the account of {agent.label}. Make a {'Live' if agent.live else 'Test'} key in the dashboard under API keys and set VERNOT_API_KEY")
                return 2
            api_key, key_file = saved
    if not no_stamp and not api_key:
        e(f"{NO_KEY} Or pass --no-stamp to sign without stamping.")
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
        identity = agent_identity(agent) if agent else load_or_create_identity(identity_file)  # type: ignore[arg-type]
    except Exception as x:
        e(f"cannot load the signing key: {x}")
        return 2
    if agent:
        e(f"signing as {agent.label}")
    if key_file:
        e(f"using the API key saved in {key_file} ({'Test' if api_key.startswith('vn_test_') else 'Live'})")
    if register_as is not None:
        from .stamp import register_agent_key
        try:
            r = (deps.register or register_agent_key)(api_url, api_key, identity, register_as)
        except Exception as x:
            e(f"could not register the signing key: {x}; nothing was signed or stamped")
            return 1
        if r["status"] == "failed":
            e(f"could not register the signing key ({r.get('error')}); nothing was signed or stamped.{' ' + r['next'] if r.get('next') else ''}")
            return 1
        o(f"registered key {identity.key_id} as {register_as}" if r["status"] == "registered" else f"key {identity.key_id} is registered already, so nothing changed")
    stamper = None
    if not no_stamp:
        from .stamp import Stamper
        make = deps.stamper or (lambda url, key: Stamper(url, key, blind=True))
        stamper = make(api_url, api_key)  # type: ignore[arg-type]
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
        at = ((getattr(st, "receipt", None) or {}).get("attestation") or {}).get("log_index")
        if isinstance(at, int) and not isinstance(at, bool):
            side = "test-" if api_key.startswith("vn_test_") else ""
            o(f"receipt {at}" + (f": https://dash.vernot.dev/account/#{side}receipt={at}" if api_url.rstrip("/") == DEFAULT_API_URL else ""))
        return 0
    why = f", {st.reason}" if st.reason else ""
    e(f"signed {what} but not stamped ({st.status}{why}); the bundle is saved at {out_path} with no receipt")
    if st.reason == "key_unknown" and agent:
        e(f"VERNOT Cloud no longer knows the key of {agent.label}. See the agent in the dashboard, or set up a new one")
    elif st.reason == "key_unknown":
        first = f"--agent {here[0].label} to sign as an agent set up here, or with " if here else ""
        e(f"VERNOT Cloud stamps only keys your account registered. Delete {out_path}, then run the same command with {first}--register and a name for this key, for example --register my-agent. The API key needs the keys scope.")
    elif st.reason == "monthly_cap_reached":
        used = "Test receipts of this account are used up for this month. They start again on the 1st." if api_key.startswith("vn_test_") else \
            "receipts of this account are used up for this month. An owner can raise the limit in the dashboard under Plan and billing, or wait for the 1st."
        e(f"The {used} Then delete {out_path} and run the same command again.")
    elif getattr(st, "next", None):
        e(st.next)
    return 1


_GET_TRUST = "curl -o trust.json https://api.vernot.dev/api/vernot/trust-keys"


def _get_signer(key_id: str, pins: Any, deps: "CliDeps") -> Any:
    """The signer's key record, checked against the registry key in the trust file, or a text that says why there is none."""
    if not (isinstance(pins.get("registry"), dict) and pins["registry"].get("public_key")):
        return f"The trust file has no registry key, so a signer's record can't be checked. Get one that has it: {_GET_TRUST}"
    env = deps.env if deps.env is not None else os.environ
    api = (env.get("VERNOT_API_URL") or DEFAULT_API_URL).rstrip("/")
    try:
        status, body = (deps.fetch or _default_fetch)(f"{api}/api/vernot/public-keys/{key_id}?signed=1", {})
        if status == 404:
            return f"VERNOT Cloud has no record of the key that signed this, {key_id}. Ask whoever sent it for their public key."
        if not 200 <= status < 300:
            return f"Could not read the signer's key record: HTTP {status}"
        got = json.loads(body)
        # Only a record the registry signed: load_trust also takes a plain key, which nothing would vouch for here.
        if isinstance(got, dict) and isinstance(got.get("record"), dict) and isinstance(got.get("signature"), str):
            rec = load_trust({**pins, "signers": [got]}).signers.get(key_id)
            if rec is not None:
                return rec
        return "The signer's key record from VERNOT Cloud is not signed by the registry key in the trust file, so it was not used."
    except Exception as x:
        return f"Could not read the signer's key record: {x}"


def verify_record_command(pos: list[str], flags: Flags, o: Callable[[str], None], e: Callable[[str], None], deps: Optional["CliDeps"] = None) -> int:
    o_raw, e_raw, nl = o, e, flags.get("json") is True
    o = lambda s: o_raw(clean_text(s, nl))  # noqa: E731
    e = lambda s: e_raw(clean_text(s))  # noqa: E731
    from .record import hash_file, verify_record
    from .verify import StaticKeyResolver
    files_dir, trust_path = flags.get("files"), flags.get("trust")
    if len(pos) != 1 or not isinstance(files_dir, str) or not isinstance(trust_path, str):
        e("usage: vernot verify record <bundle.json> --files <dir> --trust <trust.json> [--get-signer] [--require-stamped] [--allow-missing] [--json]")
        return 2
    as_json = flags.get("json") is True
    try:
        pins = _read_json(trust_path)
        trust = load_trust(pins)
    except TrustError as x:
        e(str(x))
        return 2
    except Exception as x:
        e(f"cannot read trust file: {x}")
        if isinstance(x, FileNotFoundError):
            e(f"To save VERNOT's public keys: {_GET_TRUST}")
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
    def dig(*path: str) -> Any:
        v: Any = bundle
        for k in path:
            v = v.get(k) if isinstance(v, dict) else None
        return v
    said = dig("stamp", "receipt", "attestation", "signer_key_id") or dig("envelope", "key_id")
    unnamed = said if isinstance(said, str) and re.fullmatch(r"[0-9a-f]{64}", said) and said not in trust.signers else None
    if unnamed and flags.get("get-signer") is True:
        got = _get_signer(unnamed, pins, deps or CliDeps())
        if isinstance(got, str):
            e(got)
            return 1
        trust.signers[unnamed] = got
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
        if unnamed and any(p in ("receipt signer_key_unknown", "key_unknown") for p in r.problems):
            e(f"The check could not finish: {trust_path} does not name the key that signed this, {unnamed}. Run the same command again with --get-signer. "
              "It reads that key's public record from VERNOT Cloud and sends only the key id.")
    return 0 if r.ok else 1


def verify_anchor_command(pos: list[str], flags: Flags, o: Callable[[str], None], e: Callable[[str], None]) -> int:
    """Checks a file against its anchor record, offline: exit 0 ok, 1 a check failed, 2 bad usage or unreadable."""
    from .file_anchor import FILE_ANCHOR_REASONS, FILE_ANCHOR_SUFFIX, check_digest, read_anchor_record, sha256_file, tsa_pin
    from .anchor import _unb64
    from .mldsa_levels import SlhDsaUnavailable
    o_raw, e_raw, as_json = o, e, flags.get("json") is True
    o = lambda s: o_raw(clean_text(s, as_json))  # noqa: E731
    e = lambda s: e_raw(clean_text(s))  # noqa: E731
    if len(pos) != 1:
        e("usage: vernot verify-anchor <file> [--anchor <file.anchor.json>] [--tsa-cert <cert.pem>] [--min-tsa 2] [--ots-out <file.ots>] [--json]")
        return 2
    least = str(flags.get("min-tsa", "1"))
    if least not in ("1", "2", "3", "4"):
        e("--min-tsa must be a whole number from 1 to 4")
        return 2
    cert, ots_out = flags.get("tsa-cert"), flags.get("ots-out")
    try:
        rec = read_anchor_record(str(flags.get("anchor") or pos[0] + FILE_ANCHOR_SUFFIX))
        fingerprint, pins = sha256_file(pos[0]), []
        if isinstance(cert, str):
            with open(cert, "rb") as f:
                pins = [tsa_pin(f.read())]
        v = check_digest(rec, fingerprint, pins=pins, min_tsa=int(least))
    except (OSError, ValueError, SlhDsaUnavailable) as x:
        e(f"cannot read: {x}")
        return 2
    if v.ok and isinstance(ots_out, str):
        if rec["ots"] is None:
            e("this record has no Bitcoin proof to save")
            return 2
        try:
            with open(ots_out, "xb") as f:
                f.write(_unb64(rec["ots"]))
        except OSError as x:
            e(f"cannot write {ots_out}: {x}")
            return 2
    if as_json:
        o(_dump({**v.to_json(), "sha256": fingerprint}))
        return 0 if v.ok else 1
    if not v.ok:
        o(f"FAILED: {FILE_ANCHOR_REASONS[v.reason or 'bad_record']} [{v.reason}]")
        return 1
    n = len(v.tokens)
    o(f"OK: this exact file existed by {v.existed_by}, signed by {n} time-stamp {'authority' if n == 1 else 'authorities'}")
    if v.bitcoin_state == "in_block":
        for h, m in v.bitcoin_blocks:
            o(f"Bitcoin: leads to block {h}, Merkle root {m}")
        o("Look that block up in any block explorer: the Merkle root must be the same. Or save the proof with --ots-out and use the ots tool.")
    elif v.bitcoin_state == "pending":
        o("Bitcoin: sent, not finished yet. Run vernot anchor --finish on the record.")
    else:
        o("Bitcoin: no proof in this record.")
    o("This dates the file. It does not say who made it or that it is true.")
    return 0


def verify_pack_command(pos: list[str], flags: Flags, o: Callable[[str], None], e: Callable[[str], None]) -> int:
    """Checks a proof package, an audit pack or a folder of audit exports, offline: exit 0 ok, 1 a check failed, 2 bad usage or unreadable."""
    from .audit_check import _folder_names, audit_kind, verify_audit_pack, verify_export_folder
    from .proof_package import PACK_REASONS, read_proof_package, verify_proof_package
    o_raw, e_raw, as_json = o, e, flags.get("json") is True
    o = lambda s: o_raw(clean_text(s, as_json))  # noqa: E731
    e = lambda s: e_raw(clean_text(s))  # noqa: E731
    if len(pos) != 1:
        e("usage: vernot verify-pack <proof package, audit pack or folder of scheduled exports> [--trust <trust.json>] [--max-age 24h] [--manifest-sha256 <hex>] [--ignore-cover] [--json]")
        return 2
    max_age_ms = None
    if isinstance(flags.get("max-age"), str):
        max_age_ms = parse_max_age(flags["max-age"])  # type: ignore[arg-type]
        if max_age_ms is None:
            e("--max-age must be a positive duration such as 90m, 24h or 7d")
            return 2
    only = next((k for k in ("manifest-sha256", "ignore-cover") if k in flags), None)
    try:
        trust = _read_json(flags["trust"]) if isinstance(flags.get("trust"), str) else None  # type: ignore[arg-type]
        if "trust" in flags and not isinstance(trust, dict):
            raise ValueError("the trust file is not a JSON object")
        # Exports can be large: list the folder first, and read one part at a time.
        if os.path.isdir(pos[0]) and audit_kind(_folder_names(pos[0])) == "export":
            if only:
                e(f"--{only} is for proof packages, not audit exports")
                return 2
            return _export_report(verify_export_folder(pos[0], trust=trust, max_age_ms=max_age_ms), as_json, o, e)
        files = read_proof_package(pos[0])
        if audit_kind(files) == "pack":
            if only:
                e(f"--{only} is for proof packages, not audit packs")
                return 2
            return _audit_report(verify_audit_pack(files, trust=trust, max_age_ms=max_age_ms), as_json, o, e)
    except (OSError, ValueError) as x:
        e(f"cannot read: {x}")
        return 2
    sealed = flags.get("manifest-sha256")
    v = verify_proof_package(files, trust=trust, max_age_ms=max_age_ms, expected_manifest_sha256=sealed.lower() if isinstance(sealed, str) else None,
                             ignore_cover=flags.get("ignore-cover") is True)
    if as_json:
        o(_dump(v))
        return 0 if v["ok"] else 1
    for w in v["warnings"]:
        e(f"warning: {w}")
    if not v["ok"]:
        o(f"FAILED: {PACK_REASONS.get(v['reason'], v['reason'])}{' (' + v['name'] + ')' if v.get('name') else ''} [{v['reason']}]")
        for f in v["failures"][:20]:
            o(f"  {f['name']}: {f['reason']}")
        return 1
    r, n = v["receipts"], v["files_matched"]
    o(f"OK: {r['total']} receipt{'' if r['total'] == 1 else 's'} checked, {r['with_message']} with the signed message, {r['fingerprint_only']} fingerprint only, {r['anchored']} with an outside timestamp")
    if n:
        o(f"{n} file{' is' if n == 1 else 's are'} listed in a stamped record")
    o("The cover pages match the receipts." if v["pages_checked"] else "The cover pages were not checked.")
    if v["keys_from"] == "package":
        _keys_used("package", v["key_ids"], o)
    return 0


def _keys_used(what: str, ids: dict[str, list[str]], o: Callable[[str], None]) -> None:
    o(f"Keys used (from the {what}):")
    for k in ids["attesters"]:
        o(f"  attester {k}")
    for k in ids["logs"]:
        o(f"  log {k}")
    o("To check against VERNOT's published keys, save https://api.vernot.dev/api/vernot/trust-keys and pass it with --trust.")


def _many(n: Any, w: str) -> str:
    return f"{n} {w}{'' if n == 1 else 's'}"


def _audit_why(r: str) -> str:
    from .audit_check import AUDIT_REASONS
    return f"{AUDIT_REASONS[r]} [{r}]" if r in AUDIT_REASONS else r


def _audit_end(v: dict[str, Any], o: Callable[[str], None], between: list[str]) -> None:
    r = v["receipts"]
    o(f"{_many(r['total'], 'receipt')} checked, {r['anchored']} with an outside timestamp")
    if r["undated"]:
        o(f"{r['undated']} in the log with no signed checkpoint from the first day, so the time on {'it' if r['undated'] == 1 else 'them'} is only the service's word")
    if r["recorded_failures"]:
        o(f"{_many(r['recorded_failures'], 'receipt')} {'records' if r['recorded_failures'] == 1 else 'record'} a message that failed a check when it was stamped")
    for line in between:
        o(line)
    o("Which receipts belong to the account is what VERNOT Cloud says. summary.pdf is a copy to read; this checked bundle.json, not the PDF.")
    if v["keys_from"] == "pack":
        _keys_used("pack", v["key_ids"], o)


def _audit_report(v: dict[str, Any], as_json: bool, o: Callable[[str], None], e: Callable[[str], None]) -> int:
    if as_json:
        o(_dump(v))
        return 0 if v["ok"] else 1
    for w in v["warnings"]:
        e(f"warning: {w}")
    if not v["ok"]:
        o(f"FAILED: {_audit_why(v['reason'])}{' (' + v['name'] + ')' if v.get('name') else ''}")
        for f in v["failures"][:20]:
            o(f"  {f['name']}: {f['reason']}")
        return 1
    o(f"OK: audit pack for account {v['company_id']}, {v['range']['from']} to {v['range']['to']}")
    _audit_end(v, o, [] if v["whole"] else ["This is one part. Check the folder that holds every part and the index to see that none is missing."])
    return 0


def _export_report(v: dict[str, Any], as_json: bool, o: Callable[[str], None], e: Callable[[str], None]) -> int:
    if as_json:
        o(_dump(v))
        return 0 if v["ok"] else 1
    for w in v["warnings"]:
        e(f"warning: {w}")
    for x in v["exports"]:
        o(f"{'ok    ' if x['ok'] else 'FAILED'} {x['from']} to {x['to']}: {_many(x['receipts'], 'receipt')} in {_many(x['parts'], 'file')}")
    if not v["ok"]:
        o(f"FAILED: {_audit_why(v['reason'])} ({v['name']})")
        for f in v["failures"][:20]:
            o(f"  {f['name']}: {f['reason']}{', ' + f['detail'] if f.get('detail') else ''}")
        return 1
    o(f"OK: {_many(len(v['exports']), 'export')} for account {v['company_id']}, every listed file is here and unchanged")
    _audit_end(v, o, [f"No export here covers {g['from'] if g['from'] == g['to'] else g['from'] + ' to ' + g['to']}" for g in v["gaps"]])
    return 0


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
    try:
        api_key, _ = _cli_key(env, deps.cwd)
    except ValueError as x:
        e(str(x))
        return 2
    if not api_key:
        e(f"the revocation feed needs an API key. {NO_KEY}")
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
    # The feed also carries custody entries (spec 12.2.1); load_trust has checked every entry is JSON.
    kinds = [json.loads(en["entry"]) for pg in pages for en in pg["entries"]]
    total = sum(1 for k in kinds if isinstance(k, dict) and k.get("type") == "revocation")
    o(f"saved registry snapshot dated {checked.feed_checked_at}: {total} revocations, {len(signers)} signer record{'' if len(signers) == 1 else 's'}: {out_path}")
    return 0


def run() -> None:
    """Console entry point."""
    sys.exit(main(sys.argv[1:]))


if __name__ == "__main__":
    run()
