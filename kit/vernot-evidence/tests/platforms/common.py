"""Shared by the run_*.py scripts."""
import json
import os
import sys
import tempfile
import threading
import traceback

from vernot import Vernot, create_identity, public_record

from vernot_evidence import EvidenceRecorder, verify_evidence
from vernot_evidence.mcap_io import check_mcap

failed = []


def expect(name, ok, detail=""):
    print(f"{'ok  ' if ok else 'FAIL'} {name}" + (f"   {detail}" if detail != "" else ""), flush=True)
    if not ok:
        failed.append(name)


def together(jobs, timeout=60):
    """Runs [(function, args)] at once. One that raises or hangs is a failure, not a quiet absence."""
    def one(f, args):
        try:
            f(*args)
        except Exception as e:
            traceback.print_exc()
            expect(f"{f.__name__}{args} finished", False, repr(e))

    ts = [threading.Thread(target=one, args=j) for j in jobs]
    [t.start() for t in ts], [t.join(timeout) for t in ts]
    expect("all scenarios finished", not any(t.is_alive() for t in ts))


def finish():
    print(f"{len(failed)} failed" if failed else "all passed", flush=True)
    os._exit(1 if failed else 0)  # some of these libraries leave threads running


class Run:
    def __init__(self, name="bot"):
        self.dir, self.id, self.name = tempfile.mkdtemp(), create_identity(), name
        self.log, self.mcap = self.dir + "/run.jsonl", self.dir + "/run.mcap"
        self.rec = EvidenceRecorder(Vernot(self.id, [], format="binary"), self.log, name)

    def report(self):
        self.rec.close()
        return verify_evidence(self.log, [public_record(self.id, self.name, "ops")])

    def payload_problems(self, r):
        return check_mcap(self.mcap, r, self.log + ".salt")

    def decisions(self):
        with open(self.log) as f:
            return [r for r in map(json.loads, f) if r["k"] == "d"]


def count(r, stream):
    return sum(1 for s, _ in r.samples if s == stream)


sys.stdout.reconfigure(line_buffering=True)
