# Publishing the Python SDK to PyPI

The package is `vernot`, built from this folder. Nothing else from the repo ships.

```sh
pip install -e ".[dev]" build twine
pytest
python -m build && twine check --strict dist/*
```

Releases go out through `.github/workflows/publish-pypi.yml`. It authenticates with PyPI
trusted publishing (OIDC), so no PyPI token is stored anywhere, and PyPI attaches an
attestation linking each file to the workflow run that built it. PyPI has no staged
approval like npm, so the publish job runs in a GitHub environment with a required
reviewer: nothing is uploaded until a maintainer approves the run.

## One-time setup

1. **PyPI account** with 2FA on (PyPI requires it to publish). Don't create an API token.
2. **Pending publisher.** pypi.org > Your account > Publishing > Add a new pending
   publisher > GitHub: project `vernot`, owner and repo of the public repo, workflow
   `publish-pypi.yml`, environment `pypi`. This lets the first run create the project. It
   does not reserve the name; the name is ours once the first release is uploaded.
3. **GitHub environment.** In the public repo, Settings > Environments > New environment
   `pypi`, with yourself as required reviewer.
4. **Make the repo public first.** The workflow refuses to publish from a private repo.

## A release

1. Make `version` in `pyproject.toml` and `__version__` in `vernot/__init__.py` match the
   release (the npm package uses the same tag, so keep the two in step).
2. Publish a GitHub release tagged `v<version>`. The build job tests, builds, checks and
   installs the wheel in a clean venv.
3. Approve the waiting `pypi` deployment on the workflow run. It uploads to PyPI.
4. After the first release: PyPI project settings > add a second owner, so the project does
   not depend on one account.

To rehearse without uploading, run the workflow by hand with `dry_run` ticked (the default).
