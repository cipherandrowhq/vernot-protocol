# create-vernot-app

A working VERNOT agent in one command.

```sh
npx create-vernot-app my-agent            # TypeScript, Node 20.19+
npx create-vernot-app my-agent --python   # Python 3.10+
```

The starter signs a tool call, its result and a closing record with the agent's ML-DSA-44 key,
checks the trail offline with only the public key, and shows a copy with one changed value
refused. Signing and checking need no account and no API key.

With a VERNOT Cloud account it also registers the agent's key and stamps each record, so you see
a hosted receipt. Run it in a terminal and it opens your dashboard to approve (check the code
matches): the dashboard makes an API key for the project, saved in `.vernot/api-key` (git
ignored). Nothing to copy or paste. Or set `VERNOT_API_KEY` yourself. Free sandbox key:
https://cipherandrow.com/early-access.html?want=sandbox

Options: `--python` for the Python starter, `--no-install` to write the files only, `--offline`
to skip the browser sign in.

Try it in the browser: the TypeScript starter runs on StackBlitz and in GitHub Codespaces from
https://vernot.dev/quickstart.html.

Apache 2.0. Docs: https://vernot.dev/quickstart.html
