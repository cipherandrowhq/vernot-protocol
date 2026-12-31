# For coding agents

- Run `npm test`. It starts the server over stdio and round-trips check, sign, verify, encrypt.
- `src/server.ts` registers the tools; `src/vernot.ts` does the work using the reference code in `../../src/vernot`.
- Four tools work offline and never touch the network. With no key on the computer, list only four more: `vernot_cloud_connect`, `vernot_gateway_setup`, `vernot_cloud_signup` and `vernot_cloud_prices`. The rest of the Cloud tools are listed once there is a key (`VERNOT_API_KEY`, or the one `vernot_cloud_connect` saved for this user). A key file in a project folder must not list them. `VERNOT_CLOUD=0` hides them all. The monitor tool needs `VERNOT_MONITOR_URL`.
- Connecting adds an agent and makes a receipt only when the approval page said so (`agent.plan` is `add`). Every other receipt is asked for: each one counts in the person's plan.
- Never add a tool that takes or returns a secret key or API key. Cloud tools read `VERNOT_API_KEY` or the saved key themselves.
- Cloud tools never accept terms or pay: they prepare, a person confirms in the dashboard. They may stop an agent or lower a limit. Never add one that starts an agent again, raises a limit or approves a call.
- Tools shared with the hosted server (`src/vernot/mcp/hosted.ts`) keep the same names and words. `test/connect.spec.ts` checks it.
- A failed verify must return no message fields.
