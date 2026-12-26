#!/usr/bin/env python3
"""Integration check: the newest release of every tool VERNOT plugs into, against our integration, end to end.

Models, VERNOT Cloud and phone lines are scripted, so there is no API spend and no secret. Each group installs its
tools at the newest release, runs our tests for them, and fails if a test was skipped or an older release got
installed. When a group fails it runs again; if it still fails, it runs once more on the tool's previous release, so
the report can say whether the tool's new release broke us or our own change did.

    python3 scripts/ci/framework-compat.py [--only gemini-ts,adk-py] [--jobs 3] [--summary out.md] [--failures out.md] [--json out.json]
    python3 scripts/ci/framework-compat.py --list      the groups, as a GitHub Actions matrix

`npm` groups install into this checkout's node_modules, so they run one after another; `--jobs` is for the others.
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import venv
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PY_KIT = ROOT / "kit" / "vernot-py"
WORK = Path(os.environ.get("COMPAT_VENV_DIR", "/tmp/vernot-compat"))
BASE_PIP = ["pytest", "pytest-asyncio", "opentelemetry-api", "opentelemetry-sdk"]


@dataclass
class Group:
    name: str
    label: str
    lead: list[str]                    # must be the newest release, or the group fails
    run: list[tuple[str, list[str]]]   # (folder, command); {dir} is the group's own folder
    kind: str = "py"                   # py: own venv. npm: this checkout. folder: own folder, npm.
    extra: list[str] = field(default_factory=list)  # newest that fits next to the lead
    urgent: bool = False               # reported on the first failure; the others on the second day in a row
    setup: list[tuple[str, list[str]]] = field(default_factory=list)
    env: dict[str, str] = field(default_factory=dict)
    node: str = "22"


# The public repository does not carry these; our tracing tests need them.
OTEL = ["@opentelemetry/context-async-hooks", "@opentelemetry/core", "@opentelemetry/sdk-trace"]


def ts(*tests: str) -> list[tuple[str, list[str]]]:
    return [(".", ["npx", "vitest", "run", "-c", "vitest.state-node.config.mts", *[f"src/vernot/__tests__/{t}.node-test.ts" for t in tests]])]


def py(*tests: str, kit: str = "kit/vernot-py") -> list[tuple[str, list[str]]]:
    return [(kit, ["{python}", "-m", "pytest", "-q", "-rs", "-p", "no:cacheprovider", *[f"tests/{t}.py" for t in tests]])]


def kit(name: str, *tests: str) -> list[tuple[str, list[str]]]:
    return [(f"kit/vernot-{name}", ["npx", "vitest", "run", *[f"test/{t}.spec.ts" for t in tests]])]


SDK = "@vernotprotocol/sdk"
GROUPS = [
    # The four most used ecosystems: reported the first day they fail.
    Group("mcp-ts", "MCP (TypeScript)", ["@modelcontextprotocol/sdk"], [("kit/vernot-mcp", ["npx", "vitest", "run", "test/cli.spec.ts", "test/kit.spec.ts", "test/cloud.spec.ts"])], "npm", ["zod"], True,
          setup=[("kit/vernot-mcp", ["npm", "ci", "--ignore-scripts"]), ("kit/vernot-mcp", ["npm", "install", "--no-save", "--ignore-scripts", "--force", "{lead}"]), ("kit/vernot-mcp", ["npm", "run", "build"])]),
    Group("mcp-py", "MCP (Python)", ["mcp"], py("test_mcp", "test_mcp_interop", "test_mcp_resources", "test_mcp_signed_meta", "test_mcp_faults"), extra=["anyio", "httpx"], urgent=True),
    Group("claude-ts", "Claude API (TypeScript)", ["@anthropic-ai/sdk"], ts("anthropicOtel"), "npm", OTEL, urgent=True),
    Group("claude-py", "Claude API (Python)", ["anthropic"], py("test_anthropic_otel"), urgent=True),
    Group("claude-agent-sdk-py", "Claude Agent SDK", ["claude-agent-sdk"], py("test_claude_agent_sdk"), urgent=True),
    Group("claude-code", "Claude Code", ["@anthropic-ai/claude-code"], [("kit/vernot-py", ["{python}", "scripts/claude_code_live.py"])], "folder", urgent=True, env={"CLAUDE": "{dir}/node_modules/.bin/claude"}),
    Group("langgraph-ts", "LangChain and LangGraph (TypeScript)", ["@langchain/core", "@langchain/langgraph"], ts("langgraph"), "npm", OTEL, urgent=True),
    Group("langgraph-py", "LangChain and LangGraph (Python)", ["langchain-core", "langgraph"], py("test_langchain", "test_langgraph_trace"), urgent=True),
    Group("langchain-kit-py", "LangChain agents (Python)", ["langchain"], [("kit/langchain-vernot", ["{python}", "-m", "pytest", "-q", "-rs", "-p", "no:cacheprovider", "tests"])],
          urgent=True, setup=[(".", ["{python}", "-m", "pip", "install", "-q", "--no-deps", "-e", "kit/langchain-vernot"])]),
    Group("vercel-ai-ts", "Vercel AI SDK", ["ai"], ts("vercelAiReal") + kit("chat", "ai-sdk"), "npm", ["zod"], True),
    # Everything else.
    Group("openai-agents-ts", "OpenAI Agents SDK (TypeScript)", ["@openai/agents-core", "@openai/agents-openai", "openai"], ts("openaiAgentsTracing"), "npm"),
    Group("openai-agents-py", "OpenAI Agents SDK (Python)", ["openai-agents"], py("test_openai_agents", "test_openai_agents_tracing")),
    Group("gemini-ts", "Gemini (TypeScript)", ["@google/genai"], ts("gemini"), "npm", OTEL),
    Group("gemini-py", "Gemini (Python)", ["google-genai"], py("test_gemini"), extra=["opentelemetry-instrumentation-google-genai"]),
    Group("a2a-ts", "A2A (TypeScript)", ["@a2a-js/sdk"], ts("a2aReal"), "npm"),
    Group("a2a-py", "A2A (Python)", ["a2a-sdk"], py("test_a2a_sdk"), extra=["a2a-sdk[http-server]", "httpx", "uvicorn"]),
    Group("xai-ts", "Grok (TypeScript)", ["openai"], ts("xai"), "npm"),
    Group("xai-py", "Grok (Python)", ["openai"], py("test_xai"), extra=["httpx"]),
    Group("mastra-ts", "Mastra", ["@mastra/core", "@mastra/observability"], ts("mastra"), "npm", OTEL),
    Group("kaibanjs-ts", "KaibanJS", ["kaibanjs"], ts("kaiban"), "npm", ["react"]),
    Group("strands-agentcore-py", "Strands Agents and Bedrock AgentCore", ["strands-agents", "bedrock-agentcore"], py("test_strands", "test_agentcore"), extra=["starlette", "httpx"]),
    Group("agent-framework-py", "Microsoft Agent Framework", ["agent-framework-core", "agent-framework-openai"], py("test_agent_framework")),
    Group("semantic-kernel-py", "Semantic Kernel", ["semantic-kernel"], py("test_semantic_kernel")),
    Group("pydantic-ai-py", "PydanticAI", ["pydantic-ai-slim"], py("test_pydantic_ai", "test_pydantic_ai_otel"), extra=["anthropic"]),
    Group("litellm-py", "LiteLLM", ["litellm"], py("test_litellm")),
    Group("adk-py", "Google ADK", ["google-adk"], py("test_adk")),
    Group("crewai-py", "CrewAI", ["crewai"], py("test_crewai")),
    Group("llamaindex-py", "LlamaIndex", ["llama-index-core"], py("test_llamaindex")),
    Group("autogen-py", "AutoGen", ["autogen-agentchat", "autogen-ext"], py("test_autogen")),
    Group("haystack-py", "Haystack", ["haystack-ai"], py("test_haystack")),
    Group("smolagents-py", "smolagents", ["smolagents"], py("test_smolagents")),
    Group("dspy-py", "DSPy", ["dspy"], py("test_dspy")),
    Group("langflow-py", "Langflow", ["lfx"], py("test_langflow"), extra=["langchain-openai"]),
    Group("letta-py", "Letta", ["letta-client"], py("test_letta"), extra=["httpx"]),
    Group("instructor-py", "Instructor", ["instructor"], py("test_instructor"), extra=["openai"]),
    Group("upsonic-py", "Upsonic", ["upsonic"], py("test_upsonic"), extra=["upsonic[otel]", "sentry-sdk<3"]),
    Group("livekit-py", "LiveKit", ["livekit-agents"], py("test_livekit")),
    Group("pipecat-py", "Pipecat", ["pipecat-ai"], py("test_pipecat", "test_pipecat_pipeline")),
    Group("twilio-ts", "Twilio Agent Connect", ["twilio-agent-connect"], kit("twilio", "tac"), "npm"),
    Group("playwright-ts", "Playwright (browser agents)", ["playwright"], kit("browser", "playwright.live"), "npm", setup=[(".", ["npx", "playwright", "install", "--with-deps", "chromium"])]),
    Group("n8n", "n8n", ["n8n"], [("kit/vernot-n8n", ["npm", "test"]), ("kit/vernot-n8n", ["node", "test/live/run.mjs"])], "folder", env={"N8N_DIR": "{dir}"}, node="24",
          setup=[("kit/vernot-n8n", ["npm", "install", "--no-save", "--ignore-scripts"])]),
    Group("flowise", "Flowise", ["flowise"], [("kit/vernot-flowise", ["npx", "vitest", "run"]), ("kit/vernot-flowise", ["node", "test/live/run.mjs"])], "folder", env={"FLOWISE_DIR": "{dir}"},
          setup=[(".", ["npm", "install", "--no-save", "--ignore-scripts", "--force", f"{SDK}@latest"]), ("kit/vernot-flowise", ["node", "build.mjs"])]),
    Group("activepieces-ts", "Activepieces", ["@activepieces/pieces-framework"], kit("activepieces", "piece"), "npm", setup=[("kit/vernot-activepieces", ["node", "build.mjs"])]),
    Group("pi", "Pi", ["@earendil-works/pi-coding-agent"], [("kit/vernot-pi", ["npx", "vitest", "run"]), ("kit/vernot-pi", ["node", "test/live/run.mjs"])], "folder", env={"PI_DIR": "{dir}"},
          setup=[(".", ["sdk"]), (".", ["node", "kit/build-kit.mjs", "kit/vernot-pi"])]),
    Group("dify", "Dify", ["dify-plugin"], [("kit/vernot-dify", ["{python}", "-m", "pytest", "-q", "-rs", "-p", "no:cacheprovider", "tests/test_plugin.py"])], extra=["uv"],
          # Dify's runner installs the plugin with uv, which GitHub's machines do not have.
          env={"DIFY_CLI_PATH": "{dir}/dify-plugin", "PATH": "{dir}/bin:" + os.environ["PATH"]},
          setup=[(".", ["dify-cli"])]),
    Group("evidence-py", "Robot and vehicle logs", ["mcap"], [("kit/vernot-evidence", ["{python}", "-m", "pytest", "-q", "-rs", "-p", "no:cacheprovider", "tests",
          # Formant's package pins a grpcio that no longer installs on current Python, so its one test is left out here.
          "--deselect", "tests/test_platforms.py::test_formant_signs_the_contents_of_a_file_posted_by_path"])],
          extra=["numpy", "pyarrow", "gymnasium", "viam-sdk", "paho-mqtt", "pillow"], setup=[(".", ["{python}", "-m", "pip", "install", "-q", "--no-deps", "-e", "kit/vernot-evidence"])]),
    Group("mavlink-py", "Drones (MAVLink)", ["pymavlink"], [("kit/vernot-mavlink", ["{python}", "-m", "pytest", "-q", "-rs", "-p", "no:cacheprovider", "tests"])],
          setup=[(".", ["{python}", "-m", "pip", "install", "-q", "--no-deps", "-e", "kit/vernot-evidence", "-e", "kit/vernot-mavlink"])]),
]


class Failed(Exception):
    pass


def fetch(url: str) -> dict:
    for wait in (2, 8, 0):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "integration-check"}), timeout=60) as r:
                return json.load(r)
        except (urllib.error.URLError, TimeoutError) as e:
            if not wait:
                raise Failed(f"{url} did not answer: {e}") from e
            time.sleep(wait)
    raise AssertionError


def releases(pkg: str, npm: bool) -> tuple[str, str | None]:
    """The newest release and the one before it, pre-releases left out."""
    if npm:
        d = fetch("https://registry.npmjs.org/" + pkg.replace("/", "%2f"))
        newest, dates = d["dist-tags"]["latest"], {v: d["time"].get(v, "") for v, x in d["versions"].items() if not x.get("deprecated")}
    else:
        d = fetch(f"https://pypi.org/pypi/{pkg}/json")
        newest = d["info"]["version"]
        dates = {v: f[0]["upload_time"] for v, f in d["releases"].items() if f and not f[0].get("yanked")}
    older = [v for v in dates if re.fullmatch(r"\d+(\.\d+)*", v) and key(v) < key(newest)]
    return newest, max(older, key=key, default=None)


def key(v: str) -> tuple[int, ...]:
    return tuple(int(x) for x in re.findall(r"\d+", v)[:4])


def sh(cmd: list[str], cwd: Path, env: dict[str, str]) -> str:
    print("+", " ".join(cmd), flush=True)
    base = {k: v for k, v in os.environ.items() if k != "TRACEPARENT"}  # a trace of this run is not the test's
    try:
        p = subprocess.run(cmd, cwd=cwd, env={**base, **env}, text=True, capture_output=True, timeout=900)
    except subprocess.TimeoutExpired as e:
        raise Failed(f"`{' '.join(cmd[:4])}` took over 15 minutes") from e
    out = re.sub(r"\x1b\[[0-9;]*m", "", p.stdout + p.stderr).strip()
    if p.returncode:
        raise Failed(f"`{' '.join(cmd[:6])}` failed\n" + "\n".join(out.splitlines()[-40:]))
    return out


def dify_cli(to: Path) -> None:
    arch = {"x86_64": "amd64", "aarch64": "arm64"}.get(platform.machine(), platform.machine())
    want = f"dify-plugin-{platform.system().lower()}-{arch}"
    url = f"https://github.com/langgenius/dify-plugin-daemon/releases/latest/download/{want}"
    try:
        with urllib.request.urlopen(url, timeout=120) as r, open(to, "wb") as f:
            shutil.copyfileobj(r, f)
    except (urllib.error.URLError, TimeoutError) as e:
        raise Failed(f"Dify's command line tool did not download: {e}") from e
    to.chmod(0o755)


def attempt(g: Group, vers: dict[str, str]) -> tuple[dict[str, str], str]:
    """Installs the group at `vers` and runs it. Returns what was installed and the end of the output."""
    home = WORK / g.name
    home.mkdir(parents=True, exist_ok=True)
    npm = g.kind != "py"
    python = sys.executable
    if g.kind == "py" or any("{python}" in c for _, c in g.run):
        if not (home / "bin" / "python").exists():
            venv.create(home, with_pip=True)
        python = str(home / "bin" / "python")
        # The lead comes first and exact: with a loose name, pip once chose a two-year-old ADK to get a newer OpenTelemetry.
        lead = [] if npm else [f"{p}=={v}" for p, v in vers.items()]
        sh([python, "-m", "pip", "install", "-q", "--upgrade", *lead, *([] if npm else g.extra), "-e", str(PY_KIT), *BASE_PIP], ROOT, {})
    if npm:
        want = [f"{p}@{v}" for p, v in vers.items()]
        if g.kind == "npm":
            # --force, not --legacy-peer-deps: that one removes vite, which vitest only asks for as a peer.
            sh(["npm", "install", "--no-save", "--ignore-scripts", "--force", *want, *[f"{x}@latest" for x in g.extra]], ROOT, {})
            at = ROOT / (g.setup[0][0] if g.name == "mcp-ts" else ".")
        else:
            (home / "package.json").write_text('{"private":true}')
            sh(["npm", "install", "--no-audit", "--no-fund", "--legacy-peer-deps", *want, *[f"{x}@latest" for x in g.extra]], home, {})
            at = home
    fill = {"{dir}": str(home), "{python}": python, "{lead}": " ".join(f"{p}@{v}" for p, v in vers.items())}

    def f(s: str) -> str:
        for a, b in fill.items():
            s = s.replace(a, b)
        return s
    env = {k: f(v) for k, v in g.env.items()}
    for cwd, cmd in g.setup:
        if cmd == ["dify-cli"]:
            dify_cli(home / "dify-plugin")
        elif cmd == ["sdk"]:  # the open repo builds its own SDK, which on a release day npm does not have yet
            if (ROOT / "npm/build.mjs").exists():
                sh(["npm", "run", "build:npm"], ROOT, env)
        else:
            sh([f(x) for x in cmd], ROOT / cwd, env)

    if npm:
        got = {p: json.loads((at / "node_modules" / p / "package.json").read_text())["version"] for p in vers}
    else:
        names = [*vers, *[re.split(r"[<>=\[]", x)[0] for x in g.extra]]
        got = json.loads(sh([python, "-c", "import importlib.metadata as m, json, sys; print(json.dumps({p: m.version(p) for p in sys.argv[1:]}))", *names], ROOT, {}))
    behind = [f"{p} {got[p]} instead of {v}" for p, v in vers.items() if key(got[p]) != key(v)]
    if behind:
        raise Failed("not the release we asked for: " + ", ".join(behind))

    ends = []
    for cwd, cmd in g.run:
        out = sh([f(x) for x in cmd], ROOT / cwd, env)
        if re.search(r"^SKIPPED |Tests\s.*\bskipped\b|\b\d+ skipped\b|^[#ℹ] skipped [1-9]", out, re.M):
            raise Failed("some tests were skipped, so this proves nothing\n" + "\n".join(out.splitlines()[-25:]))
        if not re.search(r"\b\d+ passed\b|^PASS |^[#ℹ] pass [1-9]", out, re.M):
            raise Failed("no test ran\n" + "\n".join(out.splitlines()[-25:]))
        ends.append("\n".join(out.splitlines()[-3:]))
    return got, "\n".join(ends)


def check(g: Group) -> dict:
    t0, npm = time.time(), g.kind != "py"
    r = {"name": g.name, "label": g.label, "urgent": g.urgent, "ok": False, "versions": {}, "reason": "", "cause": ""}
    try:
        both = {p: releases(p, npm) for p in g.lead}
        newest = r["versions"] = {p: v[0] for p, v in both.items()}
        try:
            r["versions"], log = attempt(g, newest)
        except Failed as e:
            print(e, "\nTrying once more.", flush=True)
            r["versions"], log = attempt(g, newest)
        print(log, flush=True)
        r["ok"] = True
    except Failed as e:
        r["reason"] = str(e)
        print(e, flush=True)
        before = {p: v[1] for p, v in both.items() if v[1]} if r["versions"] else {}
        if before:
            old = ", ".join(f"{p} {v}" for p, v in before.items())
            try:
                attempt(g, before)
                r["cause"] = f"Works on the release before it ({old}), so the new release broke it."
            except Failed:
                r["cause"] = f"Fails on the release before it too ({old}), so look at our own change or the test first."
    r["seconds"] = round(time.time() - t0)
    return r


def versions(r: dict) -> str:
    return ", ".join(f"{k} {v}" for k, v in r["versions"].items())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    ap.add_argument("--jobs", type=int, default=1)
    ap.add_argument("--list", action="store_true")
    for x in ("summary", "failures", "json"):
        ap.add_argument(f"--{x}", default="")
    a = ap.parse_args()
    only = {x for x in a.only.split(",") if x}
    unknown = only - {g.name for g in GROUPS}
    if unknown:
        ap.error("no such group: " + ", ".join(sorted(unknown)))
    todo = [g for g in GROUPS if not only or g.name in only]
    if a.list:
        print(json.dumps({"include": [{"name": g.name, "label": g.label, "node": g.node, "urgent": g.urgent} for g in todo]}))
        return 0
    # Kits are built inside the checkout too, so only Python groups with no build step share the time.
    apart = [g for g in todo if g.kind == "py"]
    with ThreadPoolExecutor(max(1, a.jobs)) as pool:
        later = {g.name: pool.submit(check, g) for g in apart}
        done = {g.name: check(g) for g in todo if g.kind != "py"}
        done.update({n: x.result() for n, x in later.items()})
    rows = [done[g.name] for g in todo]
    text = "\n".join(["| Integration | Result | Versions | Seconds |", "|---|---|---|---|",
                      *[f"| {r['label']} | {'pass' if r['ok'] else '**FAIL**'} | {versions(r)} | {r['seconds']} |" for r in rows]]) + "\n"
    print(text)
    if a.summary:
        Path(a.summary).write_text(text)
    if a.json:
        Path(a.json).write_text(json.dumps(rows, indent=1))
    if a.failures:
        Path(a.failures).write_text("".join(f"### {r['label']}\nVersions: {versions(r)}\n{r['cause']}\n```\n{r['reason'][-3000:]}\n```\n" for r in rows if not r["ok"]))
    return 0 if all(r["ok"] for r in rows) else 1


if __name__ == "__main__":
    sys.exit(main())
