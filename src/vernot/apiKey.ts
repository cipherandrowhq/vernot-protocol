// SPDX-License-Identifier: Apache-2.0
/** The key without the line break a copy or a file leaves around it. One inside it throws here: the HTTP client's own error prints the key. */
export function cleanApiKey(key: string): string {
  if (key === undefined || key === null) return key;
  const k = typeof key === "string" ? key.trim() : "";
  if (typeof key !== "string" || /[^\x21-\x7e]/.test(k)) throw new Error("The API key has a space, a line break or another character inside it that no key has. Copy the key again.");
  return k;
}
