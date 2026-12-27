# python check.py <trail file> agent-key.json
import json
import sys

from vernot import KeyRecord, load_trail, verify_trail

key = KeyRecord.from_json(json.load(open(sys.argv[2])))
report = verify_trail(load_trail(sys.argv[1]), [key], require_sealed=True)
print("checks out" if report.ok else report.problems)
