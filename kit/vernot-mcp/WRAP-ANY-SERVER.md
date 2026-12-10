# Wrap any MCP server: a signed trail in one command

No code changes, no config, no key setup. Put `npx @vernotprotocol/mcp run --` in front of
the command that starts your MCP server. Every tool call and result gets a post-quantum
signature (ML-DSA-44) in a hash-chained trail on your machine. Nothing is blocked until you
ask for it.

## 1. See it catch an attack (under a minute)

```sh
npx @vernotprotocol/mcp demo
```

Two agents and an attacker, with real keys and the real MCP signing code. A changed
argument, a flipped bit, a replay, a forged reply and a stripped signature are all refused,
and an edit to the trail is caught.

## 2. Wrap your server

In your MCP client config, change the command. For example, Claude Desktop:

```json
{
  "mcpServers": {
    "files": {
      "command": "npx",
      "args": ["-y", "@vernotprotocol/mcp", "run", "--", "npx", "-y", "@modelcontextprotocol/server-filesystem", "/Users/me/Documents"]
    }
  }
}
```

Or Claude Code:

```sh
claude mcp add files -- npx -y @vernotprotocol/mcp run -- npx -y @modelcontextprotocol/server-filesystem ~/Documents
```

Your agent works exactly as before. In the default observe mode the traffic passes through
byte for byte, except that a tool call's `vernot.*` `_meta` members reach the server only
when the call's signature verified.

Your signing key is made on first use in `~/.vernot/identity.json` (mode 0600, or
`$VERNOT_HOME/identity.json`). Trails go to `~/.vernot/trails/` (mode 0600). They hold the
tool arguments and outputs, so treat them like logs with data in them. The trail's
metadata file keeps only the server's name, never its arguments (they can hold connection
strings).

## 3. Look at the trail

```sh
npx @vernotprotocol/mcp trail
```

Opens <http://127.0.0.1:4321>: every call and result, which ones were signed, which ones
`--enforce` would have refused, tool times and errors. The page checks every signature and
the chain, and "What if someone edits this record?" shows the verifier catching a changed
copy. It listens on 127.0.0.1 only.

## 4. Share a trace

```sh
npx @vernotprotocol/mcp export                 # latest trail, values removed
npx @vernotprotocol/mcp export --with-values   # everything
npx @vernotprotocol/mcp verify trail.trace.json --key-id <your key id>
```

The trail signs a salted SHA-256 digest of each argument and output, with tool names, order,
errors and timing in the clear, and keeps the values and salts beside the records. Removing the values does
not break the signatures, so a teammate or auditor can check the trace without seeing your
data, and the salts stop them from confirming guesses (an amount, a path) against a digest. `verify` checks every signature and the chain; `--key-id` pins whose key signed it
(get it from the owner, for example with `npx @vernotprotocol/mcp key`).

## 5. Turn on enforcement

```sh
npx @vernotprotocol/mcp run --enforce --peers peers.json -- <your server>
```

With `--enforce`, a `tools/call` must carry a valid VERNOT signature (spec 6.4) from a key in
`peers.json`, or it is refused with JSON-RPC error -32050 and never reaches the server. The
server runs the signed arguments, the call is written to the trail before it goes through,
and lines are parsed strictly (a duplicate JSON key is refused). The caller signs with the
SDK's `withVernot` wrapper or a VERNOT gateway. `peers.json` is a list of
`{ "key_id": "...", "public_key": "..." }`, as `npx @vernotprotocol/mcp key` prints them. The
proxy's own key signs the trail, so it is never accepted as a caller, and a trail record is
never accepted as a call.

A call or tool list that arrives signed gets a signed answer back in either mode.

## Keys in an HSM

```sh
AWS_REGION=us-east-1 AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... \
  npx @vernotprotocol/mcp run --kms aws:alias/my-agent -- <your server>
```

The trail is then signed by an ML-DSA-44 key in AWS KMS; the secret never leaves it. Set
`VERNOT_KMS_PUBLIC_KEY` (base64url) to pin the public key. The agent and the server do not
change. A half-set KMS config fails; it never falls back to the local key.

## Limits today

- stdio servers. For Streamable HTTP servers, use the VERNOT gateway (`kit/vernot-gateway`).
- `tools/call` and its result are recorded and checked; a signed `tools/list` gets a signed list back. Other methods (`resources/read` too) pass through unsigned.
- `--enforce` refuses JSON-RPC batches that contain a `tools/call`.
- Seen call ids are kept in `~/.vernot/replay-run-<name>.log` (or `--replay-file`), so a call
  captured and sent again after a restart is refused. Two `run` processes for the same server
  name must not share that file.
- Trails are plain files: the chain shows an edited, dropped or reordered record, but someone
  who deletes the whole file, or the newest records, leaves no trace in it. Stamping
  records into a receipt log covers that; it is not wired into `run` yet.
- Node.js 20.19 or newer. No Python (`uvx`) build of `run` yet.
