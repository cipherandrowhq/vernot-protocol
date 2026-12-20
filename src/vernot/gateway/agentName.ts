// SPDX-License-Identifier: Apache-2.0
/** Agent names, as the gateway's per-agent tokens and the guard use them. */
const ODD_NAME = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u;

/** Agent names: 1 to 256 characters, no control, format (bidi, zero-width), surrogate or private-use characters. */
export function agentNameProblem(name: unknown): string | null {
  if (typeof name !== "string" || name.length < 1 || name.length > 256) return "an agent name is 1 to 256 characters";
  if (ODD_NAME.test(name)) return "an agent name may not hold control, bidi or invisible characters";
  if (name === "__proto__") return "an agent name may not be __proto__";
  return null;
}
