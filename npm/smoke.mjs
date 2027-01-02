#!/usr/bin/env node
// Packs npm/, installs the tarball into an empty project and runs the quickstart flow
// against the installed copy, so a broken export map, missing file or bad bundle fails
// here and not on a user's machine. Also type-checks a NodeNext consumer.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

const packed = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", tmpdir()], here))[0];
const files = packed.files.map((f) => f.path).sort();
console.log(`packed ${packed.filename}: ${files.length} files, ${packed.size} bytes`);
for (const need of ["dist/index.js", "dist/index.d.ts", "dist/vernot.js", "LICENSE", "NOTICE", "PATENTS.md", "README.md", "package.json"]) {
  if (!files.includes(need)) throw new Error(`tarball is missing ${need}`);
}
const stray = files.filter((f) => !/^(dist\/|LICENSE$|NOTICE$|PATENTS\.md$|README\.md$|package\.json$)/.test(f));
if (stray.length) throw new Error(`tarball has files that should not ship: ${stray.join(", ")}`);

const app = mkdtempSync(join(tmpdir(), "vernot-smoke-"));
writeFileSync(join(app, "package.json"), JSON.stringify({ name: "smoke", private: true, type: "module" }));
run("npm", ["install", "--no-audit", "--no-fund", join(tmpdir(), packed.filename)], app);
run("npm", ["install", "--no-audit", "--no-fund", "typescript@" + JSON.parse(readFileSync(join(root, "package.json"), "utf8")).devDependencies.typescript, "@types/node@22"], app);

const body = `
import { createIdentity, publicRecord, vernot, freshId } from "${pkg.name}";
const buyer = await createIdentity();
const seller = await createIdentity();
const peers = [publicRecord(buyer, "buyer-bot", "acme"), publicRecord(seller, "seller-bot", "globex")];
const buyerSide = vernot({ identity: buyer, peers });
const sellerSide = vernot({ identity: seller, peers });
const order = {
  id: freshId("ord"), type: "task_request", content: "Order 40 units of SKU 1182 at $12.50",
  confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "",
};
const envelope = await buyerSide.sign(order, seller.keyId);
const first = await sellerSide.verify(envelope, { from: buyer.keyId });
const again = await sellerSide.verify(envelope, { from: buyer.keyId });
if (!first.verified || again.verified) throw new Error("smoke: sign, verify or replay gave the wrong answer");
console.log("smoke: signed, verified, replay refused");
`;
writeFileSync(join(app, "smoke.mts"), body);
writeFileSync(join(app, "tsconfig.json"), JSON.stringify({
  compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", target: "ES2022", strict: true, noEmit: true, types: ["node"], skipLibCheck: false },
  include: ["smoke.mts"],
}));
run("npx", ["tsc", "-p", "."], app);
console.log("smoke: NodeNext type-check passed");
writeFileSync(join(app, "smoke.mjs"), body);
process.stdout.write(run("node", ["smoke.mjs"], app));

// The `vernot` command, as the docs run it: from the installed package, by name.
const cli = (...args) => run("npx", ["--no-install", "vernot", ...args], app);
const help = cli("--help");
for (const c of ["pack", "verify-pack", "anchor", "verify-anchor", "exports"]) {
  if (!help.includes(`vernot ${c} `)) throw new Error(`smoke: vernot --help does not list ${c}`);
}
writeFileSync(join(app, "report.txt"), "smoke");
cli("stamp", "report.txt", "--no-stamp", "--identity", "smoke-identity.json", "--out", "report.bundle.json");
if (JSON.parse(readFileSync(join(app, "report.bundle.json"), "utf8")) === null) throw new Error("smoke: vernot stamp wrote nothing");
console.log("smoke: the vernot command runs from the installed package");

// Browser bundle: the SDK must bundle for the web with no Node built-ins.
writeFileSync(join(app, "browser.mjs"), `import * as sdk from "${pkg.name}";\nconsole.log(Object.keys(sdk).length);\n`);
run(join(root, "node_modules", ".bin", "esbuild"), ["browser.mjs", "--bundle", "--platform=browser", "--format=esm", "--outfile=browser.out.js", "--log-level=error"], app);
console.log("smoke: browser bundle built");

// Every SDK function the public docs name must ship in the package.
// Option and field names the docs mention in backticks; not exports. withCall and vernotTool are
// @vernotprotocol/twilio exports (named in PARITY.md), not the SDK's.
const notSdk = new Set(["keyId", "externalMu", "checkWagCaller", "unanchored", "createIdentityFile", "checkDelegation", "secretKey", "withCall", "vernotTool", "perCall", "runName", "stopCheck", "blockIfUnsure", "askedBy", "grantStatus"]);
const sdk = await import(join(app, "node_modules", pkg.name, "dist", "index.js"));
const missing = [];
for (const doc of ["README.md", "npm/README.md", "kit/vernot-py/PARITY.md", "kit/vernot-gateway/README.md", "kit/vernot-webhooks/SPEC.md"]) {
  let text;
  try { text = readFileSync(join(root, doc), "utf8"); } catch { continue; }
  for (const [, name] of text.matchAll(/`([a-z][a-z0-9]*[A-Z][A-Za-z0-9]*)(?:\([^`]*\))?`/g)) {
    if (!notSdk.has(name) && !(name in sdk)) missing.push(`${doc}: ${name}`);
  }
}
if (missing.length) throw new Error(`docs name SDK functions the package does not export:\n${[...new Set(missing)].join("\n")}`);
console.log("smoke: every SDK function the docs name is exported");

// Every example in examples/ runs against the installed package, with its ../src/vernot/* imports
// pointed at the package: an example that needs something the SDK does not export fails here.
const { readdirSync } = await import("node:fs");
const tsx = join(root, "node_modules", ".bin", "tsx");
for (const f of readdirSync(join(root, "examples")).filter((n) => n.endsWith(".ts")).sort()) {
  const src = readFileSync(join(root, "examples", f), "utf8").replace(/from "\.\.\/src\/vernot\/[^"]+"/g, `from "${pkg.name}"`);
  if (/from "\.\.?\//.test(src)) throw new Error(`examples/${f} imports a local file the package cannot replace`);
  writeFileSync(join(app, "ex-" + f.replace(/\.ts$/, ".mts")), src);
  run(tsx, ["ex-" + f.replace(/\.ts$/, ".mts")], app);
  console.log(`smoke: examples/${f} runs on the package`);
}
