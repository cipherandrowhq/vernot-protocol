# VERNOT quickstart

Your agent signs what it does. Anyone with its public key can check the record offline, and a
changed value is refused.

```sh
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
python agent.py
```

What it does, in `agent.py`:

1. Makes the agent's key (ML-DSA-44) on the first run and keeps it in `.vernot/identity.json`.
2. Signs a tool call, its result and a closing record into `trail.jsonl`.
3. Checks `trail.jsonl` offline with only the public key.
4. Changes one value in a copy and shows the check refuse it.
5. With an API key, registers the key and stamps each record, so you get a hosted receipt too.
   It uses `VERNOT_API_KEY`, else the key that `npx create-vernot-app --cloud` saved
   for you outside the project, else `.vernot/api-key`. A free sandbox key: https://cipherandrow.com/early-access.html?want=sandbox

Signing and checking need no account. Keep `.vernot/` out of git: it holds the private key.

Docs: https://vernot.dev/quickstart.html
