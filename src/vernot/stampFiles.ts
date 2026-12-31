// SPDX-License-Identifier: Apache-2.0
/**
 * A stamp queue in a folder, so receipts that are still waiting survive a restart. One small file per stamp, removed when
 * its receipt has arrived.
 *
 * What it writes: what is sent for the stamp. By default that is the blind request (key id, a 64-byte digest and the
 * signature), never the message. With `blind: false` it is the signed message itself. Beside it: your reference and
 * summary, if you gave one, and the times. Never the API key. Files are readable by their owner only.
 *
 * Processes may share a folder: each change touches one file. Use one folder per account, because a waiting stamp is sent
 * with the API key of the Stamper that finds it.
 */
import type * as Fs from "node:fs";
import type * as Path from "node:path";
import type { QueuedStamp, StampQueueStore } from "./stampQueue";

function node(): { fs: typeof Fs; path: typeof Path; pid: number } {
  const p = (globalThis as { process?: { pid?: number; getBuiltinModule?: (id: string) => unknown } }).process;
  if (!p?.getBuiltinModule) throw new Error("fileStampStore needs Node.js 20.16 or later, Deno or Bun");
  return { fs: p.getBuiltinModule("node:fs") as typeof Fs, path: p.getBuiltinModule("node:path") as typeof Path, pid: p.pid ?? 0 };
}

const NAME = /^([0-9a-f]{64})\.json$/;
const decodes = (b64: string): boolean => { try { atob(b64); return true; } catch { return false; } };
const isStamp = (x: unknown, id: string): x is QueuedStamp => {
  const s = x as QueuedStamp | null;
  return s?.id === id && typeof s.wire === "string" && s.wire !== "" && decodes(s.wire) && typeof s.lastError === "string"
    && [s.queuedAt, s.attempts, s.nextAttemptAt].every(Number.isFinite);
};

export function fileStampStore(folder: string): StampQueueStore {
  const { fs, path, pid } = node(), dir = path.resolve(folder), at = (id: string) => path.join(dir, `${id}.json`);
  /** What the files hold, as last read or written here, and what could not be written yet. */
  const disk = new Map<string, string>(), seen = new Map<string, string>(), unsaved = new Map<string, QueuedStamp>();
  /** Sent, but the file could not be removed yet. */
  const gone = new Set<string>();
  let told = false, unread = false;
  const warn = (what: string) => { if (!told) { told = true; console.warn(`VERNOT: stamp queue ${dir}: ${what}`); } };

  /** Changes with every write, by any process: each one swaps in a new file. */
  const mark = (id: string): string => { const s = fs.statSync(at(id)); return `${s.ino}:${s.mtimeMs}:${s.size}`; };
  const read = (id: string): void => {
    let text: string, m: string;
    try { m = mark(id); if (disk.has(id) && seen.get(id) === m) return; text = fs.readFileSync(at(id), "utf8"); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") { unread = true; warn(`${id}.json cannot be read (${(e as Error).message})`); }
      else disk.delete(id); // another process finished it just now
      return;
    }
    let x: unknown;
    try { x = JSON.parse(text); } catch { /* damaged */ }
    if (isStamp(x, id)) { disk.set(id, text); seen.set(id, m); return; }
    const good = disk.get(id);
    disk.delete(id);
    warn(`${id}.json was damaged and is set aside as ${id}.damaged`);
    try { fs.renameSync(at(id), path.join(dir, `${id}.damaged`)); } catch { /* read again next time */ }
    // What was read before the damage is still good.
    if (good && !unsaved.has(id)) try { write(id, good); disk.set(id, good); seen.delete(id); } catch { unsaved.set(id, JSON.parse(good) as QueuedStamp); }
  };
  const write = (id: string, text: string): void => {
    const tmp = path.join(dir, `${id}.${pid}-${Math.random().toString(36).slice(2, 10)}.tmp`); // containers often share a pid
    try {
      const fd = fs.openSync(tmp, "wx", 0o600);
      try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, at(id)); // swapped in whole, so a crash part way leaves no half file
    } catch (e) { try { fs.unlinkSync(tmp); } catch { /* never made */ } throw e; }
  };

  return {
    durable: true,
    get unread() { return unread; },
    load() {
      unread = false;
      let names: string[] = [];
      try {
        // Made anew although stamps wait: something removed the folder, not each stamp. They are written back.
        if (fs.mkdirSync(dir, { recursive: true, mode: 0o700 }) && disk.size) {
          for (const [id, t] of disk) if (!unsaved.has(id)) unsaved.set(id, JSON.parse(t) as QueuedStamp);
          disk.clear();
          warn("the folder was removed while stamps waited in it; they are written again");
        }
        names = fs.readdirSync(dir);
      } catch (e) {
        unread = true;
        warn(`cannot be read (${(e as Error).message}); stamps are kept in memory until it can`);
        return [...new Map([...[...disk].map(([id, t]) => [id, JSON.parse(t) as QueuedStamp] as const), ...unsaved]).values()];
      }
      // Left by a process killed in the middle of a write. A newer one may still be in use by another process.
      for (const n of names) if (/^[0-9a-f]{64}\.[0-9a-z-]+\.tmp$/.test(n)) try { const f = path.join(dir, n); if (Date.now() - fs.statSync(f).mtimeMs > 60_000) fs.unlinkSync(f); } catch { /* gone, or next time */ }
      const there = new Set(names.flatMap((n) => NAME.exec(n)?.[1] ?? []));
      for (const id of gone) if (!there.has(id)) gone.delete(id); else there.delete(id);
      for (const id of disk.keys()) if (!there.has(id)) { disk.delete(id); unsaved.delete(id); } // another process finished it
      for (const id of seen.keys()) if (!disk.has(id)) seen.delete(id);
      for (const id of there) read(id);
      return [...[...disk].filter(([id]) => !unsaved.has(id)).map(([, t]) => JSON.parse(t) as QueuedStamp), ...[...unsaved.values()].map((x) => ({ ...x }))];
    },
    save(items) {
      const keep = new Set(items.map((x) => x.id));
      for (const id of unsaved.keys()) if (!keep.has(id)) unsaved.delete(id);
      let failed = false;
      for (const id of disk.keys()) if (!keep.has(id)) { disk.delete(id); gone.add(id); }
      for (const id of gone) {
        if (keep.has(id)) { gone.delete(id); continue; } // stamped again
        try { fs.rmSync(at(id), { force: true }); gone.delete(id); } catch (e) {
          failed = true;
          warn(`a sent stamp cannot be removed (${(e as Error).message}); it is sent once more after a restart, without a second charge`);
        }
      }
      for (const x of items) {
        const text = JSON.stringify(x);
        if (disk.get(x.id) === text && !unsaved.has(x.id)) continue;
        try { write(x.id, text); disk.set(x.id, text); seen.delete(x.id); unsaved.delete(x.id); } catch (e) {
          unsaved.set(x.id, { ...x });
          failed = true;
          warn(`cannot be written (${(e as Error).message}); stamps are kept in memory until it can`);
        }
      }
      if (!failed) told = false;
    },
  };
}
