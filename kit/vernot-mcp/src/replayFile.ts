// SPDX-License-Identifier: Apache-2.0
/**
 * A replay store that survives a restart and is shared by every process using the same file.
 *
 * Each accepted (sender, message id) pair is appended to the file (mode 0600) before the message
 * is accepted. Every check takes a lock file next to it, reads whatever other processes appended
 * since this process last looked, then decides. So two MCP sessions on one VERNOT_HOME (one
 * server process per client session is the normal setup) refuse each other's replays.
 *
 * Expired pairs are dropped by rewriting the file under the same lock; the other processes notice
 * the new file (its inode changes) and read it again from the start.
 */
import { closeSync, fstatSync, fsyncSync, mkdirSync, openSync, readSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import * as replayNs from "../../../src/vernot/replayGuard";

const replay = ((replayNs as { default?: typeof replayNs }).default ?? replayNs);
type ReplayStore = import("../../../src/vernot/replayGuard").ReplayStore;

/** A replay guard (default 5-minute window) backed by fileReplayStore(path). */
export const fileReplayGuard = (path: string) => new replay.ReplayGuard({ store: fileReplayStore(path) });

const LINE = /^(\d+) (\S+)$/;
/** A lock older than this is from a process that died while holding it. */
const STALE_LOCK_MS = 10_000;
/** Longest wait for the lock before failing closed (the guard then refuses the message). */
const LOCK_WAIT_MS = 5_000;

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function withLock<T>(lockPath: string, fn: () => T): T {
  const start = Date.now();
  let fd: number | undefined;
  for (;;) {
    try { fd = openSync(lockPath, "wx", 0o600); break; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try { if (Date.now() - statSync(lockPath).mtimeMs > STALE_LOCK_MS) { unlinkSync(lockPath); continue; } } catch { continue; }
      if (Date.now() - start > LOCK_WAIT_MS) throw new Error(`replay store busy: ${lockPath}`);
      pause(5);
    }
  }
  try { return fn(); } finally {
    closeSync(fd);
    try { unlinkSync(lockPath); } catch { /* already gone */ }
  }
}

export function fileReplayStore(path: string, opts: { now?: () => number; perKeyCap?: number } = {}): ReplayStore {
  const now = opts.now ?? Date.now;
  const lockPath = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let mem = new replay.MemoryReplayStore({ perKeyCap: opts.perKeyCap });
  let ino = -1, offset = 0, partial = "";

  /** Reads what was appended since the last look; starts over if the file was replaced. */
  function catchUp(t: number) {
    writeFileSync(path, "", { mode: 0o600, flag: "a" }); // creates the file if missing; appends nothing
    const fd = openSync(path, "r");
    try {
      const st = fstatSync(fd);
      if (st.ino !== ino || st.size < offset) { mem = new replay.MemoryReplayStore({ perKeyCap: opts.perKeyCap }); ino = st.ino; offset = 0; partial = ""; }
      if (st.size === offset) return;
      const buf = Buffer.alloc(st.size - offset);
      let got = 0;
      while (got < buf.length) { const n = readSync(fd, buf, got, buf.length - got, offset + got); if (n === 0) break; got += n; }
      offset += got;
      const lines = (partial + buf.subarray(0, got).toString("utf8")).split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines) {
        const m = LINE.exec(line);
        if (m && Number(m[1]) > t) mem.addIfAbsent(m[2], Number(m[1]), t);
      }
    } finally { closeSync(fd); }
  }

  // On start: drop expired pairs so the file does not grow forever. Under the lock, so no other
  // process is appending while the file is replaced.
  withLock(lockPath, () => {
    const t = now();
    catchUp(t);
    const live: string[] = [];
    // Re-read from scratch to collect the unexpired lines (mem has them, but not as text).
    const fd = openSync(path, "r");
    try {
      const size = fstatSync(fd).size, buf = Buffer.alloc(size);
      let got = 0;
      while (got < size) { const n = readSync(fd, buf, got, size - got, got); if (n === 0) break; got += n; }
      for (const line of buf.subarray(0, got).toString("utf8").split("\n")) { const m = LINE.exec(line); if (m && Number(m[1]) > t) live.push(line); }
    } finally { closeSync(fd); }
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, live.map((l) => `${l}\n`).join(""), { mode: 0o600 });
    renameSync(tmp, path);
    ino = -1; // read the new file next time
    catchUp(t);
  });

  return {
    addIfAbsent(key, expiresAtMs, nowMs) {
      if (/\s/.test(key)) throw new Error("replay key with whitespace");
      return withLock(lockPath, () => {
        catchUp(nowMs);
        const r = mem.addIfAbsent(key, expiresAtMs, nowMs);
        if (r === true) {
          // On disk before the caller accepts the message; a failed write throws, and the guard fails closed.
          const line = `${expiresAtMs} ${key}\n`;
          const fd = openSync(path, "a", 0o600);
          try { writeSync(fd, line); fsyncSync(fd); } finally { closeSync(fd); }
          offset += Buffer.byteLength(line); // our own line: already in mem
        }
        return r;
      });
    },
  };
}
