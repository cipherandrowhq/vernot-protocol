#!/usr/bin/env -S npx tsx
// SPDX-License-Identifier: Apache-2.0
/**
 * vernot: check VERNOT receipts offline, from files you saved, and stamp files as one record.
 * Every verify command is offline.
 *
 *   vernot stamp <file>... [--kind file|recording|transcript|message] [--subject S] [--scope everything|conversation|tools]
 *                [--agent <name> | --identity <identity.json>] [--out <bundle.json>] [--register <agent name>] [--no-stamp]
 *   vernot verify record <bundle.json> --files <dir> --trust <trust.json> [--get-signer] [--require-stamped] [--allow-missing] [--json]
 *   vernot verify receipt <receipt.json> --trust <trust.json> [--snapshot <snapshot.json>] [--max-age 24h] [--wire <file>] [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--json]
 *   vernot verify dir <receipts-dir> --wires <wires-dir> --trust <trust.json> [--snapshot <snapshot.json>] [--max-age 24h] [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--warn-missing-wires] [--json]
 *   vernot pack <receipts>... --trust <trust.json> --title T --out <package.zip> [--messages <dir>] [--files <dir>] ...  (see pack.ts)
 *   vernot verify-pack <package.zip or folder> [--trust <trust.json>] [--json]
 *   vernot anchor <file>... | --finish <record>...  and  vernot verify-anchor <file>  (see anchor.ts)
 *   vernot exports [--from <day> --to <day>] [--json]  (scheduled audit exports, see exports.ts)
 *   vernot snapshot pull --trust <trust.json> [--signer <key_id>]... [--out <snapshot.json>]
 *   vernot registry init|add|rotate|revoke|list|snapshot|serve ...  (your own key registry, src/vernot/selfRegistryCli.ts)
 *   vernot link <bundle.json> [--owner-domain d] [--note t] [--days n] [--notify-url u] [--footer] [--json]
 *   vernot link list|status <url>|delete <id> [--json]
 *
 * --snapshot takes a registry snapshot (signed key records plus the revocation feed, made by
 * `vernot snapshot pull`) and needs --max-age: a snapshot older than that, or one that does not verify
 * under the keys pinned in trust.json, is refused with exit 2 (fail closed). --max-age alone dates the
 * revocation feed inside trust.json the same way. The commands that use the network are `stamp`, `link`,
 * `snapshot pull`, `anchor`, `exports`, `verify record --get-signer`, and `pack` when it asks VERNOT Cloud for receipts.
 *
 * --require-witness takes a C2SP cosigner verifier key (name+hex+base64) and may repeat; a receipt
 * whose checkpoint lacks N cosignatures from them (default: all of them) fails as witness_missing.
 *
 * Exit 0 when every receipt is ok. Exit 1 when a receipt fails, a wire does not match, or (unless
 * --warn-missing-wires) a wire is missing. Exit 2 on bad usage or an unreadable trust.json.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, basename } from "node:path";
import {
  loadTrust, loadAnchors, verifyOne, verifyFolder, formatLine, WireIndex, TrustError, parseMaxAge,
  type ReceiptReport, type Anchors, type LoadTrustOptions,
} from "../../../src/vernot/receipts/offlineVerify";
import type { Fetcher } from "../../../src/vernot/receipts/anchor";
import type { Receipt } from "../../../src/vernot/receipts/attestation";
import { parseWitnessKey, type Witness } from "../../../src/vernot/receipts/witness";
import { parseStampRules, StampRulesError, type StampRules } from "../../../src/vernot/receipts/stampRules";
import { stampCommand, verifyRecordCommand, type CliDeps } from "./record";
import { snapshotPullCommand } from "./snapshot";
import { linkCommand } from "./link";
import { packCommand, verifyPackCommand, PACK_USAGE, VERIFY_PACK_USAGE } from "./pack";
import { anchorCommand, verifyAnchorCommand, ANCHOR_USAGE, VERIFY_ANCHOR_USAGE } from "./anchor";
import { exportsCommand, EXPORTS_USAGE } from "./exports";
import { registryCommand } from "../../../src/vernot/selfRegistryCli";

export type { CliDeps } from "./record";

export interface Io { out: (s: string) => void; err: (s: string) => void }

const USAGE = `usage:
  vernot stamp <file>... [--kind file|recording|transcript|message] [--subject S] [--scope everything|conversation|tools] [--agent <name> | --identity <identity.json>] [--out <bundle.json>] [--register <agent name>] [--no-stamp]
  vernot verify record <bundle.json> --files <dir> --trust <trust.json> [--get-signer] [--require-stamped] [--allow-missing] [--json]
  vernot verify receipt <receipt.json> --trust <trust.json> [--snapshot <snapshot.json>] [--max-age 24h] [--wire <file>] [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--policy <rules.json>] [--json]
  vernot verify dir <receipts-dir> --wires <wires-dir> --trust <trust.json> [--snapshot <snapshot.json>] [--max-age 24h] [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--warn-missing-wires] [--policy <rules.json>] [--json]
  ${PACK_USAGE}
  ${VERIFY_PACK_USAGE}
  ${ANCHOR_USAGE}
  ${VERIFY_ANCHOR_USAGE}
  ${EXPORTS_USAGE}
  vernot snapshot pull --trust <trust.json> [--signer <key_id>]... [--out <snapshot.json>]
  vernot link <bundle.json> [--owner-domain d] [--note t] [--days n] [--notify-url u] [--footer] [--json]
  vernot link list [--json]
  vernot link status <url> [--json]
  vernot link delete <id|url> [--json]
  vernot registry init|add|rotate|revoke|list|snapshot|serve ...   (run your own key registry; vernot registry --help)`;

const VALUE_FLAGS = new Set(["register", "agent", "trust", "wire", "wires", "anchors", "witness-quorum", "kind", "subject", "scope", "identity", "out", "files", "snapshot", "max-age", "policy", "owner-domain", "note", "days", "notify-url", "title", "prepared-by", "messages", "manifest-sha256", "receipts", "from", "to", "tsa", "tsa-cert", "anchor", "min-tsa", "ots-out"]);
const REPEAT_FLAGS = new Set(["require-witness", "signer"]);
const BOOL_FLAGS = new Set(["json", "require-anchor", "warn-missing-wires", "help", "no-stamp", "require-stamped", "allow-missing", "footer", "ignore-cover", "finish", "get-signer"]);
/** Options each command takes; any other is refused as unknown. */
const RECEIPT_FLAGS = ["trust", "snapshot", "max-age", "wire", "wires", "anchors", "witness-quorum", "require-witness", "policy", "json", "require-anchor", "warn-missing-wires", "help"];
const ALLOWED: Record<string, string[]> = {
  stamp: ["kind", "subject", "scope", "agent", "identity", "out", "register", "no-stamp", "help"],
  record: ["files", "trust", "get-signer", "require-stamped", "allow-missing", "json", "help"],
  receipt: RECEIPT_FLAGS,
  dir: RECEIPT_FLAGS,
  pull: ["trust", "signer", "out", "help"],
  pack: ["trust", "title", "out", "messages", "files", "anchors", "note", "prepared-by", "help", "receipts", "from", "to"],
  "verify-pack": ["trust", "max-age", "manifest-sha256", "ignore-cover", "json", "help"],
  anchor: ["tsa", "tsa-cert", "finish", "help"],
  "verify-anchor": ["anchor", "tsa-cert", "min-tsa", "ots-out", "json", "help"],
  exports: ["from", "to", "json", "help"],
  link: ["owner-domain", "note", "days", "notify-url", "footer", "json", "help"],
};

