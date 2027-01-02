// Tests never ask the real VERNOT Cloud whether a grant was cancelled: to them it is unreachable.
// A receiver that names no source must go on working then, so every older delegation test also checks that.
const real = globalThis.fetch;
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.startsWith("https://api.vernot.dev/api/vernot/grant-revocations/")) return Promise.reject(new TypeError("no network in tests"));
  return real(input as RequestInfo, init);
}) as typeof fetch;
