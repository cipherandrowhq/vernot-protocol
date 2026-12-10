# Publishing to npm

Two packages ship from this repo, always with the same version and from the same release:

| Package | Folder | What ships |
|---|---|---|
| `@vernotprotocol/sdk` | `npm/` | The SDK (below). |
| `@vernotprotocol/mcp` | `kit/vernot-mcp/` | The MCP server: `dist/server.js` (reference code bundled, npm dependencies external), README, licence. |

```sh
npm run build:mcp   # kit/vernot-mcp/dist/server.js
npm run test:mcp    # starts the server from source and round-trips every tool
npm run smoke:mcp   # packs it, installs the tarball in an empty project, drives the vernot-mcp binary
```

Everything below applies to both. Where a step is per package, do it once for each.

## The SDK

The package in this folder is built from `src/vernot/index.ts`: one ESM bundle,
bundled type declarations, and the licence files. Nothing else from the repo ships.

```sh
npm ci
npm run build:npm   # npm/dist
npm run smoke:npm   # packs it, installs the tarball in an empty project, signs and verifies
```

Releases go out through `.github/workflows/publish-npm.yml`. It authenticates with npm
trusted publishing (OIDC), so no npm token is stored anywhere, and it uses
`npm stage publish`, so a release is not installable until a maintainer approves it on
npmjs.com with 2FA. With trusted publishing from a public repo, npm adds a provenance
statement linking each version to the commit and workflow run that built it.

## One-time setup

1. **npm account.** 2FA on, using a security key or authenticator app.
2. **Scope.** The package is `@vernotprotocol/sdk`, so it needs the npm org
   `vernotprotocol` (free for public packages). Jack created it on 6 Dec 2026; whoever
   approves releases must be an owner or a member with publish rights. To rename later, change
   `name` in `npm/package.json` and `npm/README.md` (the build fails if they disagree), and
   the site snippets.
3. **GitHub environment.** In the public repo, Settings > Environments > New environment
   `npm`. Add a required reviewer if you want a second approval on the GitHub side too.
4. **Make the repo public first.** Provenance needs a public repo; the workflow refuses to
   stage from a private one.

## First release (the packages do not exist yet)

npm only lets you add a trusted publisher to a package that exists, so the first time,
for each package:

1. On your own machine, from a clean checkout of the public repo:
   `npm ci && npm run build:npm && cd npm && npm stage publish`, and for the MCP server
   `npm run build:mcp && cd kit/vernot-mcp && npm stage publish`
   and for the starter `cd kit/create-vernot-app && npm stage publish`
   (npm 11.15 or newer). This creates the package. **npm then shows a public placeholder
   version, `0.0.0-stage`, straight away**, so do this on launch day, not before.
2. On npmjs.com, open the package > Settings > Trusted Publisher > GitHub Actions:
   owner and repo of the public repo, workflow `publish-npm.yml`, environment `npm`.
   Allowed actions: staged publish only.
3. Do **not** reject the version you staged by hand. While a package has only that one staged
   version, rejecting it deletes the whole package and its trusted publisher, and the version
   number stays taken. (This happened with 0.1.0 on 8 Dec 2026.)
4. On npmjs.com > Staged Packages, check the hand-staged version and Approve (2FA). It is now
   live, without a provenance badge. Every later version goes through the workflow and carries
   provenance.
5. Package settings > Publishing access: require 2FA and disallow tokens.
6. The trusted publisher expires if it is not used within 2 days of being added. If the next
   release is further off than that, check it is still there before releasing, and re-add it if not.

## Every later release

Bump `version` in `npm/package.json`, `kit/vernot-mcp/package.json` and
`kit/create-vernot-app/package.json` (the workflow refuses a release whose tag does not match all three), merge, publish a GitHub release `v<version>`, then
approve the staged version on npmjs.com. To rehearse without staging anything, run the
workflow by hand with `dry_run` ticked (the default).

## Listing the MCP server on the MCP Registry

Smithery and the registry steps together: `kit/vernot-mcp/LISTINGS.md`.

`kit/vernot-mcp/server.json` lists `@vernotprotocol/mcp` on
[registry.modelcontextprotocol.io](https://registry.modelcontextprotocol.io) as
`dev.vernot/mcp`. The registry checks that the live npm package carries the same
`mcpName`, so this runs only after the npm release is approved.

One-time setup:

1. Make an Ed25519 key with OpenSSL 3 (on macOS, Homebrew's `openssl@3`):
   `openssl genpkey -algorithm Ed25519 -out mcp-key.pem`
2. Print the public key for DNS:
   `openssl pkey -in mcp-key.pem -pubout -outform DER | tail -c 32 | base64`
3. Add a TXT record at the apex of vernot.dev:
   `v=MCPv1; k=ed25519; p=<that public key>`
4. Print the private key as hex:
   `openssl pkey -in mcp-key.pem -noout -text | grep -A3 "priv:" | tail -n +2 | tr -d ' :\n'`
   and save it as the secret `MCP_REGISTRY_KEY` in a GitHub environment named
   `mcp-registry` (required reviewer: a maintainer). Then delete `mcp-key.pem`.

Each release: bump `version` in both `server.json` places with `package.json`
(a test checks they match), then run **Publish to the MCP Registry** from the
Actions tab.
