// Audit round 3, retest 5 (R3V-02): rekorEntriesForKey reads at most 500 index uuids and silently skips
// entries it could not fetch, so the split-view audit can pass on a partial list. After about 21 days of
// hourly anchors the cap is reached by honest use; junk entries under the key (ignored by the audit when
// they fail verifyRekorEntry) can push a fork entry out sooner.
// Secure behaviour asserted: an incomplete listing is refused, never returned as complete. Fails on 12e5a48.
import { describe, expect, it } from "vitest";
import RV from "../../../test-vectors/anchor/rekor.json";
import { importAnchorKey, rekorEntriesForKey, type RekorEntry } from "../receipts/rekor";

const rv = RV as unknown as { pkcs8: string; index: RekorEntry[] };
const json = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status, headers: { "Content-Type": "application/json" } });
const entryAnswer = (uuid: string) => {
  const e = rv.index[0];
  return { [uuid]: { body: e.body, integratedTime: e.integratedTime, logID: e.logID, logIndex: e.logIndex, verification: { signedEntryTimestamp: e.signedEntryTimestamp } } };
};
const uuid = (i: number) => i.toString(16).padStart(80, "0");

async function listing(uuids: string[], failing = new Set<string>()): Promise<number | "refused"> {
  const key = await importAnchorKey(rv.pkcs8);
  const fetch = async (u: string) => {
    if (u.endsWith("/api/v1/index/retrieve")) return json(uuids);
    const id = u.split("/").pop()!;
    return failing.has(id) ? json({ code: 503 }, 503) : json(entryAnswer(id));
  };
  return rekorEntriesForKey(key.spki, { base: "https://rekor.test", fetch }).then((r) => r.length, () => "refused" as const);
}

describe("R3V-02: incomplete Rekor listings pass as complete (audit3v-2)", () => {
  it("does not drop index entries past 500 without saying so", async () => {
    const uuids = Array.from({ length: 501 }, (_, i) => uuid(i));
    // Today: 500. The 501st entry (it could be the fork anchor) is never fetched or audited.
    expect([501, "refused"]).toContain(await listing(uuids));
  });

  it("does not skip an entry whose fetch failed", async () => {
    const uuids = [uuid(1), uuid(2), uuid(3)];
    // Today: 2. The entry that failed to load is left out and the audit sees a clean list.
    expect(await listing(uuids, new Set([uuid(2)]))).toBe("refused");
  });
});
