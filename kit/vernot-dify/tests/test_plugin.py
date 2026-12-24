# SPDX-License-Identifier: Apache-2.0
"""Packages the plugin with Dify's CLI and runs it in Dify's own local plugin runner.

    pip install dify_plugin vernot pytest
    DIFY_CLI_PATH=/path/to/dify-plugin pytest tests/test_plugin.py
"""
import json
import subprocess
from pathlib import Path

import pytest

pytest.importorskip("dify_plugin")
from dify_plugin.config.integration_config import IntegrationConfig, find_dify_cli_path

CLI = find_dify_cli_path()
if not CLI:
    pytest.skip("needs Dify's plugin CLI (set DIFY_CLI_PATH)", allow_module_level=True)

from dify_plugin.core.entities.plugin.request import PluginInvokeType, ToolActions, ToolInvokeRequest, ToolValidateCredentialsRequest
from dify_plugin.entities.tool import ToolInvokeMessage
from dify_plugin.integration.run import PluginRunner
from pydantic import BaseModel

from vernot import load_or_create_identity, public_record, verify_trail


@pytest.fixture(scope="module")
def plugin(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("dify")
    pkg = tmp / "vernot.difypkg"
    subprocess.run([CLI, "plugin", "package", str(Path(__file__).parent.parent), "-o", str(pkg)], check=True, capture_output=True)
    me = load_or_create_identity(tmp / "agent-key.json")
    with PluginRunner(config=IntegrationConfig(dify_cli_path=CLI), plugin_package_path=str(pkg)) as runner:
        yield runner, me, (tmp / "agent-key.json").read_text()


def invoke(plugin, credentials=None, **params):
    runner, _, key = plugin
    return list(runner.invoke(
        PluginInvokeType.Tool, ToolActions.InvokeTool,
        payload=ToolInvokeRequest(user_id="u", provider="vernot", tool="sign_tool_call",
                                  credentials=credentials or {"agent_key": key}, tool_parameters=params),
        response_type=ToolInvokeMessage))


def test_signs_a_call_and_its_result(plugin):
    msgs = invoke(plugin, tool_name="issue_refund", tool_arguments='{"orderId": "A-1042"}', tool_result="refunded")
    out = next(m.message.json_object for m in msgs if m.type == ToolInvokeMessage.MessageType.JSON)
    assert out["verified"] and out["answered"] and out["stamps"] == ["none", "none"]
    records = json.loads(json.dumps(out["records"]))
    rep = verify_trail(records, [public_record(plugin[1])])
    assert rep.ok, rep.problems
    assert json.loads(plugin[2])["seed"] not in json.dumps(out)


def test_a_required_stamp_without_an_api_key_fails_the_step(plugin):
    with pytest.raises(Exception, match="needs a VERNOT Cloud API key"):
        invoke(plugin, tool_name="issue_refund", require_stamp=True)


def test_the_credential_check_refuses_a_bad_key(plugin):
    class Result(BaseModel):
        result: bool

    runner, _, key = plugin

    def check(agent_key):
        return list(runner.invoke(PluginInvokeType.Tool, ToolActions.ValidateCredentials, response_type=Result, payload=ToolValidateCredentialsRequest(
            user_id="u", provider="vernot", credentials={"agent_key": agent_key})))

    assert check(key)[0].result
    with pytest.raises(Exception, match="not a VERNOT identity file"):
        check("nope")


def test_a_stamping_service_that_is_down_only_stops_a_required_stamp(plugin):
    down = {"agent_key": plugin[2], "api_key": "k", "api_url": "http://127.0.0.1:9"}
    msgs = invoke(plugin, credentials=down, tool_name="issue_refund", tool_result="refunded")
    out = next(m.message.json_object for m in msgs if m.type == ToolInvokeMessage.MessageType.JSON)
    assert out["verified"] and "stamped" not in out["stamps"]
    with pytest.raises(Exception, match="Could not register the agent key"):
        invoke(plugin, credentials=down, tool_name="issue_refund", require_stamp=True)


def test_a_key_that_cannot_work_only_stops_a_required_stamp(plugin):
    bad = {"agent_key": plugin[2], "api_key": "vn_live_SECRET\nX", "api_url": "http://127.0.0.1:9"}
    msgs = invoke(plugin, credentials=bad, tool_name="issue_refund", tool_result="refunded")
    out = next(m.message.json_object for m in msgs if m.type == ToolInvokeMessage.MessageType.JSON)
    assert out["verified"] and "stamped" not in out["stamps"]
    with pytest.raises(Exception, match="API key") as e:
        invoke(plugin, credentials=bad, tool_name="issue_refund", require_stamp=True)
    assert "SECRET" not in str(e.value)