function parse(argv: string[]): { pos: string[]; flags: Record<string, string | true>; witnesses: string[]; signers: string[] } | string {
  const pos: string[] = [];
  const flags: Record<string, string | true> = {};
  const witnesses: string[] = [], signers: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) { pos.push(a); continue; }
    const name = a.slice(2);
    if (BOOL_FLAGS.has(name)) flags[name] = true;
    else if (REPEAT_FLAGS.has(name)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) return `--${name} needs a value`;
      (name === "signer" ? signers : witnesses).push(v);
    }
    else if (VALUE_FLAGS.has(name)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) return `--${name} needs a value`;
      flags[name] = v;
    } else return `unknown option --${name}`;
  }
  return { pos, flags, witnesses, signers };
}

const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));

function anchorLines(r: ReceiptReport): string[] {
  const out: string[] = [];
  if (r.anchor?.ots_command) {
    out.push(`  bitcoin (optional): save the anchor's ots field as a file, then run: ${r.anchor.ots_command}`);
  }
  return out;
}

export async function main(argv: string[], io: Io = { out: (s) => console.log(s), err: (s) => console.error(s) }, deps: CliDeps = {}): Promise<number> {
  // Own flag set and help: see src/vernot/selfRegistryCli.ts.
  if (argv[0] === "registry") return registryCommand(argv.slice(1), io);
  const p = parse(argv);
  if (typeof p === "string") { io.err(`${p}\n${USAGE}`); return 2; }
  if (p.flags.help) { io.out(USAGE); return 0; }
  const [cmd, what, target] = p.pos;
  if (cmd && !["stamp", "verify", "verify-pack", "anchor", "verify-anchor", "exports", "snapshot", "link", "pack"].includes(cmd)) {
    io.err(`unknown command ${cmd}\n${USAGE}`); return 2;
  }
  const own = ["stamp", "link", "pack", "verify-pack", "anchor", "verify-anchor", "exports"].includes(cmd);
  const which = own ? cmd : cmd === "verify" ? what : cmd === "snapshot" && what === "pull" ? "pull" : undefined;
  const used = [...Object.keys(p.flags), ...(p.witnesses.length ? ["require-witness"] : []), ...(p.signers.length ? ["signer"] : [])];
  const bad = which && ALLOWED[which] ? used.find((f) => !ALLOWED[which!].includes(f)) : undefined;
  if (bad) { io.err(`unknown option --${bad} for ${own ? which : which === "pull" ? "snapshot pull" : `verify ${which}`}\n${USAGE}`); return 2; }
  if (which === "pull") return snapshotPullCommand(p.pos.slice(2), p.flags, p.signers, io, deps);
  if (cmd === "link") return linkCommand(p.pos.slice(1), p.flags, io, deps);
  if (cmd === "pack") return packCommand(p.pos.slice(1), p.flags, io, deps);
  if (cmd === "verify-pack") return verifyPackCommand(p.pos.slice(1), p.flags, io);
  if (cmd === "anchor") return anchorCommand(p.pos.slice(1), p.flags, io, deps.fetch ? { fetch: deps.fetch as Fetcher } : {});
  if (cmd === "verify-anchor") return verifyAnchorCommand(p.pos.slice(1), p.flags, io);
  if (cmd === "exports") return exportsCommand(p.pos.slice(1), p.flags, io, deps);
  if (cmd === "stamp") return stampCommand(p.pos.slice(1), p.flags, io, deps);
  if (cmd === "verify" && what === "record") return verifyRecordCommand(p.pos.slice(2), p.flags, io, deps);
  if (cmd !== "verify" || (what !== "receipt" && what !== "dir") || !target) { io.err(USAGE); return 2; }
  if (typeof p.flags.trust !== "string") { io.err(`--trust <trust.json> is required\n${USAGE}`); return 2; }
  const json = p.flags.json === true;
  const requireAnchor = p.flags["require-anchor"] === true;

  let requireWitness: { witnesses: Witness[]; quorum: number } | undefined;
  if (p.witnesses.length > 0) {
    try {
      const ws = p.witnesses.map((k) => parseWitnessKey(k));
      const q = typeof p.flags["witness-quorum"] === "string" ? Number(p.flags["witness-quorum"]) : ws.length;
      if (!Number.isInteger(q) || q < 1 || q > ws.length) throw new Error("--witness-quorum must be a whole number from 1 to the number of --require-witness keys");
      if (new Set(ws.map((w) => w.name)).size !== ws.length) throw new Error("two --require-witness keys have the same name");
      requireWitness = { witnesses: ws, quorum: q };
    } catch (e) { io.err((e as Error).message); return 2; }
  } else if (typeof p.flags["witness-quorum"] === "string") { io.err("--witness-quorum needs at least one --require-witness"); return 2; }

  const topts: LoadTrustOptions = {};
  if (typeof p.flags["max-age"] === "string") {
    const ms = parseMaxAge(p.flags["max-age"]);
    if (ms === null) { io.err("--max-age must be a positive duration such as 90m, 24h or 7d"); return 2; }
    topts.maxAgeMs = ms;
  }
  if (typeof p.flags.snapshot === "string") {
    if (topts.maxAgeMs === undefined) { io.err("--snapshot needs --max-age (for example --max-age 24h): an undated snapshot cannot fail closed"); return 2; }
    try { topts.snapshot = readJson(p.flags.snapshot); } catch (e) { io.err(`cannot read snapshot file: ${(e as Error).message}`); return 2; }
  }
  let trust;
  try { trust = await loadTrust(readJson(p.flags.trust), topts); } catch (e) {
    io.err(e instanceof TrustError ? e.message : `cannot read trust file: ${(e as Error).message}`);
    return 2;
  }
  let anchors: Anchors | undefined;
  if (typeof p.flags.anchors === "string") {
    try { anchors = loadAnchors(readJson(p.flags.anchors)); } catch (e) { io.err(`cannot read anchors file: ${(e as Error).message}`); return 2; }
  }
  let policy: StampRules | null = null;
  if (typeof p.flags.policy === "string") {
    try {
      const j = readJson(p.flags.policy);
      policy = parseStampRules(j && typeof j === "object" && "stamp_rules" in j ? j.stamp_rules : j, "enterprise");
    } catch (e) { io.err(e instanceof StampRulesError ? `--policy: ${e.message}` : `cannot read policy file: ${(e as Error).message}`); return 2; }
  }
  if (!json) for (const w of trust.warnings) io.err(`warning: ${w}`);

  if (what === "receipt") {
    let receipt: Receipt;
    try { receipt = readJson(target); } catch (e) { io.err(`cannot read receipt: ${(e as Error).message}`); return 2; }
    let wire: Uint8Array | null = null;
    if (typeof p.flags.wire === "string") {
      try { wire = new Uint8Array(readFileSync(p.flags.wire)); } catch (e) { io.err(`cannot read wire: ${(e as Error).message}`); return 2; }
    }
    const r: ReceiptReport = { file: basename(target), ...(await verifyOne(receipt, wire, trust, { anchors, requireAnchor, requireWitness, policy })) };
    if (json) io.out(JSON.stringify({ ...r, feed_checked_at: trust.feedCheckedAt, warnings: trust.warnings }, null, 2));
    else { io.out(formatLine(r)); for (const l of anchorLines(r)) io.out(l); }
    if (r.status === "ok") return 0;
    if (r.status === "ok, wire missing") return p.flags["warn-missing-wires"] === true ? 0 : 1;
    return 1;
  }

  if (typeof p.flags.wires !== "string") { io.err(`--wires <wires-dir> is required for verify dir\n${USAGE}`); return 2; }
  let files: string[], wireFiles: string[];
  try {
    files = readdirSync(target).filter((f) => f.endsWith(".json") && statSync(join(target, f)).isFile()).sort();
    wireFiles = readdirSync(p.flags.wires).filter((f) => statSync(join(p.flags.wires as string, f)).isFile());
  } catch (e) { io.err(`cannot read folder: ${(e as Error).message}`); return 2; }
  const wires = new WireIndex(new Map(wireFiles.map((f) => [f, new Uint8Array(readFileSync(join(p.flags.wires as string, f)))])));
  const receipts = files.map((f) => {
    try { return { file: f, receipt: readJson(join(target, f)) as Receipt }; } catch { return { file: f, receipt: null }; }
  });
  const { results, summary } = await verifyFolder(receipts, wires, trust, { anchors, requireAnchor, requireWitness, policy });
  if (json) io.out(JSON.stringify({ results, summary, feed_checked_at: trust.feedCheckedAt, warnings: trust.warnings }, null, 2));
  else {
    for (const r of results) { io.out(formatLine(r)); for (const l of anchorLines(r)) io.out(l); }
    io.out(`${summary.total} receipts: ${summary.ok} ok, ${summary.wire_missing} wire missing, ${summary.wire_mismatch} wire mismatch, ${summary.failed} failed` +
      (anchors ? `, ${summary.anchored} anchored` : ""));
    if (summary.wire_missing) io.out("A receipt with its wire missing is valid, but you cannot show what was signed without the wire.");
  }
  if (summary.failed || summary.wire_mismatch) return 1;
  if (summary.wire_missing && p.flags["warn-missing-wires"] !== true) return 1;
  return 0;
}

// Run when called as a program (from source, or as the npm package's `vernot` command), not when imported by tests.
if (process.argv[1] && /(^|[\\/])vernot(\.(ts|js))?$/.test(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e); process.exit(2); });
}
