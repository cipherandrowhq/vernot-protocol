# SPDX-License-Identifier: Apache-2.0
"""A camera, a lock or an inspector signs what it saw of one step of an agreement, with its own key.

The two companies name the witness's key id in the agreement. When the step has started, whoever does it passes on
``witness_this`` (the agreement, the start and the step), so a statement can't be used for another agreement, another
step or a second try:

    from vernot.agreement_witness import witness_step
    saw = witness_step(Vernot(door_key, []), worker_key_id, witness_this, "Lid opened, 3 kg added")

``saw`` is plain JSON. It goes into the step's proof when the step is handed in. The agreement itself is TypeScript.
"""
from __future__ import annotations

import secrets
from typing import Any, Mapping

from .jcs import jcs
from .message import iso_ms
from .sdk import Vernot, public_record

__all__ = ["witness_step"]


def _is_hash(v: Any) -> bool:
    return isinstance(v, str) and len(v) == 64 and all(c in "0123456789abcdef" for c in v)


def witness_step(witness: Vernot, to: str, step: Mapping[str, str], says: str) -> dict[str, Any]:
    """Signs ``says`` about the open step in ``step`` for ``to``, the key id of the company that does the work."""
    if not isinstance(says, str) or not says.strip() or len(says.encode("utf-16-le", "surrogatepass")) // 2 > 1000:
        raise ValueError("witness_step: says must be 1 to 1000 characters")
    job, start, name = (step.get(k) for k in ("job", "start", "step"))
    if not _is_hash(job) or not _is_hash(start) or not isinstance(name, str) or not name:
        raise ValueError("witness_step: pass witness_this from the started step as it is")
    if not _is_hash(to):
        raise ValueError("witness_step: to is the key id of the company that does the work")
    content = jcs({"vernot_witness": 1, "job": job, "start": start, "step": name, "says": says})
    statement = witness.sign({"id": f"wit_{secrets.token_hex(8)}", "type": "document_verification", "content": content, "confidence": None,
                              "metadata": {}, "timestamp": iso_ms(witness.now_ms()), "signature": ""}, to)
    key = {**public_record(witness.identity).to_json(), "registered_at": "1970-01-01T00:00:00.000Z"}
    return {"key": key, "statement": statement}
