# SPDX-License-Identifier: Apache-2.0
"""MCP (spec 6.4) and A2A (spec 6.5) bindings: what is signed and how a verified message is
checked against the plain JSON it travels with. Port of src/vernot/mcpEnvelope.ts and a2aEnvelope.ts
(NQ and SJ1 only; BQE placeholders are not handled here)."""
from __future__ import annotations

import hashlib
import json
from typing import Any, Optional

from .jcs import is_ijson_value, jcs
from .message import VernotJ

META_KEY = "vernot/envelope"
VERNOT_SIGN_EXT = "urn:vernot:ext:sign:v1"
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
    return {"jsonrpc": "2.0", "id": rpc_id, "error": {"code": ERROR_CODE, "message": f"vernot: {reason}", "data": {"vernot": reason}}}


# ─── MCP ───────────────────────────────────────────────────────────────────


def tool_call_message(name: str, args: dict[str, Any], vid: str, timestamp: str) -> VernotJ:
    return {"id": vid, "type": "tool_call", "content": signed_content(jcs({"name": name, "arguments": args})),
            "confidence": None, "metadata": {}, "timestamp": timestamp, "signature": ""}


def bind_tool_call(params: dict[str, Any], verified: VernotJ) -> tuple[bool, Any]:
    """(True, (name, arguments)) or (False, reason). The tool runs with the signed arguments."""
    if verified["type"] != "tool_call" or "mcp_method" in verified["metadata"]:  # a signed read or list is never a call
        return False, "binding_mismatch"
    name, plain = params.get("name"), params.get("arguments") or {}
    if not is_ijson_value({"name": name, "arguments": plain}):
        return False, "binding_mismatch"
    if is_digest(verified["content"]):
        return (True, (name, plain)) if content_signs(verified["content"], jcs({"name": name, "arguments": plain})) else (False, "binding_mismatch")
    try:
        signed = json.loads(verified["content"])
    except ValueError:
        return False, "invalid_message"
    if not isinstance(signed, dict) or not isinstance(signed.get("name"), str) or not isinstance(signed.get("arguments"), dict):
        return False, "invalid_message"
    if jcs(signed) != verified["content"]:
        return False, "invalid_message"
    if signed["name"] != name or jcs({"name": name, "arguments": plain}) != verified["content"]:
        return False, "binding_mismatch"
    return True, (signed["name"], signed["arguments"])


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


def message_context(m: dict[str, Any], in_reply_to: Optional[str] = None, stream: Optional[dict[str, Any]] = None) -> dict[str, str]:
    md = {"a2a_role": m["role"]}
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


def a2a_message_to_vernot(m: dict[str, Any], timestamp: str, in_reply_to: Optional[str] = None, stream: Optional[dict[str, Any]] = None) -> VernotJ:
    if not m.get("messageId"):
        raise ValueError("invalid_message: messageId required")
    if m.get("role") not in ("ROLE_USER", "ROLE_AGENT"):
        raise ValueError("invalid_message: role must be ROLE_USER or ROLE_AGENT")
    if not check_parts(m.get("parts")):
        raise ValueError("invalid_message: parts must be a non-empty list of A2A 1.0 parts")
    return {"id": m["messageId"], "type": "task_request" if m["role"] == "ROLE_USER" else "agent_message",
            "content": signed_content(jcs(m["parts"])), "confidence": None,
            "metadata": message_context(m, in_reply_to, stream), "timestamp": timestamp, "signature": ""}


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
    if verified["type"] not in A2A_TYPES or verified["id"] != m.get("messageId"):
        return False, "binding_mismatch"
    if not _same(verified["metadata"], message_context(m, in_reply_to, stream)):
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
