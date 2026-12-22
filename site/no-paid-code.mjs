// Stops a site build if a script it is about to publish contains code from the paid, closed source gateway modules.
// Bundlers rename variables but keep messages, so the check looks for the modules' own string messages.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../../src/vernot/", import.meta.url));
const PAID = ["firewall", "guard", "control", "undo", "pro"];
const walk = d => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? (n === "__tests__" ? [] : walk(p)) : [p]; });
const uncomment = s => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
/** Readable pieces of string and template literals: at least 24 characters with a space in them. */
const phrases = s => [...uncomment(s).matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)].flatMap(m => (m[1] ?? m[2] ?? m[3]).split(/\$\{[^}]*\}|\\.|["'`]/)).map(t => t.trim()).filter(t => t.length >= 24 && / /.test(t) && !/[\n;=<>{}]/.test(t));
/** Example rules in the customer's own rule language. The dashboard shows them as samples, so they do not mark paid code. */
const EXAMPLE = /^(Allow|Never allow|Hold|Treat|Limit each session|Read \w+ for|Mark sessions|Freeze a session|Approvals expire|Let agent|for approval in)\b/;

export function paidPhrases() {
  if (!existsSync(join(SRC, "firewall"))) return new Set(); // the open repository does not have these modules, so it cannot leak them
  const files = walk(SRC).filter(f => f.endsWith(".ts")), paid = f => PAID.includes(relative(SRC, f).split(/[\\/]/)[0]);
  const bundle = s => /^.{3000}/m.test(s); // a generated file (a page with the crypto library packed in) says nothing about whose code it is
  const open = files.filter(f => !paid(f)).map(f => readFileSync(f, "utf8")).join("\n");
  return new Set(files.filter(paid).map(f => readFileSync(f, "utf8")).filter(s => !bundle(s)).flatMap(phrases).filter(t => !EXAMPLE.test(t) && !open.includes(t)));
}

/** Scripts and source maps in `dir` that carry several messages from the paid modules (a page may repeat a label or two). */
export function paidCodeIn(dir, list = paidPhrases()) {
  return walk(dir).filter(f => /\.(js|mjs|cjs|map|wasm|ts)$/.test(f)).map(f => { const s = readFileSync(f, "utf8"); return { file: relative(dir, f), hits: [...list].filter(t => s.includes(t)) }; }).filter(r => r.hits.length > 4);
}

/** Call at the end of a build. Throws, so nothing is deployed. */
export function assertNoPaidCode(dir) {
  const bad = paidCodeIn(dir); if (!bad.length) return;
  throw new Error("Paid gateway code must not be published. Found in:\n" + bad.map(b => `  ${b.file}: ${b.hits.length} messages, e.g. "${b.hits[0]}"`).join("\n"));
}
