// SPDX-License-Identifier: Apache-2.0
// A line-based stdio server that answers each tools/call with the params it received, for the run tests.
import { createInterface } from "node:readline";

createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "tools/call") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify(m.params) }] } }) + "\n");
  }
});
