# create-vernot-app

A working VERNOT agent in one command.

```sh
npx create-vernot-app my-agent            # TypeScript, Node 20.19+
npx create-vernot-app my-agent --python   # Python 3.10+
npx create-vernot-app my-agent --grok     # an agent on the xAI / Grok API (add --python for Python)
```

The starter signs a tool call, its result and a closing record with the agent's ML-DSA-44 key,
checks the trail offline with only the public key, and shows a copy with one changed value
refused. Signing and checking need no account and no API key.

With a VERNOT Cloud account it also registers the agent's key and stamps each record, so you see
a hosted receipt. Run it in a terminal and it opens your dashboard to approve (check the code
matches): the dashboard makes an API key for the project, saved in `.vernot/api-key` (git
ignored). Nothing to copy or paste. Or set `VERNOT_API_KEY` yourself. A free account needs no card:
https://dash.vernot.dev/account/

Options: `--python` for the Python starter, `--grok` for the Grok starter (below), `--no-install` to write the files only, `--cloud`
to sign in and keep the key for your user outside the project, `--offline` to send
nothing to VERNOT Cloud from this folder, even when a key is saved or set (delete `.vernot/offline` to change that),
`--no-sign-in` to skip only the browser sign in, `--no-browser` to print the link instead of opening it.

## `--grok`: an agent on the xAI / Grok API

Signs every model call and every tool call of a Grok agent (the OpenAI compatible API at
`https://api.x.ai/v1`, chat completions or Responses) and checks the trail offline. Runs with no key, using a
built-in stand-in for xAI; set `XAI_API_KEY` for the real API. The change to your own code is the wrapped
client and one line per tool round. This is a VERNOT starter, not an xAI product; xAI has not reviewed it.
Needs SDK 0.7.0 (`@vernotprotocol/sdk`, `vernot[xai]`).

## `--cloud`: one sign in, no key in any repo

```sh
npx create-vernot-app my-agent --cloud
```

Runs the browser sign in (even without a terminal, so an agent can run it) and saves the API key
for your user, outside the project:

- macOS and Linux: `~/.config/vernot/api-key` (or `$XDG_CONFIG_HOME/vernot/api-key`)
- Windows: `%APPDATA%\vernot\api-key`
- anywhere: `$VERNOT_CONFIG_DIR/api-key` if you set it

The file is readable only by you (mode 600) and the key is never printed. Later projects made with
`--cloud` reuse it without a new sign in; delete the file to sign in again. Run it inside a
starter you already made, with no folder name, and it only signs in. The starters,
`vernot-mcp`, `vernot stamp` and `vernot link` look for a key in this order: `VERNOT_API_KEY`, then this file,
then `.vernot/api-key` in the working folder. Your own key comes before the folder's, so a key
file committed to a repo you clone cannot quietly send your records to someone else's account.

## For agents setting this up for a person

`npx create-vernot-app my-agent --cloud --email pat@acme.com` emails them a sign up link, then
prints the sign in code. They click the link, check that the page shows the same code and press Approve. The key lands in
their config folder, not in the repo and not in the agent's output, so the agent has no need to
copy or paste it. It is a file of the person's own, though: an agent that can run shell commands
as that person can still read it, so give such agents their own key with a low limit. The
agent never sees a password or pays. Works on macOS, Linux and Windows, with no Docker.

Try it in the browser: the TypeScript starter runs on StackBlitz and in GitHub Codespaces from
https://vernot.dev/quickstart.html.

Apache 2.0. Docs: https://vernot.dev/quickstart.html
