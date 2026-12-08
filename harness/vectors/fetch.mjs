#!/usr/bin/env node
// Downloads pinned public test vectors, checks their SHA-256, and writes a
// trimmed copy (only the parameter sets VERNOT uses) to harness/vectors/data.
// Usage: node harness/vectors/fetch.mjs [--update-lock]
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "data");
const lockPath = join(here, "sources.lock.json");
const update = process.argv.includes("--update-lock");

const ACVP = "https://raw.githubusercontent.com/usnistgov/ACVP-Server/c719d09ba78c58c8a2083f0967c23fafb2e088bc/gen-val/json-files";
const WP = "https://raw.githubusercontent.com/C2SP/wycheproof/c0cfeee0654850a5f407628a00381e6e685227cd/testvectors_v1";
const XW = "https://raw.githubusercontent.com/dconnolly/draft-connolly-cfrg-xwing-kem/984c2f7a93b8f8d8f8073ebb53f9f4ce50b5babd/spec/test-vectors.json";

const keepSets = new Set(["ML-DSA-44", "ML-KEM-768"]);
const acvpTrim = (j) => ({
  ...j,
  testGroups: j.testGroups.filter((g) => keepSets.has(g.parameterSet) && g.preHash !== "preHash"),
});

// prompt.json / expectedResults.json carry no parameterSet on expected groups,
// so expected groups are trimmed to the tgIds kept from the matching prompt.
const keptTgIds = {};
const promptTrim = (d) => (j) => {
  const t = acvpTrim(j);
  keptTgIds[d] = new Set(t.testGroups.map((g) => g.tgId));
  return t;
};
// keptTgIds[d] is unset when the prompt failed its checksum; keep going so every mismatch is reported.
const expectedTrim = (d) => (j) => ({ ...j, testGroups: j.testGroups.filter((g) => keptTgIds[d]?.has(g.tgId)) });

const ACVP_DIRS = ["ML-KEM-keyGen-FIPS203", "ML-KEM-encapDecap-FIPS203", "ML-DSA-keyGen-FIPS204", "ML-DSA-sigGen-FIPS204", "ML-DSA-sigVer-FIPS204"];
// WebCrypto algorithms (answered in workerd, see harness/acvp-client/webcrypto.ts),
// trimmed to what VERNOT registers. LDT (multi-GB messages) is not registered.
const WC_KEEP = {
  "SHA2-256-1.0": (g) => g.testType !== "LDT",
  "SHA2-384-1.0": (g) => g.testType !== "LDT",
  "SHA2-512-1.0": (g) => g.testType !== "LDT",
  "HMAC-SHA2-256-2.0": () => true,
  "EDDSA-KeyGen-1.0": (g) => g.curve === "ED-25519",
  "EDDSA-SigGen-1.0": (g) => g.curve === "ED-25519" && !g.preHash,
  "EDDSA-SigVer-1.0": (g) => g.curve === "ED-25519" && !g.preHash,
  "ECDSA-KeyGen-FIPS186-5": (g) => ["P-256", "P-384", "P-521"].includes(g.curve),
  "ECDSA-SigGen-FIPS186-5": (g) => ecPair(g) && !g.conformance,
  "ECDSA-SigVer-FIPS186-5": (g) => ecPair(g) && !g.conformance,
  "ACVP-AES-GCM-1.0": (g) => g.ivLen === 96 && g.tagLen === 128 && g.ivGen === "external",
};
const ecPair = (g) => ({ "P-256": "SHA2-256", "P-384": "SHA2-384", "P-521": "SHA2-512" })[g.curve] === g.hashAlg;
// SHA AFT sets are large; keep byte-aligned messages (VERNOT registers bytes
// only) and at most 128 per group.
const keptTcIds = {};
const wcPrompt = (d) => (j) => {
  const groups = j.testGroups.filter(WC_KEEP[d]).map((g) =>
    d.startsWith("SHA2-") && g.testType === "AFT"
      ? { ...g, tests: g.tests.filter((t) => Number(t.len) % 8 === 0).slice(0, 128) }
      : g);
  keptTgIds[d] = new Set(groups.map((g) => g.tgId));
  keptTcIds[d] = new Set(groups.flatMap((g) => g.tests.map((t) => t.tcId)));
  return { ...j, testGroups: groups };
};
const wcExpected = (d) => (j) => ({
  ...j,
  testGroups: j.testGroups.filter((g) => keptTgIds[d]?.has(g.tgId))
    .map((g) => ({ ...g, tests: g.tests.filter((t) => keptTcIds[d]?.has(t.tcId)) })),
});

const sources = [
  ...Object.keys(WC_KEEP).flatMap((d) => [
    { name: `acvp/${d}.prompt.json`, url: `${ACVP}/${d}/prompt.json`, trim: wcPrompt(d) },
    { name: `acvp/${d}.expected.json`, url: `${ACVP}/${d}/expectedResults.json`, trim: wcExpected(d) },
  ]),
  ...ACVP_DIRS.flatMap((d) => [
    { name: `acvp/${d}.json`, url: `${ACVP}/${d}/internalProjection.json`, trim: acvpTrim },
    { name: `acvp/${d}.prompt.json`, url: `${ACVP}/${d}/prompt.json`, trim: promptTrim(d) },
    { name: `acvp/${d}.expected.json`, url: `${ACVP}/${d}/expectedResults.json`, trim: expectedTrim(d) },
  ]),
  ...["mlkem_768_test", "mlkem_768_encaps_test", "mlkem_768_keygen_seed_test", "mldsa_44_verify_test",
    "mldsa_44_sign_seed_test", "mldsa_44_sign_noseed_test", "x25519_test", "aes_gcm_test", "hkdf_sha256_test", "ed25519_test"]
    .map((f) => ({ name: `wycheproof/${f}.json`, url: `${WP}/${f}.json` })),
  { name: "xwing/test-vectors.json", url: XW },
];

const lock = existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, "utf8")) : {};
let bad = 0;
for (const s of sources) {
  const res = await fetch(s.url);
  if (!res.ok) throw new Error(`${s.url}: HTTP ${res.status}`);
  const raw = Buffer.from(await res.arrayBuffer());
  const sha = createHash("sha256").update(raw).digest("hex");
  if (update) lock[s.name] = { url: s.url, sha256: sha };
  else if (lock[s.name]?.sha256 !== sha) { console.error(`CHECKSUM MISMATCH ${s.name}`); bad++; continue; }
  const j = JSON.parse(raw.toString("utf8"));
  const p = join(out, s.name);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(s.trim ? s.trim(j) : j));
  console.log(`ok ${s.name} (${sha.slice(0, 12)})`);
}
if (update) writeFileSync(lockPath, JSON.stringify(lock, null, 2) + "\n");
if (bad) process.exit(1);
