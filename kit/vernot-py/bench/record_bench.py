# SPDX-License-Identifier: Apache-2.0
"""Hash speed, stamp and verify latency and peak memory of the Python file-stamp CLI. Offline (no stamp: signs only).

Run: PYTHONPATH=kit/vernot-py python3 kit/vernot-py/bench/record_bench.py [--big]"""
import base64
import json
import os
import resource
import shutil
import sys
import tempfile
import time

from vernot import hash_file, load_or_create_identity, mldsa44
from vernot.cli import main

d = tempfile.mkdtemp(prefix="vernot-bench-")
MB = 1 << 20
ident = load_or_create_identity(os.path.join(d, "id.json"))
b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731
trust = os.path.join(d, "trust.json")
json.dump({"signers": [{"public_key": b64(ident.public_key)}], "attester": {"public_key": b64(mldsa44.keygen()[0])},
           "receipt_log": {"origin": "x/log", "public_key": b64(mldsa44.keygen()[0])}}, open(trust, "w"))


def cli(args):
    t = time.perf_counter()
    code = main(args, lambda s: None, lambda s: None)
    return code, round((time.perf_counter() - t) * 1000)


rows = []
sizes = [("1MB", 1), ("100MB", 100)] + ([("1GB", 1024)] if "--big" in sys.argv else [])
for label, m in sizes:
    f = os.path.join(d, f"{label}.bin")
    with open(f, "wb") as fh:
        for _ in range(m // 8 or 1):
            fh.write(os.urandom(min(8 * MB, m * MB)))
    t = time.perf_counter()
    hash_file(f)
    hms = (time.perf_counter() - t) * 1000
    out = os.path.join(d, f"{label}.json")
    sc, sms = cli(["stamp", f, "--identity", os.path.join(d, "id.json"), "--out", out, "--no-stamp"])
    vd = os.path.join(d, f"v-{label}")
    os.mkdir(vd)
    os.symlink(f, os.path.join(vd, f"{label}.bin"))
    vc, vms = cli(["verify", "record", out, "--files", vd, "--trust", trust])
    rows.append({"label": label, "hashMBps": round(m / (hms / 1000)), "hashMs": round(hms), "signOnlyMs": sms, "signCode": sc, "verifyMs": vms, "verifyCode": vc})
    os.remove(f)
sp = os.path.join(d, "sparse.bin")
with open(sp, "wb") as fh:
    fh.truncate(4 << 30)
t = time.perf_counter()
h = hash_file(sp)
sms = (time.perf_counter() - t) * 1000
rows.append({"label": "4GiB sparse (zeros)", "hashMBps": round(4096 / (sms / 1000)), "hashMs": round(sms), "size": h["size"]})
print(json.dumps({"lang": "python", "version": sys.version.split()[0], "cpus": os.cpu_count(), "rows": rows,
                  "peakRssMB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024}, indent=1))
shutil.rmtree(d, ignore_errors=True)
