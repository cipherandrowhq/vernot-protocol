// SPDX-License-Identifier: Apache-2.0
import { appendFileSync, existsSync, truncateSync } from "node:fs";
import type { TrailRecord } from "@vernotprotocol/sdk";

/**
 * Appends records to a JSONL file. A trail saves stamped records in the background, where a failed write has no caller to
 * tell and would stop every later one. So `add` never throws: it keeps what it could not write, in order, and `flush`
 * tries again, and throws while the file can't be written. One writer per file.
 */
export class TrailFile {
  path = "";
  private waiting = "";
  private size = 0;
  private torn = false;
  append: typeof appendFileSync = appendFileSync;

  add = (rec: TrailRecord): void => {
    this.waiting += JSON.stringify(rec) + "\n";
    try { this.flush(); } catch { /* the next flush reports it */ }
  };

  flush(): void {
    if (this.torn && existsSync(this.path)) truncateSync(this.path, this.size); // a half written line
    this.torn = true;
    this.append(this.path, this.waiting, { mode: 0o600 }); // with nothing waiting, this checks the file can be opened
    this.torn = false;
    this.size += Buffer.byteLength(this.waiting);
    this.waiting = "";
  }
}
