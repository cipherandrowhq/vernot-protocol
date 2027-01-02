/**
 * A trail kept in a JSONL file (Node.js only), one record per line. Same files as the Python SDK's `Trail(path=...)`:
 *
 *   const file = new TrailFile("trail.jsonl");
 *   const trail = new Trail(v, { stamper, onSigned: file.signed, onRecord: file.add, onLateReceipt: file.late });
 *   ...
 *   await trail.flush(); file.flush();
 *   const report = await verifyTrail(loadTrail("trail.jsonl"), peers);
 *
 * With a stamper, a signed record is first saved beside the file, in <path>.<random>.pending, and moves to the file once
 * its stamp is settled. If the program is killed in between, loadTrail reads both. Starting another trail on the same path
 * leaves the earlier one's .pending file where it is; it holds records, one per line, like any trail file.
 */
import type * as Fs from "node:fs";
import type * as Path from "node:path";
import type { TrailRecord } from "./trail";
import { bytesToHex } from "./codebook";

// Fetched at call time, not imported, so the SDK bundles for browsers and edge runtimes.
function node(): { fs: typeof Fs; path: typeof Path } {
  const get = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule;
  if (!get) throw new Error("trail files need Node.js 20.16, 22.3 or later; elsewhere save records with onRecord");
  return { fs: get("node:fs") as typeof Fs, path: get("node:path") as typeof Path };
}

const line = (rec: TrailRecord) => JSON.stringify(rec) + "\n";

/**
 * Appends records to a file. A trail saves stamped records in the background, where a failed write has no caller to
 * tell. So `add` never throws: it keeps what it could not write, in order, and `flush` tries again, and throws while
 * the file can't be written. One writer per file. To continue a file: `Trail.resume(v, loadTrail(path), options)`.
 */
export class TrailFile {
  private waiting = "";
  private torn = -1;
  private side = "";
  private sideWaiting = "";
  /** Signed, and not yet in the trail file. */
  private unsettled = new Set<string>();
  private first?: TrailRecord;
  private ready = false;
  private stale: string[] = [];
  private warned = false;
  append: typeof Fs.appendFileSync = (...a) => node().fs.appendFileSync(...a);

  constructor(public path = "") { node(); } // an unsupported runtime fails here, before any tool runs

  /** For `onSigned`: saves a record beside the file, before its stamp is sent. */
  signed = (rec: TrailRecord): void => {
    const { fs } = node();
    this.first ??= rec;
    this.unsettled.add(key(rec));
    this.sideWaiting += line(rec);
    try {
      this.side ||= `${this.path}.${bytesToHex(crypto.getRandomValues(new Uint8Array(8)))}.pending`;
      const size = fs.existsSync(this.side) ? fs.statSync(this.side).size : 0;
      try { fs.appendFileSync(this.side, this.sideWaiting, { mode: 0o600 }); } catch (e) {
        if (fs.existsSync(this.side)) fs.truncateSync(this.side, size); // no half written line
        throw e;
      }
      this.sideWaiting = "";
    } catch (e) {
      // Not a reason to stop: the record still goes to the file, where flush reports a failed write.
      if (!this.warned) console.warn(`VERNOT: a signed record could not be saved while its stamp is on its way (${(e as Error).message}). If the program is killed before the stamp comes back, the record is lost.`);
      this.warned = true;
    }
  };

  /** For `onRecord`: appends a final record to the file. */
  add = (rec: TrailRecord): void => {
    this.first ??= rec;
    this.waiting += line(rec);
    this.unsettled.delete(key(rec));
    try { this.flush(); } catch { /* the next flush reports it */ }
  };

  /** For `onLateReceipt`: keeps a receipt that came after its record was written, in late-receipts.ndjson beside the file. loadTrail puts it on its record. */
  get late() { return lateKeeper(this.path); }

  flush(): void {
    const { fs } = node();
    this.cut();
    this.prepare();
    const size = fs.existsSync(this.path) ? fs.statSync(this.path).size : -1;
    try {
      this.append(this.path, this.waiting, { mode: 0o600 }); // with nothing waiting, this checks the file can be opened
    } catch (e) {
      // Remove a half written line now, or before the next try. A file that is out of reach was not written to.
      if (size >= 0 || fs.existsSync(this.path)) this.torn = Math.max(size, 0);
      try { this.cut(); } catch { /* the next try does it */ }
      throw e;
    }
    this.waiting = "";
    if (!this.unsettled.size) {
      this.sideWaiting = "";
      if (this.side) this.stale.push(this.side);
      this.side = "";
    }
    for (const f of this.stale.splice(0)) { // all their records are in the file now
      try { fs.unlinkSync(f); } catch { /* loadTrail skips records it already has */ }
    }
  }

  private cut(): void {
    const { fs } = node();
    if (this.torn < 0) return;
    if (fs.existsSync(this.path) && fs.statSync(this.path).size > this.torn) fs.truncateSync(this.path, this.torn);
    this.torn = -1;
  }

  /**
   * Once, before the first record is written: removes a last line a kill cut short, and moves what a stopped writer of
   * this trail left beside the file into it. Throws while that cannot be read, so no record is written after a gap.
   */
  private prepare(): void {
    const at = this.first;
    if (this.ready || !at) return;
    const { fs } = node();
    if (fs.existsSync(this.path)) {
      const data = fs.readFileSync(this.path), last = data.subarray(data.lastIndexOf(10) + 1);
      if (last.length && cutShort(last.toString("utf8"))) fs.truncateSync(this.path, data.length - last.length);
      else if (last.length) fs.appendFileSync(this.path, "\n"); // a whole record, only its newline is missing
    }
    if (at.seq > 0) {
      const left = readTrail(this.path).sides.filter((s) => s.recs[0].trail === at.trail && s.recs.every((r) => r.seq < at.seq));
      this.waiting = left.flatMap((s) => s.fresh).sort((a, b) => a.seq - b.seq).map(line).join("") + this.waiting;
      this.stale.push(...left.map((s) => s.name));
    }
    this.ready = true;
  }
}

