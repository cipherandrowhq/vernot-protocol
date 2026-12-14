# SPDX-License-Identifier: Apache-2.0
import json
import re

import pytest

from vernot import MESSAGE_TYPES, Vernot, create_identity, new_message, public_record


def test_new_message_signs_and_verifies():
    me, them = create_identity(), create_identity()
    peers = [public_record(me, "a", "o"), public_record(them, "b", "o")]
    env = Vernot(me, peers).sign(new_message("task_request", "Order 40 units"), them.key_id)
    r = Vernot(them, peers).verify(env, from_=me.key_id)
    assert r.verified
    assert r.msg["content"] == "Order 40 units"


def test_structured_content_and_metadata():
    order = {"sku": "1182", "qty": 40, "price": 12.5}
    m = new_message("tool_call", json.dumps(order), metadata={"tool": "place_order"}, confidence=0.9)
    assert json.loads(m["content"]) == order
    assert m["metadata"] == {"tool": "place_order"}
    assert m["confidence"] == 0.9
    assert m["signature"] == ""
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", m["timestamp"])


def test_unknown_type_lists_allowed():
    assert "task_request" in MESSAGE_TYPES
    with pytest.raises(ValueError, match="task_request"):
        new_message("whatever", "x")


def test_non_string_content_hint():
    with pytest.raises(TypeError, match="json.dumps"):
        new_message("agent_message", {"a": 1})  # type: ignore[arg-type]
