# Releasing

What runs by itself, and what a maintainer still does by hand.

## Before the release
1. All versions equal the new one: root and `npm/` `package.json`, `kit/vernot-mcp/package.json` and
   `server.json` (top level and `packages[0]`), `kit/create-vernot-app/package.json`, `kit/vernot-py/pyproject.toml`
   and `vernot/__init__.py`. The publish workflow refuses a release tag that disagrees with any of them.
2. `CHANGELOG.md` has a section for the version.
3. CI is green on `main`.

## Cut the release (maintainer)
1. Publish a GitHub release tagged `vX.Y.Z` from `main`.

## Runs by itself after that
- `publish-npm.yml` stages `@vernotprotocol/sdk`, `@vernotprotocol/mcp` and `create-vernot-app` on npm.
- `publish-pypi.yml` builds `vernot` and waits for the `pypi` environment.
- `sign-release-assets.yml` attaches a source archive, `SHA256SUMS` and Sigstore signatures (`*.sigstore.json`) to the
  release. For an older release, run it by hand with the tag.
- `publish-mcp-registry.yml` waits (up to 5 hours) for the npm publish to go live, then lists the new
  version on the official MCP Registry.

## Maintainer approvals
- Approve the staged npm versions (2FA) and the PyPI environment.
- If the registry job timed out because approval took longer than 5 hours, run "Publish to the MCP Registry" by hand.

## Not automated
- Smithery: `kit/vernot-mcp`: `npm run bundle`, then `npx @smithery/cli mcp publish dist/vernot.mcpb -n <namespace>/vernot` (see `kit/vernot-mcp/LISTINGS.md`).
- Other directories and awesome lists: update the version or description by hand where they show one.
- Websites: bump the published version on vernot.dev and cipherandrow.com after npm and PyPI serve it.
- Check: `curl "https://registry.modelcontextprotocol.io/v0/servers?search=dev.vernot"` shows the new version.

## Check a signed release asset
```bash
cosign verify-blob \
  --bundle vernot-protocol-vX.Y.Z.tar.gz.sigstore.json \
  --certificate-identity "https://github.com/cipherandrowhq/vernot-protocol/.github/workflows/sign-release-assets.yml@refs/tags/vX.Y.Z" \
  --certificate-oidc-issuer "https://token.actions.githubusercontent.com" \
  vernot-protocol-vX.Y.Z.tar.gz
sha256sum --check SHA256SUMS   # after verifying SHA256SUMS the same way
```
For a release signed by hand with workflow_dispatch the identity ends in `@refs/heads/main` instead of the tag.
