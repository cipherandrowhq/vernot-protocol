# MCP tool call audit trail: a signed record of what your Claude agent's tools did

**Problem:** your agent reads files, calls APIs and writes records through MCP servers, and later someone asks what it did.
**What this does:** one command in front of any MCP server writes a signed, hash-chained trail of every tool call and result on your machine. It is evidence you can show in a SOC 2 or an EU AI Act Article 12 (record-keeping) review. It does not make a system compliant.

Works today with `@vernotprotocol/mcp` (no code changes, no account).

```sh
npx @vernotprotocol/mcp demo        # 30 seconds: a changed argument, a replay and a forged reply are refused
claude mcp add files -- npx -y @vernotprotocol/mcp run -- npx -y @modelcontextprotocol/server-filesystem ~/Documents
npx @vernotprotocol/mcp trail       # local page (127.0.0.1) listing every call, signatures and chain checked
npx @vernotprotocol/mcp export      # values removed, for a reviewer
npx @vernotprotocol/mcp verify trail.trace.json --key-id <your key id>
```

Limits: observe mode records and passes traffic through; refusing unsigned calls is `--enforce`. The trail on your machine holds tool arguments and outputs in full. It shows what tools were asked and returned, not the model's reasoning.

Guide: https://vernot.dev/quickstart-mcp.html
