// SPDX-License-Identifier: Apache-2.0
/** SQLite names that open a database in memory: it is gone when the process ends. In doubt, yes: that is the safe answer. */
export const sqliteInMemory = (name: unknown): boolean => {
  if (typeof name !== "string") return false;
  if (!/^file:/i.test(name)) return name === "" || name === ":memory:";
  let uri = name;
  try { uri = decodeURIComponent(name); } catch { return true; }
  return uri.includes("\0") || /^file:(\/\/[^/]*)?\/*([?#]|$)|:memory:|mode=memory|vfs=memdb/i.test(uri);
};