const key = (rec: TrailRecord) => `${rec.seq} ${rec.trail}`;

const lateFile = (path: string) => { const p = node().path; return p.join(p.dirname(path), "late-receipts.ndjson"); };
const keepers = new Map<string, (stampId: string, receipt: unknown) => void>();
/** One for each folder, so many trails of one Stamper keep a receipt once. */
export function lateKeeper(path: string): (stampId: string, receipt: unknown) => void {
  const file = node().path.resolve(lateFile(path)), was = keepers.get(file);
  if (was) return was;
  const keep = (stampId: string, receipt: unknown) => node().fs.appendFileSync(file, JSON.stringify({ stamp_id: stampId, ...(receipt as object) }) + "\n", { mode: 0o600 });
  keepers.set(file, keep);
  return keep;
}
/** The records, with the receipts that came late. */
function withLate(path: string, recs: TrailRecord[]): TrailRecord[] {
  const waits = new Map(recs.filter((r) => r?.stamp?.status === "pending" && r.stamp.id).map((r) => [r.stamp!.id!, r]));
  if (!waits.size || !node().fs.existsSync(lateFile(path))) return recs;
  for (const l of node().fs.readFileSync(lateFile(path), "utf8").split("\n")) {
    try {
      const { stamp_id, ...receipt } = JSON.parse(l) as { stamp_id: string }, r = waits.get(stamp_id);
      if (r) r.stamp = { status: "stamped", receipt };
    } catch { /* cut short by a kill, or not ours */ }
  }
  return recs;
}

/** Whether a last line without a newline is only part of a record: the program was killed while writing it. */
function cutShort(last: string): boolean {
  try { JSON.parse(last || "0"); return false; } catch { return true; }
}

/**
 * The records of a trail file, with those a stopped program had signed but not yet moved into it. A last line cut short
 * by a kill is left out. Receipts that came late, kept in late-receipts.ndjson beside it, are put on their records.
 */
export function loadTrail(path: string): TrailRecord[] {
  const { main, sides } = readTrail(path);
  if (!main.length && !sides.length) node().fs.accessSync(path); // throws for a file that is not there
  return withLate(path, [...main, ...sides.flatMap((s) => s.fresh)]);
}

/** The records of a .pending file, up to a line the kill cut short. */
function sideRecords(name: string): TrailRecord[] {
  const out: TrailRecord[] = [];
  let text: string;
  try { text = node().fs.readFileSync(name, "utf8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return out; // its writer finished meanwhile
    throw e;
  }
  try {
    for (const l of text.split("\n")) {
      const rec = JSON.parse(l) as TrailRecord;
      if (!Number.isInteger(rec.seq) || typeof rec.wire_sha256 !== "string" || typeof rec.trail !== "string" || rec.trail !== (out[0] ?? rec).trail) break;
      out.push(rec);
    }
  } catch { /* the end */ }
  return out;
}

interface Side { name: string; recs: TrailRecord[]; /** Those the trail file lacks. */ fresh: TrailRecord[] }

function readTrail(path: string): { main: TrailRecord[]; sides: Side[] } {
  const { fs, path: p } = node();
  const dir = p.dirname(path), base = `${p.basename(path)}.`;
  // The .pending files first: a record that moves meanwhile is then seen twice, not missed.
  const left = fs.readdirSync(dir)
    .filter((n) => n.startsWith(base) && /^[0-9a-f]{16}\.pending$/.test(n.slice(base.length)))
    .map((n) => ({ name: p.join(dir, n), recs: sideRecords(p.join(dir, n)) }))
    .filter((s) => s.recs.length).sort((a, b) => a.recs[0].seq - b.recs[0].seq);
  const lines = (fs.existsSync(path) ? fs.readFileSync(path, "utf8") : "").split("\n");
  if (cutShort(lines[lines.length - 1])) lines.pop();
  const main = lines.filter((l) => l.trim()).map((l) => JSON.parse(l) as TrailRecord);
  if (!left.length) return { main, sides: [] };
  const have = new Map<string, Map<number, string>>();
  for (const r of main) {
    if (!Number.isInteger(r?.seq)) continue;
    if (!have.has(r.trail)) have.set(r.trail, new Map());
    have.get(r.trail)!.set(r.seq, r.wire_sha256);
  }
  if (!main.length) { // nothing settled yet: the newest trail started here
    const at = (s: { recs: TrailRecord[] }) => String(s.recs[0].signed_at);
    have.set(left.reduce((a, b) => (at(b) > at(a) ? b : a)).recs[0].trail, new Map());
  }
  const sides: Side[] = [];
  for (const s of left) {
    const seen = have.get(s.recs[0].trail);
    // Another trail's, or left from before the trail went on without these records.
    if (!seen || s.recs.some((r) => (seen.get(r.seq) ?? r.wire_sha256) !== r.wire_sha256)) continue;
    const fresh: TrailRecord[] = [];
    for (const r of s.recs) if (!seen.has(r.seq)) {
      seen.set(r.seq, r.wire_sha256);
      fresh.push(r);
    }
    sides.push({ ...s, fresh });
  }
  return { main, sides };
}
