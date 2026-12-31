# Listing the VERNOT MCP server

Prepared, not submitted. Both listings point at the npm package, so publish that version to npm
first. A maintainer submits each one by hand.

## Official MCP Registry (registry.modelcontextprotocol.io)

`server.json` is the listing. Version 0.1.0 is live as `dev.vernot/mcp`.

1. Release: `version` in `server.json` (top level and in `packages`) must equal `package.json`.
2. Publishing a GitHub release runs the "Publish to the MCP Registry" workflow by itself: it waits up to
   5 hours for the npm publish to be approved, checks the npm package's `mcpName`, signs in with the
   vernot.dev DNS key and publishes. If approval took longer, run it by hand. See `RELEASING.md`.
3. Check: `curl "https://registry.modelcontextprotocol.io/v0/servers?search=dev.vernot"`.

## Smithery

Smithery lists local stdio servers as MCP bundles (`.mcpb`).

1. `npm run build:mcp`, then in `kit/vernot-mcp`: `npm run bundle`. This writes
   `dist/vernot.mcpb` (manifest from `mcpb/manifest.json`, version from `package.json`) and
   validates it.
2. `npx @smithery/cli login`, then
   `npx @smithery/cli mcp publish dist/vernot.mcpb -n <namespace>/vernot`
   with the namespace claimed for Cipher & Row.
3. Listing copy:
   - Name: VERNOT
   - Short: Post quantum sign, verify and encrypt for AI agent messages. Keys stay on your machine.
   - Tools: vernot_check, vernot_sign, vernot_encrypt, vernot_verify, vernot_cloud_connect, vernot_gateway_setup, vernot_cloud_prices, vernot_cloud_signup.
     After a person connects VERNOT Cloud: stamp files and messages, list agents, held calls, why blocked, limits, stop an agent, lower the limit, and more
   - No account or API key needed. Links: https://vernot.dev, https://vernot.dev/agent-setup.html
