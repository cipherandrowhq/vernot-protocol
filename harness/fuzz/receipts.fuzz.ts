// Property and fuzz tests for receipt parsing and verification: the Vernot-Receipt header,
// Merkle inclusion and consistency proofs, signed checkpoints and blind stamp requests.
// Deterministic by default; FUZZ_SEED and FUZZ_RUNS override (see vernot.fuzz.ts).
import { describe, it, expect, beforeAll } from "vitest";
import fc from "fast-check";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { formatReceiptHeader, parseReceiptHeader, MAX_RECEIPT_ITEMS, type ReceiptPointer } from "../../src/vernot/receipts/receiptHeader";
import { MerkleTree, MemoryNodeStore, leafHash, verifyInclusion, verifyConsistency } from "../../src/vernot/receipts/merkle";
import { signCheckpoint, verifyCheckpoint, checkpointBody, type Checkpoint } from "../../src/vernot/receipts/checkpoint";
import { parseBlindRequest, blindSignatureFault, BLIND_REQUEST, BLIND_REQUEST_SIZE } from "../../src/vernot/receipts/blind";

const seed = Number(process.env.FUZZ_SEED ?? 20261210);
const runs = Number(process.env.FUZZ_RUNS ?? 0);
const opts = (dflt: number) => ({ seed, numRuns: runs || dflt });

/** Rejection must be a plain Error: a TypeError or RangeError means unchecked input reached code. */
function expectCleanFailure(f: () => unknown) {
  try { f(); } catch (e) {
    expect(e).toBeInstanceOf(Error);
    expect(e, String((e as Error).message)).not.toBeInstanceOf(TypeError);
    expect(e, String((e as Error).message)).not.toBeInstanceOf(RangeError);
  }
}

