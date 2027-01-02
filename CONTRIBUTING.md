# Contributing

Thanks for helping. Issues and pull requests are welcome.

## Before you start

- **Security problems:** do not open an issue. Follow `SECURITY.md`.
- **Changes to the wire format or the spec:** open an issue first. Every
  implementation has to follow the spec, so format changes are discussed
  before code.
- **Bugs and small fixes:** a pull request is fine on its own.
- **Questions:** ask in Discussions (Q&A), not in an issue. See `SUPPORT.md`.

## Set up

You need Node 20.19 or newer, and Python 3.10 or newer for the Python kit.

```bash
git clone https://github.com/cipherandrowhq/vernot-protocol
cd vernot-protocol
npm ci
npm run typecheck && npm test && npm run harness
```

Python:

```bash
cd kit/vernot-py
pip install -e ".[dev]"
pytest
```

## Tests we expect

- **A failing test first.** Every fix starts with a test that fails on `main`.
- **Property and fuzz tests** live in `harness/fuzz/`. If you touch a parser or a verifier, run
  the long pass too: `FUZZ_RUNS=20000 npm run harness:fuzz`. A failure prints its seed and path;
  put that in the pull request so anyone can replay it.
- Never loosen, skip or delete a test to make a change pass.

## Code style and what a change must pass

- **TypeScript:** `strict` mode, checked by `npm run typecheck` (`tsc`). No `any` that hides an unchecked wire value.
- **Python:** `ruff check .` in `kit/vernot-py` (syntax errors and pyflakes findings fail CI).
- Both run in CI on every pull request, with the tests, the conformance suite and CodeQL. A pull
  request is not merged while a required check is red.

## Secure development

The people who merge changes here apply these rules, and a reviewer may ask you to follow them:

- **Fail closed.** A verifier refuses when a key, a replay store or a registry cannot be reached.
- **Check before you trust.** Verify the signature and the binding before reading any field of the message.
- **Keys come from a trusted source by key id, never from the message.**
- **No home-made cryptography.** Use the audited libraries already in `package.json` and `pyproject.toml`; a new primitive needs a spec change.
- **Secrets stay out of logs, errors and test fixtures.** Files that hold keys are created private (mode 0600) and replaced in one step.
- **Untrusted input** (wire bytes, JSON, file names from a bundle) gets a size limit and strict parsing. Known classes of mistake we review for: injection, path traversal, unsafe deserialization, replay, downgrade, and timing leaks (the OWASP Top 10 and the CWE Top 25, read for a library).

The threat model is in [docs/vernot/security/THREAT-MODEL.md](docs/vernot/security/THREAT-MODEL.md), and the
state diagrams in [docs/vernot/security/STATE-MACHINES.md](docs/vernot/security/STATE-MACHINES.md).

## Pull requests

1. Keep each pull request to one change, with a test that fails before it.
2. Run the checks from `README.md` ("Run every check") and say in the pull
   request that they pass.
3. If you change behaviour the spec describes, change the spec and the test
   vectors in the same pull request.

Maintainers may apply an accepted change as a new commit rather than merging
your branch as is. You keep the credit either way.

## Proposing an extension

VERNOT rides inside the protocols agents already use. To propose a binding for
another one, open an issue that says what the binding signs, where the envelope
goes, and how a verifier refuses a message that was moved or replayed. Test
vectors make a proposal much easier to accept.

## Your own implementation

If you write an implementation in another language and it passes the test
vectors (see "Writing your own implementation" in `README.md`), open an issue
with the "List my implementation" form and we will list it.

## Dependencies

Dependabot opens grouped updates once a month. Major version bumps arrive on
their own so they can be reviewed alone. Runtime dependencies of the SDK are
pinned to exact versions on purpose: a crypto library update is a reviewed
change, never an automatic one.

## License

By sending a contribution you agree that it is licensed under the Apache
License 2.0, the same as the rest of this repo (Section 5 of `LICENSE`).
