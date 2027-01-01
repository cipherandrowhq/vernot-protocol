// Bundles checker/core.ts into assets/checker.js, and the receipt viewer (viewer-entry.ts) into
// assets/viewer.js, with the VERNOT library (no runtime dependencies).
// VERNOT_SRC points at the library's src/ in a checkout with its npm deps (and esbuild) installed:
//   VERNOT_SRC=/path/to/vernot-protocol/src node checker/build.mjs
// --check builds to temp files and exits 1 if a shipped bundle differs (the banner line aside),
// so a library change that was not rebuilt into the page is caught.
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(process.env.VERNOT_SRC ?? join(HERE, "../../src"));
const { build } = createRequire(join(SRC, "../package.json"))("esbuild");
let rev = "unknown";
try { rev = execSync("git rev-parse --short HEAD", { cwd: SRC }).toString().trim(); } catch {}
const CHECK = process.argv.includes("--check");
// [entry, shipped file, global name, banner]
const BUNDLES = [
  ["core.ts", "checker.js", "VernotChecker", "VERNOT checker"],
  ["viewer-entry.ts", "viewer.js", "VernotViewer", "VERNOT receipt viewer"],
  ["testevent-entry.ts", "testevent.js", "VernotTestEvent", "VERNOT dashboard test event"],
  // Checks a proof package zip on verify.html, in a worker.
  ["packcheck-entry.ts", "pack-check.js", "VernotPackCheck", "VERNOT proof package checker"],
  // The receipt link page (Cloud) stays in the private source until it ships; the open repo has no link-entry.ts.
  ...(existsSync(join(HERE, "link-entry.ts")) ? [["link-entry.ts", "receipt-link.js", "VernotLink", "VERNOT receipt link"]] : []),
  // The dashboard's Partner access signer is VERNOT Cloud: the open repo has no access-entry.ts either.
  ...(existsSync(join(HERE, "access-entry.ts")) ? [["access-entry.ts", "partner-access.js", "VernotAccess", "VERNOT Cloud Partner access signer"]] : []),
  // What the dashboard's Approvals page shares with a coding agent's guard: VERNOT Cloud too.
  ...(existsSync(join(HERE, "guard-entry.ts")) ? [["guard-entry.ts", "agent-guard.js", "VernotGuardCore", "VERNOT Cloud agent guard"]] : []),
  // The dashboard's proof package builder (a worker): VERNOT Cloud too. `vernot pack` does the same in the open repo.
  ...(existsSync(join(HERE, "pack-entry.ts")) ? [["pack-entry.ts", "proof-package.js", "VernotPack", "VERNOT Cloud proof package builder"]] : []),
  // The readable report, the page and its worker in one file: VERNOT Cloud.
  ...(existsSync(join(HERE, "report-entry.ts")) ? [["report-entry.ts", "report.js", "VernotReport", "VERNOT Cloud readable report"]] : []),
  // One job between two companies, for /job/ and the dashboard: VERNOT Cloud.
  ...(existsSync(join(HERE, "job-entry.ts")) ? [["job-entry.ts", "job.js", "VernotJob", "VERNOT Cloud job page"]] : []),
  // Answering an agreement with no account, and sending one from the dashboard: VERNOT Cloud.
  ...(existsSync(join(HERE, "agree-entry.ts")) ? [["agree-entry.ts", "agree.js", "VernotAgree", "VERNOT Cloud agreements"]] : []),
  // The gateway limit that matches a signed agreement, for the dashboard: VERNOT Cloud.
  ...(existsSync(join(HERE, "deal-entry.ts")) ? [["deal-entry.ts", "gateway-deal.js", "VernotDeal", "VERNOT Cloud agreement limits"]] : []),
  // Opens a page signed with the Chrome extension: the page is VERNOT Cloud, the code that checks is the extension's.
  ...(existsSync(join(HERE, "page-entry.ts")) ? [["page-entry.ts", "page-copy.js", "VernotPage", "VERNOT signed page check"]] : []),
];
// Agreements builds its step list when it loads, so a page that never uses it would carry it too, unannounced.
const unusedOut = {
  name: "leave-out-unused-agreements",
  setup: (b) => b.onResolve({ filter: /\/(job|agreement)\w*$/ }, async (a) => {
    if (a.pluginData === "seen") return;
    const r = await b.resolve(a.path, { importer: a.importer, resolveDir: a.resolveDir, kind: a.kind, pluginData: "seen" });
    return r.errors.length || !resolve(r.path).startsWith(join(SRC, "vernot")) ? r : { ...r, sideEffects: false };
  }),
};
const tmp = CHECK ? mkdtempSync(join(tmpdir(), "vernot-checker-")) : null;
let stale = 0;
for (const [entry, file, globalName, what] of BUNDLES) {
  const SHIPPED = join(HERE, "../assets", file);
  const OUT = CHECK ? join(tmp, file) : SHIPPED;
  await build({
    entryPoints: [join(HERE, entry)],
    bundle: true, format: "iife", globalName, target: "es2022", minify: true,
    alias: { vernot: join(SRC, "vernot"), "@vernotprotocol/sdk": join(SRC, "vernot/index.ts") },
    nodePaths: [join(SRC, "../node_modules")],
    outfile: OUT,
    plugins: /^(job|agree)-/.test(entry) ? [] : [unusedOut],
    banner: { js: `/* ${what}. Built from the VERNOT library at ${rev}. Verifies in the browser; messages are not uploaded. */` },
    logLevel: CHECK ? "warning" : "info",
  });
  if (CHECK) {
    const body = (f) => readFileSync(f, "utf8").replace(/^\/\*[^\n]*\*\/\n/, "");
    if (body(OUT) !== body(SHIPPED)) { console.error(`${file} is out of date with the library: run node site/vernot/checker/build.mjs`); stale++; }
    else console.log(`${file} matches the library`);
  }
}
if (stale) process.exit(1);