const hex64 = fc.uint8Array({ minLength: 32, maxLength: 32 })
  .map((b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join(""));
const pointerArb: fc.Arbitrary<ReceiptPointer> = fc.record({
  message_sha256: hex64,
  log_id: hex64,
  log_index: fc.oneof(fc.nat(1000), fc.integer({ min: 0, max: 999_999_999_999_999 })),
  blind: fc.boolean(),
}).map(({ blind, ...p }) => (blind ? { ...p, blind: true as const } : p));

/** A string edit: replace, insert or delete one character. */
const edit = (s: string) => fc.record({
  k: fc.constantFrom("replace", "insert", "delete"),
  i: fc.nat(Math.max(0, s.length - 1)),
  c: fc.oneof(fc.constantFrom('"', ";", ",", "=", " ", "\t", "\\", "-", "0", "a", "A", "?", "(", "\n", "é"), fc.string({ minLength: 1, maxLength: 1, unit: "binary" })),
}).map(({ k, i, c }) => k === "replace" ? s.slice(0, i) + c + s.slice(i + 1)
  : k === "insert" ? s.slice(0, i) + c + s.slice(i) : s.slice(0, i) + s.slice(i + 1));

function validPointer(p: ReceiptPointer) {
  expect(p.message_sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(p.log_id).toMatch(/^[0-9a-f]{64}$/);
  expect(Number.isSafeInteger(p.log_index) && p.log_index >= 0).toBe(true);
  expect(p.blind === undefined || p.blind === true).toBe(true);
}

describe("Vernot-Receipt header (spec 10.4.2)", () => {
  it("parse(format(items)) returns the items, and formatting again gives the same text", () => {
    fc.assert(fc.property(fc.array(pointerArb, { minLength: 1, maxLength: MAX_RECEIPT_ITEMS }), (items) => {
      const text = formatReceiptHeader(items);
      const back = parseReceiptHeader(text);
      expect(back).toEqual(items);
      expect(formatReceiptHeader(back)).toBe(text);
    }), opts(500));
  });

  it("header lines joined by fetch (\", \") parse as one list", () => {
    fc.assert(fc.property(fc.array(pointerArb, { minLength: 2, maxLength: MAX_RECEIPT_ITEMS }), fc.nat(), (items, cut) => {
      const k = 1 + (cut % (items.length - 1));
      const joined = `${formatReceiptHeader(items.slice(0, k))}, ${formatReceiptHeader(items.slice(k))}`;
      expect(parseReceiptHeader(joined)).toEqual(items);
    }), opts(300));
  });

  it("arbitrary text is refused with a plain Error, or parses to valid pointers only", () => {
    const text = fc.oneof(fc.string({ maxLength: 300 }), fc.string({ unit: "binary", maxLength: 300 }),
      fc.array(fc.constantFrom('"', ";", ",", "=", " ", "log", "index", "blind", "?1", "?0", "-1", "1", "a".repeat(64), "f"), { maxLength: 40 }).map((a) => a.join("")));
    fc.assert(fc.property(text, (s) => {
      expectCleanFailure(() => parseReceiptHeader(s).forEach(validPointer));
    }), opts(5000));
  });

  it("one edit to a valid header is refused, or still yields only valid pointers", () => {
    fc.assert(fc.property(fc.array(pointerArb, { minLength: 1, maxLength: 4 }).chain((items) => {
      const s = formatReceiptHeader(items);
      return edit(s).map((e) => ({ items, e }));
    }), ({ e }) => {
      expectCleanFailure(() => parseReceiptHeader(e).forEach(validPointer));
    }), opts(3000));
  });

  it("refuses more than 16 items and values over 4096 bytes", () => {
    fc.assert(fc.property(fc.array(pointerArb, { minLength: MAX_RECEIPT_ITEMS + 1, maxLength: 24 }), (items) => {
      const text = items.map((p) => formatReceiptHeader([p])).join(", ");
      expect(() => parseReceiptHeader(text)).toThrow(/more than 16 items|too long/);
      expect(() => formatReceiptHeader(items)).toThrow(/1 to 16 items/);
    }), opts(100));
    expect(() => parseReceiptHeader(" ".repeat(4097))).toThrow(/too long/);
  });
});

/** A tree of `n` leaves built from a seed, with each leaf's hash. */
function buildTree(n: number, salt: number) {
  const tree = new MerkleTree(new MemoryNodeStore());
  const leaves: Uint8Array[] = [];
  for (let i = 0; i < n; i++) {
    const h = leafHash(new TextEncoder().encode(`leaf ${salt} ${i}`));
    leaves.push(h);
    tree.appendLeafHash(h);
  }
  return { tree, leaves };
}
const flip = (b: Uint8Array, bit: number) => { const o = b.slice(); o[(bit >> 3) % o.length] ^= 1 << (bit & 7); return o; };

describe("Merkle proofs (RFC 9162 2.1.3 and 2.1.4)", () => {
  const sizeAndIndex = fc.integer({ min: 1, max: 300 }).chain((n) => fc.record({ n: fc.constant(n), i: fc.nat(n - 1), salt: fc.nat() }));

  it("every leaf's inclusion proof verifies against the root", () => {
    fc.assert(fc.property(sizeAndIndex, ({ n, i, salt }) => {
      const { tree, leaves } = buildTree(n, salt);
      expect(verifyInclusion(leaves[i], i, n, tree.inclusionProof(i), tree.root())).toBe(true);
    }), opts(400));
  });

  it("an altered leaf, index, proof or root never verifies", () => {
    const tamper = fc.oneof(
      fc.record({ k: fc.constant("leaf" as const), bit: fc.nat(255) }),
      fc.record({ k: fc.constant("root" as const), bit: fc.nat(255) }),
      fc.record({ k: fc.constant("index" as const), d: fc.integer({ min: -3, max: 3 }).filter((d) => d !== 0) }),
      fc.record({ k: fc.constant("proofBit" as const), j: fc.nat(), bit: fc.nat(255) }),
      fc.record({ k: fc.constant("proofDrop" as const), j: fc.nat() }),
      fc.record({ k: fc.constant("proofAdd" as const), extra: fc.uint8Array({ minLength: 32, maxLength: 32 }), j: fc.nat() }),
      fc.record({ k: fc.constant("proofShort" as const), j: fc.nat() }),
    );
    fc.assert(fc.property(sizeAndIndex, tamper, ({ n, i, salt }, t) => {
      const { tree, leaves } = buildTree(n, salt);
      const proof = tree.inclusionProof(i);
      let leaf = leaves[i], idx = i, root = tree.root(), p = proof.map((x) => x.slice());
      switch (t.k) {
        case "leaf": leaf = flip(leaf, t.bit); break;
        case "root": root = flip(root, t.bit); break;
        case "index": idx = i + t.d; break;
        case "proofBit": if (!p.length) return; p[t.j % p.length] = flip(p[t.j % p.length], t.bit); break;
        case "proofDrop": if (!p.length) return; p.splice(t.j % p.length, 1); break;
        case "proofAdd": p.splice(t.j % (p.length + 1), 0, t.extra); break;
        case "proofShort": if (!p.length) return; p[t.j % p.length] = p[t.j % p.length].slice(0, 31); break;
      }
      // Tree size is not tested here: RFC 9162 lets some proofs verify for nearby sizes against the same
      // root, which is why a checkpoint signs the size together with the root.
      expect(verifyInclusion(leaf, idx, n, p, root)).toBe(false);
    }), opts(1500));
  });

  it("consistency proofs verify between any two sizes, and the old root is the prefix root", () => {
    const pair = fc.integer({ min: 1, max: 300 }).chain((n) => fc.record({ n: fc.constant(n), m: fc.integer({ min: 0, max: n }), salt: fc.nat() }));
    fc.assert(fc.property(pair, ({ n, m, salt }) => {
      const { tree } = buildTree(n, salt);
      const { tree: prefix } = buildTree(m, salt);
      expect(tree.root(m)).toEqual(prefix.root());
      expect(verifyConsistency(m, n, prefix.root(), tree.root(), tree.consistencyProof(m, n))).toBe(true);
    }), opts(300));
  });

  it("a consistency proof never verifies a forked or rewritten history", () => {
    const pair = fc.integer({ min: 2, max: 200 }).chain((n) => fc.record({ n: fc.constant(n), m: fc.integer({ min: 1, max: n - 1 }), salt: fc.nat(), bit: fc.nat(255), j: fc.nat(), which: fc.constantFrom("old", "new", "proof", "fork") }));
    fc.assert(fc.property(pair, ({ n, m, salt, bit, j, which }) => {
      const { tree } = buildTree(n, salt);
      let oldRoot = tree.root(m), newRoot = tree.root(), proof = tree.consistencyProof(m, n);
      if (which === "old") oldRoot = flip(oldRoot, bit);
      if (which === "new") newRoot = flip(newRoot, bit);
      if (which === "proof") { if (!proof.length) return; proof = proof.map((x) => x.slice()); proof[j % proof.length] = flip(proof[j % proof.length], bit); }
      if (which === "fork") {
        // Same size, one earlier leaf rewritten: the new tree must not extend the old one.
        const forked = new MerkleTree(new MemoryNodeStore());
        const k = j % m;
        for (let i = 0; i < n; i++) forked.appendLeafHash(i === k ? leafHash(new TextEncoder().encode("forged")) : tree.leafHashAt(i));
        newRoot = forked.root(); proof = forked.consistencyProof(m, n);
      }
      expect(verifyConsistency(m, n, oldRoot, newRoot, proof)).toBe(false);
    }), opts(800));
  });

  it("verifiers return false, never throw, on arbitrary numbers and proof shapes", () => {
    const num = fc.oneof(fc.integer({ min: -5, max: 1000 }), fc.constantFrom(NaN, Infinity, -Infinity, 0.5, 2 ** 53, -0));
    const proof = fc.array(fc.uint8Array({ maxLength: 40 }), { maxLength: 70 });
    const h = fc.uint8Array({ maxLength: 33 });
    fc.assert(fc.property(h, num, num, proof, h, (leaf, i, n, p, root) => {
      expect(typeof verifyInclusion(leaf, i, n, p, root)).toBe("boolean");
      expect(typeof verifyConsistency(i, n, leaf, root, p)).toBe("boolean");
    }), opts(3000));
  });
});

describe("signed checkpoints (C2SP signed note, ML-DSA-44)", () => {
  let pk: Uint8Array, sk: Uint8Array, otherPk: Uint8Array;
  beforeAll(() => {
    const k = ml_dsa44.keygen(new Uint8Array(32).fill(7));
    pk = k.publicKey; sk = k.secretKey;
    otherPk = ml_dsa44.keygen(new Uint8Array(32).fill(8)).publicKey;
  });
  const cpArb: fc.Arbitrary<Checkpoint> = fc.record({
    origin: fc.stringMatching(/^[a-z0-9.\-/]{1,40}$/),
    size: fc.oneof(fc.nat(10_000), fc.constant(Number.MAX_SAFE_INTEGER)),
    root: fc.uint8Array({ minLength: 32, maxLength: 32 }),
    time: fc.date({ min: new Date("2000-01-01T00:00:00Z"), max: new Date("2099-12-31T23:59:59Z"), noInvalidDate: true }).map((d) => d.toISOString()),
  });

  it("sign then verify returns the same checkpoint, only for the right key and origin", () => {
    fc.assert(fc.property(cpArb, (cp) => {
      const note = signCheckpoint(cp, sk, pk);
      expect(verifyCheckpoint(note, pk, cp.origin)).toEqual(cp);
      expect(verifyCheckpoint(note, otherPk, cp.origin)).toBeNull();
      expect(verifyCheckpoint(note, pk, cp.origin + "x")).toBeNull();
    }), opts(60));
  });

  it("one edit anywhere in a signed note never yields a different checkpoint", () => {
    const cp: Checkpoint = { origin: "log.example/vernot", size: 4242, root: new Uint8Array(32).fill(9), time: "2026-12-10T08:00:00.000Z" };
    let note = "";
    fc.assert(fc.property(fc.constant(0).chain(() => { note ||= signCheckpoint(cp, sk, pk); return edit(note); }), (mut) => {
      if (mut === note) return;
      let got: Checkpoint | null = null;
      expectCleanFailure(() => { got = verifyCheckpoint(mut, pk, cp.origin); });
      // An edit may only be accepted if it left the signed body as it was (none can, today).
      if (got) expect(checkpointBody(got)).toBe(checkpointBody(cp));
    }), opts(1500));
  });

  it("arbitrary text never throws and never verifies", () => {
    fc.assert(fc.property(fc.string({ maxLength: 4000 }), fc.stringMatching(/^[a-z]{1,8}$/), (s, origin) => {
      let got: unknown = "unset";
      expectCleanFailure(() => { got = verifyCheckpoint(s, pk, origin); });
      expect(got === "unset" || got === null).toBe(true);
    }), opts(2000));
  });
});

describe("blind stamp requests (spec 10.4.1)", () => {
  it("parseBlindRequest refuses anything but an exact 0xb1 request with a plain Error", () => {
    const bytes = fc.oneof(fc.uint8Array({ maxLength: BLIND_REQUEST_SIZE + 8 }),
      fc.tuple(fc.nat(255), fc.uint8Array({ minLength: BLIND_REQUEST_SIZE - 2, maxLength: BLIND_REQUEST_SIZE - 2 }))
        .map(([v, rest]) => Uint8Array.of(BLIND_REQUEST, v, ...rest)));
    fc.assert(fc.property(bytes, (b) => {
      expectCleanFailure(() => {
        const p = parseBlindRequest(b);
        expect(b.length).toBe(BLIND_REQUEST_SIZE);
        expect(p.keyId).toMatch(/^[0-9a-f]{64}$/);
      });
    }), opts(3000));
  });

  it("a random well formed request never passes the signature check", () => {
    const k = ml_dsa44.keygen(new Uint8Array(32).fill(3));
    fc.assert(fc.property(fc.uint8Array({ minLength: BLIND_REQUEST_SIZE - 1, maxLength: BLIND_REQUEST_SIZE - 1 }), (rest) => {
      let parts: ReturnType<typeof parseBlindRequest>;
      try { parts = parseBlindRequest(Uint8Array.of(BLIND_REQUEST, ...rest)); } catch { return; }
      expect(blindSignatureFault(parts, k.publicKey)).not.toBeNull();
    }), opts(300));
  });
});
