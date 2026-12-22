# Publishing langchain-vernot

Ships with the other kits through `publish-pypi.yml`: see `kit/PUBLISHING-KITS.md`. It needs its own pending publisher on PyPI, project `langchain-vernot`.

After it is on PyPI:

1. Build the vernot.dev site with `VERNOT_V070_LANGCHAIN=1`. That turns on the guide at `/langchain.html`, the post and the integrations row.
2. Ask for the listing: an "Integration listing" issue in `langchain-ai/docs` (name, PyPI package, docs URL https://vernot.dev/langchain.html). Do not open a docs PR.
