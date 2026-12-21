// SPDX-License-Identifier: Apache-2.0
import type * as Fs from "node:fs";
import type * as Crypto from "node:crypto";

// Node built-ins are fetched at call time, not imported, so the SDK still bundles for browsers and edge runtimes.
function node(): { fs: typeof Fs; crypto: typeof Crypto } {
  const get = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule;
  if (!get) throw new Error("hashFile needs Node.js 20.16 or later");
  return { fs: get("node:fs") as typeof Fs, crypto: get("node:crypto") as typeof Crypto };
}

const CHUNK = 1 << 20;

/**
 * SHA-256 and size of a regular file, read in chunks: a large recording is never loaded. Node only. Pass the result
 * as a record item. It refuses a FIFO, device or directory (never blocks on one), and a file that is written to
 * while it is read (size or modified time moved), so the hash is always of one real state of the file.
 */
export async function hashFile(path: string): Promise<{ sha256: string; size: number }> {
  // O_NONBLOCK: opening a FIFO with no writer returns at once, so the check below can refuse it.
  const { fs, crypto } = node();
  const fh = await fs.promises.open(path, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const before = await fh.stat();
    if (!before.isFile()) throw new Error("not a regular file");
    // A size of 0 on a non-empty file is a pseudo file such as /proc: read it to its end, no size to compare.
    const fixed = before.size > 0;
    const h = crypto.createHash("sha256");
    const buf = new Uint8Array(CHUNK);
    let size = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, CHUNK, null);
      if (bytesRead === 0) break;
      size += bytesRead;
      if (fixed && size > before.size) throw new Error("file changed while it was being hashed (it grew)");
      h.update(buf.subarray(0, bytesRead));
    }
    if (fixed) {
      const after = await fh.stat();
      if (size !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ino !== before.ino) {
        throw new Error("file changed while it was being hashed");
      }
    }
    return { sha256: h.digest("hex"), size };
  } finally { await fh.close(); }
}
