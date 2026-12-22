# VERNOT + Grok quickstart

A Grok agent (xAI API) that signs every model call and every tool call, so anyone with its public
key can check the record offline, and a changed value is refused.

```sh
python agent.py                       # no key needed: a built-in stand-in answers for Grok
XAI_API_KEY=... python agent.py       # the real xAI API
```

The change to your own code is two lines in `agent.py`:

```python
grok = with_vernot_grok(OpenAI(base_url=XAI_BASE_URL, api_key=os.environ["XAI_API_KEY"]), trail)
messages += run_grok_tool_calls(trail, res, {"quote": quote})   # signs each tool call and result
```

It signs and stamps; it holds or blocks nothing. With a VERNOT API key (`VERNOT_API_KEY`, or
`npx create-vernot-app --cloud`) each record is also stamped by VERNOT Cloud. Keep `.vernot/` out of
git: it holds the private key. Model names change: set `XAI_MODEL` (see https://docs.x.ai).
This is not an xAI product and xAI has not reviewed it.

Docs: https://vernot.dev/blog/grok-xai-agents-signed-tool-calls.html
