# SPDX-License-Identifier: Apache-2.0
"""Signs one tool call, and its result when there is one, as its own trail. Plugins have no lasting disk, so the
agent key comes from the plugin's credential."""
import json
import warnings
from typing import Any, Optional

from vernot import Identity, Stamper, Trail, Vernot, create_identity, public_record, register_agent_key, verify_trail


def read_key(text: str) -> Identity:
    try:
        d = json.loads(text)
        seed = bytes.fromhex(d["seed"])
    except (ValueError, KeyError, TypeError):
        raise ValueError("The agent key is not a VERNOT identity file") from None
    if d.get("vernot_identity") != 1 or d.get("alg") != "ML-DSA-44" or len(seed) != 32:
        raise ValueError("The agent key is not an ML-DSA-44 VERNOT identity file")
    me = create_identity(seed=seed)
    if d.get("key_id") and d["key_id"] != me.key_id:
        raise ValueError("The agent key's key_id does not match its seed")
    return me


def connect(credentials: dict[str, Any], require_stamp: bool = True) -> tuple[Identity, Optional[Stamper]]:
    me = read_key(credentials.get("agent_key") or "")
    api_key = credentials.get("api_key")
    if not api_key:
        return me, None
    url = credentials.get("api_url") or "https://api.vernot.dev"
    try:
        reg = register_agent_key(url, api_key, me, "dify")
        error = reg.get("error") if reg["status"] == "failed" else None
    except (OSError, ValueError) as e:  # the service is down
        error = str(e) or "no answer"
    if error and require_stamp:  # else the stamps in the output say what happened
        raise ValueError(f"Could not register the agent key with VERNOT Cloud: {error}")
    try:
        return me, Stamper(url, api_key, signer_public_key=me.public_key)
    except ValueError as e:  # a key that cannot work does not stop the flow either
        if require_stamp:
            raise
        warnings.warn(f"VERNOT: signing without stamping. {e}", RuntimeWarning, stacklevel=2)
        return me, None


def as_json(text: Any) -> Any:
    """JSON when it parses, else the text itself."""
    if not isinstance(text, str):
        return text
    try:
        return json.loads(text)
    except ValueError:
        return text


def sign_step(me: Identity, stamper: Optional[Stamper], tool_name: str, arguments: Any, result: Any = None,
              is_error: bool = False, require_stamp: bool = False) -> dict[str, Any]:
    if not tool_name:
        raise ValueError("The tool name is empty")
    if require_stamp and stamper is None:
        raise ValueError("Stopping when a stamp fails needs a VERNOT Cloud API key")
    peers = [public_record(me)]
    trail = Trail(Vernot(me, peers), stamper=stamper, stamp="required" if require_stamp else "best_effort")
    answered = result not in (None, "")
    failed: Optional[Exception] = None
    try:
        trail.call("step", tool_name, as_json(arguments) if arguments not in (None, "") else {})
    except Exception as e:
        if not answered or not trail.records:
            raise
        failed = e  # the tool has run, so its result is signed either way
    if answered:
        try:
            trail.result("step", as_json(result), is_error=is_error)
        except Exception as e:
            failed = failed or e
    if failed:  # this step's output is the only copy: keep the records in the error
        raise ValueError(f"{failed}. The signed records so far: {json.dumps(trail.records)}") from failed
    trail.flush()
    report = verify_trail(trail.records, peers)
    return {
        "trail_id": trail.trail_id, "signer": me.key_id, "verified": report.ok, "problems": list(report.problems), "answered": answered,
        "stamps": [(r.get("stamp") or {}).get("status", "none") for r in trail.records],
        "records": trail.records,
        "public_key": peers[0].to_json(),
    }
