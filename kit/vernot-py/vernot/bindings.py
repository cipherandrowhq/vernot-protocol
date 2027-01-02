# SPDX-License-Identifier: Apache-2.0
"""MCP (spec 6.4) and A2A (spec 6.5) bindings: what is signed and how a verified message is
checked against the plain JSON it travels with. Port of src/vernot/mcpEnvelope.ts and a2aEnvelope.ts
(NQ and SJ1; for BQE only tools/call binding, where the plain arguments and vernot.* _meta are emptied)."""
from __future__ import annotations

import hashlib
import json
from typing import Any, Optional

from .jcs import is_ijson_value, jcs
from .message import VernotJ

META_KEY = "vernot/envelope"
VERNOT_SIGN_EXT = "https://vernot.dev/ext/sign/v1"
# Older peers look for the name used up to 0.7, so the header lists both.
SIGN_EXT_HEADER = VERNOT_SIGN_EXT + ", urn:vernot:ext:sign:v1"
CONTENT_MAX = 65535
ERROR_CODE = -32050


def _sha_hex(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def signed_content(body: str) -> str:
    """The body itself, or its digest form when over 65,535 bytes (spec 6.4)."""
    size = len(body.encode("utf-8"))
    if size <= CONTENT_MAX:
        return body
    return jcs({"vernot_digest": "sha256-jcs", "sha256": _sha_hex(body), "size": size})


def is_digest(content: str) -> bool:
    try:
        d = json.loads(content)
    except ValueError:
        return False
    return isinstance(d, dict) and "vernot_digest" in d


def content_signs(content: str, body: str) -> bool:
    if content == body:
        return True
    try:
        d = json.loads(content)
    except ValueError:
        return False
    if not isinstance(d, dict) or d.get("vernot_digest") != "sha256-jcs" or len(d) != 3 or jcs(d) != content:
        return False
    size = len(body.encode("utf-8"))
    return size > CONTENT_MAX and d.get("size") == size and d.get("sha256") == _sha_hex(body)


def refusal(rpc_id: Any, reason: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": rpc_id if isinstance(rpc_id, (str, int, float)) and not isinstance(rpc_id, bool) else None,
            "error": {"code": ERROR_CODE, "message": f"vernot: {reason}", "data": {"vernot": reason}}}


# ─── MCP ───────────────────────────────────────────────────────────────────


SIGNED_META_PREFIX = "vernot."


def signed_mcp_meta(meta: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    """The vernot.* members of a _meta (spec 6.4), or None when it has none."""
    picked = {k: v for k, v in (meta or {}).items() if k.startswith(SIGNED_META_PREFIX)}
    return picked or None


def _call_body(name: Any, args: Any, meta: Optional[dict[str, Any]]) -> dict[str, Any]:
    return {"name": name, "arguments": args, "_meta": meta} if meta else {"name": name, "arguments": args}


def unsigned_mcp_meta(meta: dict[str, Any]) -> dict[str, Any]:
    """A _meta without its vernot.* members (the envelope, vernot/envelope, stays)."""
    return {k: v for k, v in meta.items() if not k.startswith(SIGNED_META_PREFIX)}


def tool_call_message(name: str, args: dict[str, Any], vid: str, timestamp: str, meta: Optional[dict[str, Any]] = None) -> VernotJ:
    if meta is not None and not isinstance(meta, dict):
        raise TypeError("tools/call: _meta must be a JSON object")
    signed = signed_mcp_meta(meta)
    for k, v in (signed or {}).items():
        # The receiver refuses a signed member that is not I-JSON, so fail here, at the sender.
        if not is_ijson_value(v):
            raise TypeError(f'tools/call: _meta["{k}"] is signed and must be I-JSON (no functions, non-finite numbers or integers beyond 2^53 - 1)')
    return {"id": vid, "type": "tool_call", "content": signed_content(jcs(_call_body(name, args, signed))),
            "confidence": None, "metadata": {}, "timestamp": timestamp, "signature": ""}


def bind_tool_call(params: dict[str, Any], verified: VernotJ, fmt: str = "NQ2") -> tuple[bool, Any]:
    """(True, (name, arguments, meta)) or (False, reason). The tool runs with the signed arguments.
    meta is the signed vernot.* _meta members, or None: use it, never the plain ones.
    NQ: the plain vernot.* members must equal the signed ones. BQE: the plain arguments must be empty
    and the plain _meta must carry no vernot.* member; the decrypted ones are returned."""
    if verified["type"] != "tool_call" or "mcp_method" in verified["metadata"]:  # a signed read or list is never a call
        return False, "binding_mismatch"
    raw_meta = params.get("_meta")
    if raw_meta is not None and not isinstance(raw_meta, dict):
        return False, "invalid_message"
    name, plain = params.get("name"), params.get("arguments") or {}
    plain_meta = signed_mcp_meta(raw_meta)
    if not is_ijson_value(_call_body(name, plain, plain_meta)):
        return False, "binding_mismatch"
    bqe = fmt.startswith("BQE")  # the verifier names the suite: BQE3, BQE4 or BQE5
    if is_digest(verified["content"]):
        if bqe:  # signed by digest: only NQ, where the plain params carry the body
            return False, "invalid_message"
        ok = content_signs(verified["content"], jcs(_call_body(name, plain, plain_meta)))
        return (True, (name, plain, plain_meta)) if ok else (False, "binding_mismatch")
    try:
        signed = json.loads(verified["content"])
    except ValueError:
        return False, "invalid_message"
    if not isinstance(signed, dict) or not isinstance(signed.get("name"), str) or not isinstance(signed.get("arguments"), dict):
        return False, "invalid_message"
    if set(signed) - {"name", "arguments", "_meta"}:
        return False, "invalid_message"
    sm = signed.get("_meta")
    if "_meta" in signed and (not isinstance(sm, dict) or not sm or any(not k.startswith(SIGNED_META_PREFIX) for k in sm)):
        return False, "invalid_message"
    if jcs(signed) != verified["content"]:
        return False, "invalid_message"
    if signed["name"] != name:
        return False, "binding_mismatch"
    if bqe:
        # The signed vernot.* members travel only encrypted; a plain one is refused, equal or not.
        if plain or plain_meta is not None:
            return False, "binding_mismatch"
    elif jcs(_call_body(name, plain, plain_meta)) != verified["content"]:
        return False, "binding_mismatch"
    return True, (signed["name"], signed["arguments"], sm)


def result_body(r: dict[str, Any]) -> dict[str, Any]:
    b = {"content": r.get("content", []), "isError": r.get("isError") is True}
    if r.get("structuredContent") is not None:
        b["structuredContent"] = r["structuredContent"]
    return b


def tool_result_message(result: dict[str, Any], in_reply_to: str, vid: str, timestamp: str) -> VernotJ:
    return {"id": vid, "type": "tool_result", "content": signed_content(jcs(result_body(result))), "confidence": None,
            "metadata": {"in_reply_to": in_reply_to}, "timestamp": timestamp, "signature": ""}


def bind_tool_result(result: dict[str, Any], verified: VernotJ, request_vid: str, signer_key_id: str, expected_key_ids: list[str]) -> tuple[bool, Any]:
    if signer_key_id not in expected_key_ids:
        return False, "wrong_signer"
    if verified["type"] != "tool_result" or verified["metadata"].get("in_reply_to") != request_vid or "mcp_method" in verified["metadata"]:
        return False, "binding_mismatch"
    body = result_body(result)
    if not is_ijson_value(body):
        return False, "binding_mismatch"
    if is_digest(verified["content"]):
        return (True, body) if content_signs(verified["content"], jcs(body)) else (False, "binding_mismatch")
    if jcs(body) != verified["content"]:
        return False, "binding_mismatch"
    return True, json.loads(verified["content"])


# ─── MCP resources/read (spec 6.4, "Resource reads") ─────────────────────────

RESOURCE_READ = "resources/read"
KEYS_RESOURCE_URI = "vernot://keys/public"


def resource_read_message(uri: str, vid: str, timestamp: str) -> VernotJ:
    return {"id": vid, "type": "tool_call", "content": jcs({"uri": uri}), "confidence": None,
            "metadata": {"mcp_method": RESOURCE_READ}, "timestamp": timestamp, "signature": ""}


def bind_resource_read(params: dict[str, Any], verified: VernotJ, fmt: str = "NQ2") -> tuple[bool, Any]:
    """Checks a verified message is a signed read of exactly params["uri"]. Returns (True, uri) or (False, reason)."""
    if fmt == "BQE":
        return False, "invalid_message"
    if verified["type"] != "tool_call" or verified["metadata"].get("mcp_method") != RESOURCE_READ:
        return False, "binding_mismatch"
    uri = params.get("uri")
    if not isinstance(uri, str) or not is_ijson_value({"uri": uri}):
        return False, "binding_mismatch"
    try:
        signed = json.loads(verified["content"])
    except ValueError:
        return False, "invalid_message"
    if not isinstance(signed, dict) or list(signed) != ["uri"] or not isinstance(signed["uri"], str) or jcs(signed) != verified["content"]:
        return False, "invalid_message"
    return (True, signed["uri"]) if signed["uri"] == uri else (False, "binding_mismatch")


def resource_result_message(result: dict[str, Any], uri: str, in_reply_to: str, vid: str, timestamp: str) -> VernotJ:
    return {"id": vid, "type": "tool_result", "content": signed_content(jcs({"uri": uri, "contents": result.get("contents")})),
            "confidence": None, "metadata": {"in_reply_to": in_reply_to, "mcp_method": RESOURCE_READ}, "timestamp": timestamp,
            "signature": ""}


def bind_resource_result(result: dict[str, Any], uri: str, verified: VernotJ, request_vid: str, signer_key_id: str,
                         expected_key_ids: list[str], fmt: str = "NQ2") -> tuple[bool, Any]:
    if signer_key_id not in expected_key_ids:
        return False, "wrong_signer"
    if fmt == "BQE":
        return False, "invalid_message"
    md = verified["metadata"]
    if verified["type"] != "tool_result" or md.get("in_reply_to") != request_vid or md.get("mcp_method") != RESOURCE_READ:
        return False, "binding_mismatch"
    contents = result.get("contents")
    body = {"uri": uri, "contents": contents}
    if not isinstance(contents, list) or not is_ijson_value(body):
        return False, "binding_mismatch"
    return (True, {"contents": contents}) if content_signs(verified["content"], jcs(body)) else (False, "binding_mismatch")


# ─── MCP tools/list (spec 6.4, "Tool lists") ─────────────────────────────────

TOOLS_LIST = "tools/list"


def _list_request_body(cursor: Any) -> dict[str, Any]:
    return {} if cursor is None else {"cursor": cursor}


def tools_list_message(cursor: Optional[str], vid: str, timestamp: str) -> VernotJ:
    return {"id": vid, "type": "tool_call", "content": jcs(_list_request_body(cursor)), "confidence": None,
            "metadata": {"mcp_method": TOOLS_LIST}, "timestamp": timestamp, "signature": ""}


def bind_tools_list(params: Optional[dict[str, Any]], verified: VernotJ, fmt: str = "NQ2") -> tuple[bool, Any]:
    if fmt == "BQE":
        return False, "invalid_message"
    if verified["type"] != "tool_call" or verified["metadata"].get("mcp_method") != TOOLS_LIST:
        return False, "binding_mismatch"
    cursor = (params or {}).get("cursor")
    if cursor is not None and not isinstance(cursor, str):
        return False, "binding_mismatch"
    return (True, None) if jcs(_list_request_body(cursor)) == verified["content"] else (False, "binding_mismatch")


def _list_body(r: dict[str, Any]) -> dict[str, Any]:
    b: dict[str, Any] = {"tools": r.get("tools")}
    if r.get("nextCursor") is not None:
        b["nextCursor"] = r["nextCursor"]
    return b


def tools_list_result_message(result: dict[str, Any], in_reply_to: str, vid: str, timestamp: str) -> VernotJ:
    return {"id": vid, "type": "tool_result", "content": signed_content(jcs(_list_body(result))), "confidence": None,
            "metadata": {"in_reply_to": in_reply_to, "mcp_method": TOOLS_LIST}, "timestamp": timestamp, "signature": ""}


def bind_tools_list_result(result: dict[str, Any], verified: VernotJ, request_vid: str, signer_key_id: str,
                           expected_key_ids: list[str], fmt: str = "NQ2") -> tuple[bool, Any]:
    if signer_key_id not in expected_key_ids:
        return False, "wrong_signer"
    if fmt == "BQE":
        return False, "invalid_message"
    md = verified["metadata"]
    if verified["type"] != "tool_result" or md.get("in_reply_to") != request_vid or md.get("mcp_method") != TOOLS_LIST:
        return False, "binding_mismatch"
    body = _list_body(result)
    if not isinstance(body["tools"], list) or ("nextCursor" in body and not isinstance(body["nextCursor"], str)) or not is_ijson_value(body):
        return False, "binding_mismatch"
    return (True, body) if content_signs(verified["content"], jcs(body)) else (False, "binding_mismatch")


# ─── A2A ───────────────────────────────────────────────────────────────────

A2A_TYPES = {"agent_message", "agent_output", "task_request", "task_update", "task_result", "handoff", "approval_request",
             "approval_granted", "approval_denied", "error"}
_CONTEXT_KEYS = ["a2a_role", "a2a_context_id", "a2a_task_id", "a2a_reference_task_ids", "in_reply_to", "a2a_artifact_id",
                 "a2a_stream_seq", "a2a_append", "a2a_last_chunk", "a2a_stream_end"]


def check_parts(parts: Any) -> bool:
    if not isinstance(parts, list) or not parts:
        return False
    for p in parts:
        if not isinstance(p, dict):
            return False
        present = [f for f in ("text", "raw", "url", "data") if p.get(f) is not None]
        if len(present) != 1:
            return False
        for f in ("text", "raw", "url"):
            if p.get(f) is not None and not isinstance(p[f], str):
                return False
    return True


def _stream(md: dict[str, str], stream: Optional[dict[str, Any]]) -> dict[str, str]:
    if stream is None:
        return md
    md["a2a_stream_seq"] = str(int(stream["seq"]))
    if stream.get("append") is not None:
        md["a2a_append"] = "true" if stream["append"] else "false"
    if stream.get("lastChunk") is not None:
        md["a2a_last_chunk"] = "true" if stream["lastChunk"] else "false"
    if stream.get("end"):
        md["a2a_stream_end"] = "true"
    return md


_ROLE_03 = {"user": "ROLE_USER", "agent": "ROLE_AGENT"}


def role_of(role: Any) -> Optional[str]:
    """A2A 0.3 roles ("user", "agent") are the 1.0 roles under older names; both sign the same."""
    if role in ("ROLE_USER", "ROLE_AGENT"):
        return role
    return _ROLE_03.get(role) if isinstance(role, str) else None


def message_context(m: dict[str, Any], in_reply_to: Optional[str] = None, stream: Optional[dict[str, Any]] = None) -> dict[str, str]:
    md = {"a2a_role": role_of(m.get("role")) or m.get("role")}
    if m.get("contextId") is not None:
        md["a2a_context_id"] = m["contextId"]
    if m.get("taskId") is not None:
        md["a2a_task_id"] = m["taskId"]
    if m.get("referenceTaskIds"):
        md["a2a_reference_task_ids"] = jcs(m["referenceTaskIds"])
    if in_reply_to is not None:
        md["in_reply_to"] = in_reply_to
    return _stream(md, stream)


def artifact_context(a: dict[str, Any], task_id: str, in_reply_to: Optional[str] = None, stream: Optional[dict[str, Any]] = None) -> dict[str, str]:
    md = {"a2a_artifact_id": a["artifactId"], "a2a_task_id": task_id}
    if in_reply_to is not None:
        md["in_reply_to"] = in_reply_to
    return _stream(md, stream)


def _same(signed: dict[str, Any], want: dict[str, str]) -> bool:
    return all(signed.get(k) == want.get(k) for k in _CONTEXT_KEYS)


def a2a_message_to_vernot(m: dict[str, Any], timestamp: str, in_reply_to: Optional[str] = None, stream: Optional[dict[str, Any]] = None,
                          vernot_id: Optional[str] = None) -> VernotJ:
    """`vernot_id`: a fresh VERNOT id for a message signed again (a task's status message on each task read). The A2A
    messageId is then signed as metadata a2a_message_id, so each read passes the replay check and still binds."""
    if not m.get("messageId"):
        raise ValueError("invalid_message: messageId required")
    role = role_of(m.get("role"))
    if role is None:
        raise ValueError("invalid_message: role must be ROLE_USER or ROLE_AGENT (or 0.3 user or agent)")
    if not check_parts(m.get("parts")):
        raise ValueError("invalid_message: parts must be a non-empty list of A2A 1.0 parts")
    md = message_context(m, in_reply_to, stream)
    if vernot_id:
        md["a2a_message_id"] = m["messageId"]
    return {"id": vernot_id or m["messageId"], "type": "task_request" if role == "ROLE_USER" else "agent_message",
            "content": signed_content(jcs(m["parts"])), "confidence": None,
            "metadata": md, "timestamp": timestamp, "signature": ""}


def a2a_artifact_to_vernot(a: dict[str, Any], task_id: str, vid: str, timestamp: str, in_reply_to: Optional[str] = None,
                           stream: Optional[dict[str, Any]] = None) -> VernotJ:
    if not a.get("artifactId") or not task_id:
        raise ValueError("invalid_message: artifactId and taskId required")
    if not check_parts(a.get("parts")):
        raise ValueError("invalid_message: parts must be a non-empty list of A2A 1.0 parts")
    return {"id": vid, "type": "agent_output", "content": signed_content(jcs(a["parts"])), "confidence": None,
            "metadata": artifact_context(a, task_id, in_reply_to, stream), "timestamp": timestamp, "signature": ""}


def _bind_parts(plain: Any, verified: VernotJ) -> tuple[bool, Any]:
    if not is_ijson_value(plain):
        return False, "binding_mismatch"
    if is_digest(verified["content"]):
        if not check_parts(plain):
            return False, "invalid_message"
        return (True, plain) if content_signs(verified["content"], jcs(plain)) else (False, "binding_mismatch")
    try:
        signed = json.loads(verified["content"])
    except ValueError:
        return False, "invalid_message"
    if not check_parts(signed) or jcs(signed) != verified["content"]:
        return False, "invalid_message"
    if jcs(plain) != verified["content"]:
        return False, "binding_mismatch"
    return True, signed


def bind_a2a_message(m: dict[str, Any], verified: VernotJ, in_reply_to: Optional[str] = None, stream: Optional[dict[str, Any]] = None,
                     signer_key_id: Optional[str] = None, expected_key_ids: Optional[list[str]] = None) -> tuple[bool, Any]:
    if (in_reply_to is not None or expected_key_ids is not None) and (signer_key_id is None or signer_key_id not in (expected_key_ids or [])):
        return False, "wrong_signer"
    if verified["type"] not in A2A_TYPES:
        return False, "binding_mismatch"
    # The VERNOT id is the messageId, or (a message signed again) a fresh id with the messageId signed beside it.
    signed_id = verified["metadata"].get("a2a_message_id")
    if (signed_id != m.get("messageId") or verified["id"] == m.get("messageId")) if signed_id is not None else verified["id"] != m.get("messageId"):
        return False, "binding_mismatch"
    try:
        want = message_context(m, in_reply_to, stream)
    except (ValueError, TypeError, RecursionError):  # holds something canonical JSON can't, so nobody signed it
        return False, "binding_mismatch"
    if not _same(verified["metadata"], want):
        return False, "binding_mismatch"
    return _bind_parts(m.get("parts"), verified)


def bind_a2a_artifact(a: dict[str, Any], task_id: str, verified: VernotJ, in_reply_to: Optional[str] = None,
                      stream: Optional[dict[str, Any]] = None, signer_key_id: Optional[str] = None,
                      expected_key_ids: Optional[list[str]] = None) -> tuple[bool, Any]:
    if (in_reply_to is not None or expected_key_ids is not None) and (signer_key_id is None or signer_key_id not in (expected_key_ids or [])):
        return False, "wrong_signer"
    if verified["type"] not in A2A_TYPES:
        return False, "binding_mismatch"
    if not _same(verified["metadata"], artifact_context(a, task_id, in_reply_to, stream)):
        return False, "binding_mismatch"
    return _bind_parts(a.get("parts"), verified)
