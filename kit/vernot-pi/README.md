# @vernotprotocol/pi

Signs every tool call the [Pi coding agent](https://pi.dev) makes before it runs, and its result after, into one
tamper-evident trail per session. Bash commands, file edits, MCP tools and calls made from inside another tool are all
in it. Each record is signed with ML-DSA-44 on your machine; with a VERNOT Cloud key each one also gets a receipt that it
existed at a given time.

## Install

```sh
pi install npm:@vernotprotocol/pi
```

That is all. Work as usual, then type `/vernot` in Pi to check the session's trail and see where its file is.

## Settings

| Variable | What it does |
|---|---|
| `VERNOT_PI_DIR` | Folder for the trails. Default `~/.vernot/pi`, one JSONL file per session |
| `VERNOT_IDENTITY` | The agent's key file. Created on first use |
| `VERNOT_API_KEY` | Stamp each record with [VERNOT Cloud](https://cipherandrow.com). Leave it out to sign only |
| `VERNOT_STAMP=required` | Refuse a tool call that could not be stamped: Pi blocks it and tells the model why |

A call that cannot be signed never runs, with or without a Cloud key.

## Try it

Runs as is, with no Pi, no account and no network: a stand-in for Pi's extension API makes one tool call.

```sh
npm install @vernotprotocol/pi @vernotprotocol/sdk
```

```js
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createIdentity, parseTrail, publicRecord, verifyTrail } from "@vernotprotocol/sdk";
import { vernotPi } from "@vernotprotocol/pi";

const dir = mkdtempSync(join(tmpdir(), "pi-trail-"));
const identity = await createIdentity();
const on = {};
vernotPi({ identity, dir })({ on: (name, handler) => { on[name] = handler; } });

await on.tool_call({ toolCallId: "c1", toolName: "bash", input: { command: "ls" } });
await on.tool_execution_end({ toolCallId: "c1", result: { content: [{ type: "text", text: "README.md" }] }, isError: false });
await on.session_shutdown({});

const records = parseTrail(readFileSync(join(dir, readdirSync(dir)[0]), "utf8"));
const report = await verifyTrail(records, [publicRecord(identity)]);
console.log("trail ok:", report.ok, "| records:", records.length, "| sealed:", report.sealed);
```

## Good to know

- The trail holds your commands and the tools' output in the clear, on your disk. VERNOT Cloud gets a digest and a
  signature, not the content.
- Pi lets a later extension change a call's input after this one signed it. If you use one that does, load VERNOT last.
- The trail shows what the agent asked for and what came back. It does not show what a command did beyond its output.
- Pi's session file is not changed. A new, resumed or forked session starts a new trail.

## Tested

The packed extension inside the real Pi 1.11.0 command line, with a scripted model on a local server: a signed `bash`
call and its result, and a call blocked before it ran because its stamp was refused (`node test/live/run.mjs`). Not
tested with a live model.
