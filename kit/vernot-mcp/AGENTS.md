# For coding agents

- Run `npm test`. It starts the server over stdio and round-trips check, sign, verify, encrypt.
- `src/server.ts` registers the tools; `src/vernot.ts` does the work using the reference code in `../../src/vernot`.
- Keep it to four tools by default. Network tools (monitor checkpoint, VERNOT Cloud) are listed only when the user opts in by env (`VERNOT_MONITOR_URL`, `VERNOT_CLOUD=1` / `VERNOT_API_KEY`).
- Never add a tool that takes or returns a secret key or API key. Cloud tools read `VERNOT_API_KEY` from the environment.
- Cloud tools never accept terms or pay: they prepare, a person confirms in the dashboard.
- A failed verify must return no message fields.
