# For coding agents

- Run `npm test`. It starts the server over stdio and round-trips check, sign, verify, encrypt.
- `src/server.ts` registers the tools; `src/vernot.ts` does the work using the reference code in `../../src/vernot`.
- Keep it to four tools. Never add a tool that takes or returns a secret key.
- A failed verify must return no message fields.
