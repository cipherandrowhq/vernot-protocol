# Browser and computer-use agents: a signed record of every click

Browser agents act on the web through an MCP server (Playwright MCP is the common one). Put
`vernot-mcp run --` in front of it and every navigation, click and typed value gets a post-quantum
signature in a hash-chained trail. This signs and records. It does not hold or block a click: that is a
Vernot Cloud (paid gateway) feature.

## Playwright MCP

```json
{
  "mcpServers": {
    "playwright": {
      "command": "npx",
      "args": ["-y", "@vernotprotocol/mcp", "run", "--", "npx", "-y", "@playwright/mcp@latest"]
    }
  }
}
```

Claude Code: `claude mcp add playwright -- npx -y @vernotprotocol/mcp run -- npx -y @playwright/mcp@latest`

Then `npx @vernotprotocol/mcp trail` to see the calls, and `export` / `verify` to share a trace with the
values removed (see WRAP-ANY-SERVER.md).

## What was run (14 Dec 2026)

Wrapper from this repo's source, `@playwright/mcp@0.0.87` (Playwright 1.66 alpha), headless Chromium in a
cloud container: `initialize`, `tools/list` (the full tool list came through), `browser_navigate` to a
`data:` page, `browser_snapshot`. The page text came back unchanged. The trail held 4 signed records (two calls,
two results); `export` then `verify` reported "4 records verify and chain".

Not run: a model driving it, real websites, forms, downloads, screenshots (large results), `--enforce`.

## What to know

- A trail holds what the agent typed and saw, including anything sensitive on the page. Treat it like logs with
  data in them. The exported trace has the values removed and still verifies.
- Screenshots and page snapshots can be large; they are digested, not stored in the shared trace.
- Other browser or computer-use MCP servers (Chrome DevTools MCP, Browserbase, Stagehand's MCP server) take the
  same `run --` prefix. Not tested here. Anthropic's computer-use tool and OpenAI's computer-use run inside the
  model API, not through MCP, so this does not see them.
