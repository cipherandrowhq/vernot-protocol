#!/usr/bin/env python3
"""Turns the results of the daily integration check into one GitHub issue, assigned to the people who should know.

    python3 scripts/ci/integration-report.py --now DIR --before DIR --expect groups.json --run-url URL [--assign a,b] [--dry-run]

An urgent integration is reported the first day it fails; the others once they fail two days in a row, so a passing
hiccup wakes nobody. The issue gets a comment only when the list changes, and closes itself when everything passes.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.request
from pathlib import Path

LABEL = "integration-check"


def load(folder: str) -> dict[str, dict]:
    files = Path(folder).rglob("*.json") if folder and Path(folder).exists() else []
    return {r["name"]: r for f in files for r in json.loads(f.read_text())}


def failing(now: dict[str, dict], before: dict[str, dict], known: set[str]) -> dict[str, dict]:
    """What to report: urgent, or failing for the second time in a row, or already reported and still failing."""
    return {n: r for n, r in now.items() if not r["ok"] and (r["urgent"] or n in known or (before and not before.get(n, {"ok": False})["ok"]))}


def known(issue: dict | None) -> set[str]:
    m = re.search(r"<!-- failing: (.*?) -->", (issue or {}).get("body") or "")
    return {x for x in m[1].split(",") if x} if m else set()


def text(bad: dict[str, dict], total: int, run_url: str) -> str:
    out = [f"{len(bad)} of {total} integrations fail on the newest release of the tool. The rest pass.\n"]
    for r in bad.values():
        vers = ", ".join(f"{k} {v}" for k, v in r["versions"].items()) or "nothing installed"
        out.append(f"### {r['label']}\n{r['cause']}\n\nTested: {vers}\n\n<details><summary>What failed</summary>\n\n````\n{r['reason'][-2500:]}\n````\n</details>\n")
    out.append(f"Run it again: `python3 scripts/ci/framework-compat.py --only {','.join(bad)}`\n\nFull run: {run_url}\n")
    return "\n".join(out)[:60000] + f"\n<!-- failing: {','.join(sorted(bad))} -->"


def plan(now: dict, before: dict, expect: list[dict], issue: dict | None, run_url: str) -> list[tuple[str, dict]]:
    """The changes to make, as (what, fields): create, edit, comment or close."""
    for g in expect:  # a machine that died leaves no result
        now.setdefault(g["name"], {"name": g["name"], "label": g["label"], "urgent": g["urgent"], "ok": False, "versions": {}, "cause": "The check did not finish.", "reason": "No result was saved."})
    was = known(issue)
    bad = failing(now, before, was)
    names = ", ".join(r["label"] for r in bad.values())
    title = f"Integration check: {names if len(bad) < 4 else f'{len(bad)} integrations'} failing on the newest release"
    if not bad:
        return [("comment", {"body": f"Everything passes again: {run_url}"}), ("close", {"state": "closed"})] if issue else []
    body = {"title": title, "body": text(bad, len(now), run_url)}
    if not issue:
        return [("create", body)]
    if set(bad) == was:
        return []
    new, fixed = [bad[n]["label"] for n in bad if n not in was], [now[n]["label"] if n in now else n for n in sorted(was) if n not in bad]
    said = [f"Now failing too: {', '.join(new)}." if new else "", f"Passing again: {', '.join(fixed)}." if fixed else "", run_url]
    return [("edit", body), ("comment", {"body": "\n\n".join(x for x in said if x)})]


def main() -> int:
    ap = argparse.ArgumentParser()
    for x in ("now", "before", "expect", "run-url", "assign"):
        ap.add_argument(f"--{x}", default="")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    now = load(a.now)
    expect = json.loads(Path(a.expect).read_text())["include"]

    def api(method: str, path: str, data: dict | None = None):
        req = urllib.request.Request(f"https://api.github.com/repos/{os.environ['REPO']}{path}", method=method, data=json.dumps(data).encode() if data else None,
                                     headers={"Authorization": f"Bearer {os.environ['GH_TOKEN']}", "Accept": "application/vnd.github+json"})
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)

    issue = None if a.dry_run else next((i for i in api("GET", f"/issues?state=open&labels={LABEL}&creator=github-actions%5Bbot%5D&per_page=1")), None)
    for what, data in plan(now, load(a.before), expect, issue, a.run_url):
        print(f"{what}: {data.get('title') or data.get('body') or data.get('state')}")
        if a.dry_run:
            continue
        if what == "create":
            api("POST", "/issues", {**data, "labels": [LABEL], "assignees": [x for x in a.assign.split(",") if x]})
        elif what == "comment":
            api("POST", f"/issues/{issue['number']}/comments", data)
        else:
            api("PATCH", f"/issues/{issue['number']}", data)
    ok = sum(r["ok"] for r in now.values())
    print(f"{ok} of {len(now)} pass")
    return 0


if __name__ == "__main__":
    sys.exit(main())
