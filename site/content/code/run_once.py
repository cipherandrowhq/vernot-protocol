import json, sqlite3

db = sqlite3.connect("actions.db", isolation_level=None)
db.execute("CREATE TABLE IF NOT EXISTS actions (key TEXT PRIMARY KEY, args TEXT, state TEXT, result TEXT)")

def run_once(key, args, act):
    """key names the real-world action, such as pay:INV-204. The model never writes it."""
    body = json.dumps(args, sort_keys=True)
    # The insert is the lock: only one caller can create the row.
    new = db.execute("INSERT OR IGNORE INTO actions VALUES (?, ?, 'started', NULL)", (key, body)).rowcount
    if not new:
        was, state, result = db.execute("SELECT args, state, result FROM actions WHERE key = ?", (key,)).fetchone()
        if was != body:
            raise ValueError("same action, different details: ask a person")
        if state != "done":
            raise RuntimeError("outcome unknown: ask the provider before trying again")
        return json.loads(result)
    result = act(key, args)                 # pass the key on, if the provider takes one
    db.execute("UPDATE actions SET state = 'done', result = ? WHERE key = ?", (json.dumps(result), key))
    return result
