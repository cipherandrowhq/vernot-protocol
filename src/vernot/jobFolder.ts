/**
 * Keeps an agent's jobs in a folder, so a restart loses nothing (Node.js).
 *
 *   const folder = openJobFolder("./jobs");
 *   const desk = jobDesk({ vernot, steps, save: folder.save });
 *   for (const { job, link } of await folder.load(desk)) ...
 *
 * One file per job: the signed record, the other company's key and the link to its room. Whoever can read the
 * folder can read the jobs, so it is made readable by you only. One running process per folder: two that add to
 * the same job from different copies would contradict each other.
 */
import type * as Fs from "node:fs";
import type * as Path from "node:path";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { Job, JobDesk } from "./job";
import { keyRecordFromJson, keyRecordToJson, type AnyEnvelope } from "./sdk";
import type { KeyRecord } from "./verifier";

export interface Kept {
  vernot_job: 1; events: AnyEnvelope[]; key?: unknown; link?: string; made?: true;
  /** When each entry came in, by hash. */
  arrived?: Record<string, number>;
  /** When the mailbox first had each entry, by hash. */
  posted?: Record<string, number>;
  /** The caller's own notes, never read here: agreements() keeps the website, the reference and a short copy of how it stands. */
  notes?: Record<string, unknown>;
}
export interface LoadedJob { job: Job; link?: string; made?: true; notes?: Record<string, unknown> }
const ID = /^[0-9a-f]{64}$/;
const newMark = () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
const checked = (mark: string, at: string): string => { if (!ID.test(mark)) throw new Error(`${at} is damaged. Remove it, and people are asked again for what waits for their yes`); return mark; };
function node(): { fs: typeof Fs; path: typeof Path } {
  const get = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule;
  if (!get) throw new Error("openJobFolder needs Node.js 20.16 or later; elsewhere give jobDesk your own `save`");
  return { fs: get("node:fs") as typeof Fs, path: get("node:path") as typeof Path };
}

