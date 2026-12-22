# Publishing the signing kits

Five TypeScript kits go to npm and three Python kits go to PyPI. Each has its own version (all `0.1.0` at first) and ships
from this repo through the same workflows as the SDK, so nothing goes live until a maintainer approves it.

| Package | Where | Registry |
|---|---|---|
| `@vernotprotocol/twilio` | `kit/vernot-twilio` | npm |
| `@vernotprotocol/voice` (needs twilio first) | `kit/vernot-voice` | npm |
| `@vernotprotocol/email` | `kit/vernot-email` | npm |
| `@vernotprotocol/chat` | `kit/vernot-chat` | npm |
| `@vernotprotocol/browser` | `kit/vernot-browser` | npm |
| `vernot-evidence` | `kit/vernot-evidence` | PyPI |
| `vernot-mavlink` (needs vernot-evidence first) | `kit/vernot-mavlink` | PyPI |
| `langchain-vernot` | `kit/langchain-vernot` | PyPI |

The ROS 2 package (`kit/vernot-ros2`) is a ROS package, not a PyPI project: install it from this repo into a colcon
workspace. Its MCAP support is in `vernot-evidence` (`pip install "vernot-evidence[mcap]"`).

## Checks that run before anything is staged

- `npm run smoke:kits` builds each TypeScript kit (`kit/build-kit.mjs`), packs it, installs the tarball in an empty
  project next to the published SDK, runs the README's "Try it" snippet and type-checks an import of it
  (`kit/smoke-kit.mjs`).
- The `build-kits` job in `publish-pypi.yml` runs each Python kit's tests, builds the wheel, installs it in a clean
  venv and runs the README's "Try it" snippet (`kit/smoke_py_kit.py`).

## Release steps

1. **npm, first time per package.** Trusted publishing cannot create a package, so the workflow skips a kit that is not
   on npm yet. Once the new SDK version is live, from a clean checkout of the public repo at the release tag, signed in
   with `npm login`: `bash kit/stage-new-kits.sh` rehearses, `bash kit/stage-new-kits.sh --stage` stages every kit
   that is not on npm yet. npm shows a public `0.0.0-stage` placeholder straight away. Approve them on npmjs.com >
   Staged Packages with 2FA. Never reject a first staged version: that deletes the package.
   Then, per package: Settings > Trusted Publisher > GitHub Actions, this repository, workflow `publish-npm.yml`,
   environment `npm`. npm drops a new trusted publisher that is not used within 2 days, so add it shortly before the
   kit's next release. Later versions need no hand step.
2. **PyPI, first time per project, one project at a time.** PyPI refuses a second *pending publisher* with the same
   repository, workflow and environment, so finish one before starting the next. In this order: `langchain-vernot`
   (pending publisher added 22 Dec 2026), `vernot-evidence`, `vernot-mavlink`. For each:
   a. On pypi.org > Your account > Publishing, add a pending publisher: this repository, workflow `publish-pypi.yml`,
      environment `pypi`.
   b. Run Actions > Publish to PyPI > Run workflow with dry run off and that package picked, and approve the `pypi`
      environment. A GitHub release publishes `langchain-vernot` with the SDK, so it needs no run of its own.
   Once a project exists its publisher is an ordinary one, and later versions skip step a.
3. A release that only adds kit versions is run from "Run workflow", not from a GitHub release: a release tag has to
   match the SDK version, and the kits version on their own. Versions already on a registry are skipped.
4. Afterwards, change the kit pages and posts on vernot.dev from "coming" to "install with" (see the site PR).

Checked here, not on the registries: the tarballs and wheels build, install and run their snippets from a clean
project. The first publish to npm and PyPI has not happened.
