# SPDX-License-Identifier: Apache-2.0
"""Installs the published plugin from the Marketplace in a full, throwaway Dify server and runs two workflows with it.

Start a fresh Dify (its docker/docker-compose.yaml, no account made yet), then, with no VERNOT Cloud key needed:

    pip install vernot requests pyyaml
    python tests/full_server.py http://localhost
"""
import base64, copy, json, secrets, sys, tempfile, time
from pathlib import Path

import requests, yaml
from vernot import load_or_create_identity, public_record, verify_trail

HOST = sys.argv[1] if len(sys.argv) > 1 else "http://localhost"
PLUGIN = "cipherandrow/vernot"
PROVIDER = PLUGIN + "/vernot"
s = requests.Session()
s.trust_env = False


def call(method, path, ok=True, **body):
    r = s.request(method, HOST + "/console/api" + path, headers={"X-CSRF-Token": s.cookies.get("csrf_token", "")}, timeout=120, json=body or None)
    if ok and r.status_code >= 300:
        raise SystemExit(f"{method} {path}: {r.status_code} {r.text[:400]}")
    return r.json() if ok else r


def check(name, good, detail=""):
    print("ok  " if good else "FAIL", name, "" if good else detail)
    if not good:
        raise SystemExit(1)


def sign_in():
    who = {"email": "test@example.test", "password": secrets.token_hex(8) + "aA1"}
    call("POST", "/setup", name="test", **who)
    call("POST", "/login", email=who["email"], password=base64.b64encode(who["password"].encode()).decode(), remember_me=True)


def install():
    listing = requests.get(f"https://marketplace.dify.ai/api/v1/plugins/{PLUGIN}", timeout=30).json()["data"]["plugin"]
    call("POST", "/workspaces/current/plugin/install/marketplace", plugin_unique_identifiers=[listing["latest_package_identifier"]])
    for _ in range(40):
        task = call("GET", "/workspaces/current/plugin/tasks?page=1&page_size=1")["tasks"][0]
        if task["status"] in ("success", "failed"):
            break
        time.sleep(3)
    check(f"version {listing['latest_version']} installs from the Marketplace", task["status"] == "success", task)


def node(name, kind, **data):
    return {"id": name, "type": "custom", "position": {"x": 0, "y": 0}, "data": {"type": kind, "title": name, **data}}


def tool(name, provider, tool_name, settings, inputs):
    return node(name, "tool", provider_id=provider, provider_name=provider, provider_type="builtin", tool_name=tool_name, tool_label=tool_name,
                version="2", tool_node_version="2", tool_configurations={k: {"type": "constant", "value": v} for k, v in settings.items()},
                tool_parameters={k: {"type": "mixed", "value": v} for k, v in inputs.items()})


CLOCK = tool("clock", "time", "current_time", {"format": "%Y-%m-%d", "timezone": "UTC"}, {})


def sign(result, require_stamp):
    return tool("sign", PROVIDER, "sign_tool_call", {"is_error": False, "require_stamp": require_stamp},
                {"tool_name": "current_time", "tool_arguments": '{"timezone": "UTC"}', "tool_result": result})


def run(name, steps):
    """Publishes start, the steps, end, and runs it through Dify's API as a customer's program would."""
    outs = [{"variable": "signed", "value_selector": ["sign", "json"], "value_type": "array[object]"}]
    nodes = [node("start", "start", variables=[]), *copy.deepcopy(steps), node("end", "end", outputs=outs)]
    edges = [{"id": f"{a['id']}-{b['id']}", "source": a["id"], "target": b["id"], "sourceHandle": "source", "targetHandle": "target", "type": "custom",
              "data": {"sourceType": a["data"]["type"], "targetType": b["data"]["type"]}} for a, b in zip(nodes, nodes[1:])]
    dsl = {"kind": "app", "version": "0.3.0", "app": {"name": name, "mode": "workflow", "icon": "x", "icon_background": "#FFF", "description": ""},
           "workflow": {"graph": {"nodes": nodes, "edges": edges}, "features": {}, "environment_variables": [], "conversation_variables": []}}
    app = call("POST", "/apps/imports", mode="yaml-content", yaml_content=yaml.safe_dump(dsl))["app_id"]
    call("POST", f"/apps/{app}/workflows/publish", marked_name="", marked_comment="")
    token = call("POST", f"/apps/{app}/api-keys")["token"]
    r = s.post(HOST + "/v1/workflows/run", headers={"Authorization": "Bearer " + token}, timeout=120,
               json={"inputs": {}, "response_mode": "blocking", "user": "test"}).json()
    ran = call("GET", f"/apps/{app}/workflow-runs/{r['workflow_run_id']}/node-executions")["data"]
    return r["data"], {n["node_id"]: n["status"] for n in ran}


def change_one_date(x):
    """Changes the first digit of the signed result, inside the encoded message."""
    wire = x[1]["envelope"]["wire"]
    raw = base64.urlsafe_b64decode(wire + "=" * (-len(wire) % 4))
    at = raw.index(b'"output":"') + 10
    x[1]["envelope"]["wire"] = base64.urlsafe_b64encode(raw[:at] + b"9" + raw[at + 1:]).decode().rstrip("=")
    return x


sign_in()
install()
with tempfile.TemporaryDirectory() as tmp:
    me = load_or_create_identity(Path(tmp) / "agent-key.json")
    key = (Path(tmp) / "agent-key.json").read_text()
add = f"/workspaces/current/tool-provider/builtin/{PROVIDER}/add"
bad = call("POST", add, ok=False, type="api-key", name="bad", credentials={"agent_key": "{}"})
check("a wrong agent key is refused", bad.status_code == 400 and "not a VERNOT identity file" in bad.text, bad.text[:400])
call("POST", add, type="api-key", name="good", credentials={"agent_key": key})

out, ran = run("sign after a tool", [CLOCK, sign("{{#clock.text#}}", False)])
check("a workflow signs a tool's call and result", out["status"] == "succeeded", out)
signed = out["outputs"]["signed"][0]
records, known = signed["records"], [public_record(me)]
check("the records pass a check outside Dify", len(records) == 2 and verify_trail(records, known).ok)
check("one changed digit fails that check", not verify_trail(change_one_date(copy.deepcopy(records)), known).ok)
check("the private key is not in the output", json.loads(key)["seed"] not in json.dumps(out))

out, ran = run("stop before a tool", [sign("", True), CLOCK])
check("a required stamp with no API key stops the step", ran.get("sign") == "failed" and "needs a VERNOT Cloud API key" in out["error"], out)
check("the tool after it does not run", "clock" not in ran, ran)