/** Where jobs are kept. Whoever extends it says how to list, read and write one. */
export interface Owed { ref: string; n: number; to: number; currency?: string }
const owedIn = (t: string | null): Owed[] => { try { const x = JSON.parse(t ?? "[]"); return Array.isArray(x) ? x.filter((o) => typeof o?.ref === "string" && Number.isSafeInteger(o.to) && Number.isSafeInteger(o.n)) : []; } catch { return []; } };
const lastIn = (t: string | null): number => { const n = Number(t); return Number.isSafeInteger(n) && n > 0 && n < 9e15 ? n : 0; };
export abstract class JobShelf {
  abstract ids(): string[];
  /** What is saved of one job, unchecked. Null when nothing is. */
  abstract read(id: string): Kept | null;
  protected abstract write(id: string, change: Partial<Kept>): void;
  /** Forgets one job. */
  abstract drop(id: string): void;
  /** Random, made once, and the same for as long as this place is kept. */
  abstract mark(): string;
  /** Whether an owner's rules were seen for the agent that works here. Given a value, keeps it. */
  ruled(_now?: boolean): boolean { return false; }
  /** Room in an owner's monthly total that still has to be given back. Given a list, keeps that instead. */
  owed(_now?: Owed[]): Owed[] { return []; }
  /** The last number `turn` gave out. Given one, keeps it. */
  protected last(_now?: number): number { return 0; }
  /** A number for a request about that room: higher than every one before it, also when the clock was set back. */
  turn(): number { const n = Math.max(Date.now() * 1000 + Math.floor(Math.random() * 1000), this.last() + 1); this.last(n); return n; }
  /** One at a time per name. Gives back how to let go. */
  abstract lock(name: string): Promise<() => void>;
  /** For jobDesk({ save }). */
  readonly save = (jobId: string, record: AnyEnvelope[], partner?: KeyRecord, arrived?: Record<string, number>, posted?: Record<string, number>): void =>
    this.write(jobId, { events: record, ...(partner ? { key: keyRecordToJson(partner) } : {}), ...(arrived ? { arrived } : {}), ...(posted ? { posted } : {}) });
  /** Keeps the job's room link, and the other company's key once you trust it. `made` marks a room you made. */
  keep(jobId: string, o: { link?: string; key?: KeyRecord; made?: boolean; notes?: Record<string, unknown> }): void {
    this.write(jobId, { ...(o.link ? { link: o.link } : {}), ...(o.key ? { key: keyRecordToJson(o.key) } : {}), ...(o.made ? { made: true } : {}), ...(o.notes ? { notes: { ...this.notes(jobId), ...o.notes } } : {}) });
  }
  private notes(id: string): Record<string, unknown> | undefined { try { return this.read(id)?.notes; } catch { return undefined; } }
  /** Puts one saved job back on the desk, or gives null when it is not here. */
  async open(desk: JobDesk, id: string): Promise<LoadedJob | null> {
    const k = this.read(id);
    if (!k?.events.length) return null;
    if (k.key) desk.trust(keyRecordFromJson(k.key));
    const r = await desk.load(k.events, k.arrived, k.posted, { kept: true }), job = desk.jobs.get(id), bad = r.refused.find((x) => x.reason !== "forked");
    if (!job || bad || r.waiting) throw new Error(`job folder: ${id}.json did not load${bad ? ` (${bad.reason})` : ""}. It may belong to another key.`);
    return { job, ...(k.link ? { link: k.link } : {}), ...(k.made ? { made: true as const } : {}), ...(k.notes ? { notes: k.notes } : {}) };
  }
  /** Files the last load() could not use. Their jobs are not on the desk, and the others are. */
  damaged: { file: string; why: string }[] = [];
  /** Puts every saved job back on the desk. Look at `damaged` after it: one bad file does not stop the rest. */
  async load(desk: JobDesk): Promise<LoadedJob[]> {
    const out: LoadedJob[] = [];
    this.damaged = [];
    for (const id of this.ids()) try { const x = await this.open(desk, id); if (x) out.push(x); } catch (e) { this.damaged.push({ file: `${id}.json`, why: (e as Error).message }); }
    return out;
  }
}
export class JobFolder extends JobShelf {
  constructor(readonly dir: string) { super(); node().fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); }
  private file(id: string): string { if (!ID.test(id)) throw new TypeError("job folder: bad job id"); return node().path.join(this.dir, `${id}.json`); }
  read(id: string): Kept | null {
    let text: string;
    try { text = node().fs.readFileSync(this.file(id), "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
    return parse(id, text);
  }
  ids(): string[] { return node().fs.readdirSync(this.dir).filter((f) => f.endsWith(".json") && ID.test(f.slice(0, -5))).map((f) => f.slice(0, -5)).sort(); }
  /** Written whole, then moved into place, so a crash leaves the old file or the new one. */
  protected write(id: string, change: Partial<Kept>): void {
    const { fs } = node(), at = this.file(id), tmp = `${at}.tmp`;
    let had: Kept | null = null;
    // A damaged file is set aside, not written over.
    try { had = this.read(id); } catch { fs.renameSync(at, `${at}.damaged`); }
    const fd = fs.openSync(tmp, "w", 0o600);
    try { fs.writeFileSync(fd, JSON.stringify({ vernot_job: 1, events: [], ...had, ...change })); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, at);
  }
  drop(id: string): void { node().fs.rmSync(this.file(id), { force: true }); }
  mark(): string {
    const { fs, path } = node(), at = path.join(this.dir, "folder.id");
    if (!fs.existsSync(at)) {
      // Whole or not there at all: another agent may read it at this moment.
      const tmp = `${at}.${newMark()}.tmp`;
      fs.writeFileSync(tmp, newMark(), { mode: 0o600 });
      try { fs.linkSync(tmp, at); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; } finally { fs.rmSync(tmp, { force: true }); }
    }
    return checked(fs.readFileSync(at, "utf8"), at);
  }
  ruled(now?: boolean): boolean {
    const { fs, path } = node(), at = path.join(this.dir, "rules.seen");
    if (now === true) fs.writeFileSync(at, "An owner of this account set rules for its agents. Without the API key they can't be read, so nothing is accepted.\n", { mode: 0o600 });
    if (now === false) fs.rmSync(at, { force: true });
    return now ?? fs.existsSync(at);
  }
  owed(now?: Owed[]): Owed[] {
    const { fs, path } = node(), at = path.join(this.dir, "room.owed");
    if (now?.length) { fs.writeFileSync(`${at}.tmp`, JSON.stringify(now), { mode: 0o600 }); fs.renameSync(`${at}.tmp`, at); } else if (now) fs.rmSync(at, { force: true });
    return now ?? (fs.existsSync(at) ? owedIn(fs.readFileSync(at, "utf8")) : []);
  }
  protected last(now?: number): number {
    const { fs, path } = node(), at = path.join(this.dir, "room.n");
    if (now !== undefined) { fs.writeFileSync(at, String(now), { mode: 0o600 }); return now; }
    return fs.existsSync(at) ? lastIn(fs.readFileSync(at, "utf8")) : 0;
  }
  /** Across programs, by a file that names the program that holds it. */
  async lock(name: string): Promise<() => void> {
    const { fs, path } = node(), at = path.join(this.dir, `${name}.lock`), me = `${process.pid}.${Math.random().toString(36).slice(2)}`;
    for (let i = 0; ; i++) {
      try { fs.writeFileSync(at, me, { flag: "wx", mode: 0o600 }); return () => { try { if (fs.readFileSync(at, "utf8") === me) fs.unlinkSync(at); } catch { /* gone already */ } }; } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
      let who = "";
      try { who = fs.readFileSync(at, "utf8"); } catch { continue; }
      // Its program is gone: move the lock aside under a name only we use, so two that notice at once can't both take it.
      if (who && !alive(Number(who.split(".")[0]))) { const old = `${at}.${me}`; try { fs.renameSync(at, old); if (fs.readFileSync(old, "utf8") !== who) fs.renameSync(old, at); else fs.unlinkSync(old); } catch { /* someone else did */ } continue; }
      if (i > 300) throw new Error(`another program is using ${name === "in-use" ? this.dir : "this agreement"}. If none is, remove ${at}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };
function parse(id: string, text: string): Kept {
  let k: Kept | undefined;
  try { k = JSON.parse(text) as Kept; } catch { /* below */ }
  if (k?.vernot_job !== 1 || !Array.isArray(k.events)) throw new Error(`job folder: ${id}.json can't be read. It is not a saved job, or it is damaged`);
  return k;
}
/** The same in a browser, in its localStorage. Clearing the browser clears it, so keep a private link as well. */
export class BrowserJobs extends JobShelf {
  constructor(private readonly kept: Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">, private readonly prefix: string) { super(); }
  ids(): string[] {
    const out: string[] = [];
    for (let i = 0; i < this.kept.length; i++) { const k = this.kept.key(i)!; if (k.startsWith(this.prefix) && ID.test(k.slice(this.prefix.length))) out.push(k.slice(this.prefix.length)); }
    return out.sort();
  }
  read(id: string): Kept | null { const t = this.kept.getItem(this.prefix + id); return t === null ? null : parse(id, t); }
  protected write(id: string, change: Partial<Kept>): void {
    let had: Kept | null = null;
    try { had = this.read(id); } catch { /* damaged: nothing to keep */ }
    this.kept.setItem(this.prefix + id, JSON.stringify({ vernot_job: 1, events: [], ...had, ...change }));
  }
  drop(id: string): void { this.kept.removeItem(this.prefix + id); }
  mark(): string {
    const at = `${this.prefix}folder.id`;
    if (this.kept.getItem(at) === null) this.kept.setItem(at, newMark());
    return checked(this.kept.getItem(at) ?? "", at);
  }
  ruled(now?: boolean): boolean {
    const at = `${this.prefix}rules.seen`;
    if (now === true) this.kept.setItem(at, "1");
    if (now === false) this.kept.removeItem(at);
    return now ?? this.kept.getItem(at) !== null;
  }
  owed(now?: Owed[]): Owed[] {
    const at = `${this.prefix}room.owed`;
    if (now?.length) this.kept.setItem(at, JSON.stringify(now)); else if (now) this.kept.removeItem(at);
    return now ?? owedIn(this.kept.getItem(at));
  }
  protected last(now?: number): number {
    const at = `${this.prefix}room.n`;
    if (now !== undefined) this.kept.setItem(at, String(now));
    return now ?? lastIn(this.kept.getItem(at));
  }
  /** Two tabs on one agreement take turns. */
  lock(name: string): Promise<() => void> {
    const locks = (globalThis as { navigator?: { locks?: { request(n: string, f: () => Promise<void>): Promise<void> } } }).navigator?.locks;
    if (!locks) return Promise.reject(new Error("this browser can't keep two tabs apart, so nothing was signed. Open the link in a newer one"));
    return new Promise((got, no) => { locks.request(`${this.prefix}${name}`, () => new Promise<void>((free) => got(free))).catch(no); });
  }
}
export const openJobFolder = (dir: string): JobFolder => new JobFolder(dir);
