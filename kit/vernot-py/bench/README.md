# Overhead of a signed trail (measured 14 Dec 2026)

Container with 4 cores, no GPU, no network, stamping off, 200 calls each. A "call" is one tool call plus its
result: two ML-DSA-44 signatures and two hash-chain links. Re-run with `python kit/vernot-py/bench/overhead.py`
and `npx tsx kit/vernot-sdk/examples/bench-overhead.ts`.

| Path | Median | p95 |
|---|---|---|
| Python trail, binary wire | 1.2 to 1.3 ms | 2.3 to 2.6 ms |
| Python trail, JSON wire | 1.6 to 1.8 ms | 3.2 to 3.3 ms |
| TypeScript trail (pure JavaScript ML-DSA) | 9.8 ms | 18 to 19 ms |
| Voice wrapper `VoiceHub.invoke` (TypeScript, tool run + 2 signed records) | 10 ms | 20 ms |
| Claude Code / Cursor hook daemon, one event round trip over loopback HTTP (Python) | 2.7 ms | 6.4 ms |
| The tool itself (a function returning a value) | under 0.001 ms | |

Why Python is faster: it signs through OpenSSL (`cryptography`), native code. TypeScript uses a pure-JavaScript
library. A native or WebCrypto path for TypeScript would close most of the gap; not built.

Not measured, so not claimed:
- Stamping. Best-effort stamping runs beside the agent; a tool call waits for its receipt, 2 seconds at most, unless `stop_check=False`; `stamp: "required"` adds one network round trip per record to Vernot Cloud. Needs a preview API key to measure.
- Production hardware, many calls in parallel, large arguments, KMS signing (a KMS call is a network round trip).
- Memory use.
