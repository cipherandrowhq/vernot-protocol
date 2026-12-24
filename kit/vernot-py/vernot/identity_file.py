# SPDX-License-Identifier: Apache-2.0
"""A signing key kept in a local file, made on first use. Same file as the TypeScript loadOrCreateIdentity.

    me = load_or_create_identity()   # ~/.vernot/identity.json, or $VERNOT_HOME/identity.json

The file holds the key's seed (mode 0600, folder 0700). For production keep the seed in a
secret store or a KMS instead; this is the quick start.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Optional, Union

from .mldsa_levels import LEVELS
from .sdk import Identity, create_identity
from .verify import COMPOSITE, ML_DSA_44

__all__ = ["default_identity_path", "load_or_create_identity"]

# ML-DSA (FIPS 204) keygen takes a 32 byte seed at every level; SLH-DSA-SHAKE-128f takes 48.
_SEED_SIZE = {ML_DSA_44: 32, COMPOSITE: 64, **{a: (48 if a == "SLH-DSA-SHAKE-128f" else 32) for a in LEVELS}}


def default_identity_path() -> Path:
    return Path(os.environ.get("VERNOT_HOME") or Path.home() / ".vernot") / "identity.json"


def _load(p: Path) -> Identity:
    try:
        d = json.loads(p.read_bytes().decode("utf-8"))
        alg, seed = d.get("alg"), bytes.fromhex(d.get("seed", ""))
    except (ValueError, AttributeError, TypeError):  # said without the cause, which holds the file's text and the seed with it
        raise ValueError(f"{p}: not a VERNOT identity file") from None
    if d.get("vernot_identity") != 1 or alg not in _SEED_SIZE or len(seed) != _SEED_SIZE[alg]:
        raise ValueError(f"{p}: not a VERNOT identity file")
    idt = create_identity(seed=seed, alg=alg) if alg in LEVELS else create_identity(alg == COMPOSITE, seed)
    if d.get("key_id") and d["key_id"] != idt.key_id:
        raise ValueError(f"{p}: key_id does not match the seed")
    return idt


def load_or_create_identity(path: Optional[Union[str, Path]] = None, hybrid: bool = False, alg: str = ML_DSA_44) -> Identity:
    """The identity in `path`, made and saved there on first use. `hybrid` and `alg` only apply when it
    is made: alg="ML-DSA-65", "ML-DSA-87" or "SLH-DSA-SHAKE-128f" makes an optional higher-level or hash-based key (spec 8.8, 8.9)."""
    p = Path(path) if path else default_identity_path()
    if p.exists():
        return _load(p)
    p.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    seed = os.urandom(64 if hybrid else 48 if alg == "SLH-DSA-SHAKE-128f" else 32)
    idt = create_identity(hybrid, seed, alg)
    body = json.dumps({"vernot_identity": 1, "alg": idt.alg, "key_id": idt.key_id, "seed": seed.hex()})
    try:
        fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:  # another process made it first: use theirs
        return _load(p)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(body)
    return idt
