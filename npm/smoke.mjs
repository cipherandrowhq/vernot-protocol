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
for (const need of ["dist/index.js", "dist/index.d.ts", "LICENSE", "NOTICE", "PATENTS.md", "README.md", "package.json"]) {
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
const first = await sellerSide.verify(envelope);
const again = await sellerSide.verify(envelope);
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
