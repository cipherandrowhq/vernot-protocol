import hashlib, json

def digest(prev, event):
    return hashlib.sha256((prev + json.dumps(event, sort_keys=True)).encode()).hexdigest()

def append(log, event):
    prev = log[-1]["hash"] if log else "0" * 64
    log.append({"event": event, "prev": prev, "hash": digest(prev, event)})

def first_bad(log):
    prev = "0" * 64
    for i, row in enumerate(log):
        if row["prev"] != prev or row["hash"] != digest(prev, row["event"]):
            return i
        prev = row["hash"]
    return None

log = []
for event in ({"tool": "lookup", "order": 7731}, {"tool": "refund", "amount": "48.20"}, {"tool": "email", "order": 7731}):
    append(log, event)
seen_elsewhere = log[-1]["hash"]            # a copy of the last hash, kept by someone else

log[1]["event"]["amount"] = "4820.00"       # 1. edit one row
print("edited row found at:", first_bad(log))

rebuilt = []                                # 2. edit it, then rebuild every hash
for row in log:
    append(rebuilt, row["event"])
print("rebuilt log, bad row:", first_bad(rebuilt))
print("rebuilt log matches the copy:", rebuilt[-1]["hash"] == seen_elsewhere)
print("last row cut off, bad row:", first_bad(rebuilt[:-1]))
