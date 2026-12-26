"""python3 scripts/ci/integration-report.test.py"""
import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("report", Path(__file__).with_name("integration-report.py"))
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)

EXPECT = [{"name": "mcp", "label": "MCP", "urgent": True}, {"name": "dspy", "label": "DSPy", "urgent": False}]


def res(mcp=True, dspy=True):
    return {n: {"name": n, "label": l, "urgent": n == "mcp", "ok": ok, "versions": {n: "1.0"}, "cause": "", "reason": "boom"}
            for n, l, ok in (("mcp", "MCP", mcp), ("dspy", "DSPy", dspy))}


def plan(now, before=None, issue=None):
    return report.plan(now, before or {}, EXPECT, issue, "URL")


def issue(*names):
    return {"number": 7, "body": f"text\n<!-- failing: {','.join(names)} -->"}


class Report(unittest.TestCase):
    def test_all_pass_says_nothing(self):
        self.assertEqual(plan(res()), [])

    def test_urgent_is_reported_the_first_day(self):
        (what, d), = plan(res(mcp=False))
        self.assertEqual((what, d["title"]), ("create", "Integration check: MCP failing on the newest release"))
        self.assertEqual(report.known(d), {"mcp"})

    def test_the_rest_on_the_second_day_in_a_row(self):
        self.assertEqual(plan(res(dspy=False)), [])
        self.assertEqual(plan(res(dspy=False), res()), [])
        self.assertEqual(plan(res(dspy=False), res(dspy=False))[0][0], "create")

    def test_no_second_message_while_nothing_changes(self):
        self.assertEqual(plan(res(mcp=False), res(mcp=False), issue("mcp")), [])

    def test_a_change_edits_the_issue_and_comments(self):
        steps = plan(res(mcp=False, dspy=False), res(dspy=False), issue("dspy"))
        self.assertEqual([s[0] for s in steps], ["edit", "comment"])
        self.assertIn("Now failing too: MCP.", steps[1][1]["body"])

    def test_fixed_closes_it(self):
        self.assertEqual([s[0] for s in plan(res(), res(mcp=False), issue("mcp"))], ["comment", "close"])

    def test_a_check_that_never_finished_is_not_a_pass(self):
        now = res()
        del now["dspy"]
        self.assertEqual(plan(now), [])
        now, before = res(), res()
        del now["dspy"], before["dspy"]
        self.assertEqual(plan(now, before)[0][0], "create")
        now = res()
        del now["mcp"]
        self.assertEqual(plan(now)[0][0], "create")


if __name__ == "__main__":
    unittest.main()
