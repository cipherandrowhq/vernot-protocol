// node --test site/vernot/test/scheduled-posts.nodetest.mjs
// Posts in posts-scheduled.mjs stay out of the site until their date, and link only to what is out by then.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDue, today } from "../lib/due.mjs";

const file = new URL("../content/posts-scheduled.mjs", import.meta.url);
const skip = !existsSync(file);
const { SCHEDULED_POSTS = [] } = skip ? {} : await import(file);
const slugsOn = day => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e",
  `const { POSTS } = await import(${JSON.stringify(new URL("../content/posts.mjs", import.meta.url).href)}); console.log(JSON.stringify(POSTS.map(p => p.slug)));`],
  { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, POSTS_ASOF: day }, encoding: "utf8" }));

test("a post is out on its day and not before", () => {
  assert.equal(isDue("2027-01-05", "2027-01-04"), false);
  assert.equal(isDue("2027-01-05", "2027-01-05"), true);
  assert.match(today(), /^\d{4}-\d{2}-\d{2}$/);
});

test("the build holds each post until its date", { skip }, () => {
  const all = SCHEDULED_POSTS.map(p => p.slug);
  const first = SCHEDULED_POSTS.map(p => p.date).sort()[0];
  const before = slugsOn(new Date(Date.parse(first) - 864e5).toISOString().slice(0, 10)), after = slugsOn("2027-12-31");
  for (const s of all) { assert.ok(!before.includes(s), s); assert.ok(after.includes(s), s); }
  const mid = SCHEDULED_POSTS.map(p => p.date).sort()[3];
  assert.deepEqual(slugsOn(mid).filter(s => all.includes(s)).sort(), SCHEDULED_POSTS.filter(p => p.date <= mid).map(p => p.slug).sort());
});

// Only the Agreements launch post may share its day (31 Dec 2026, a day that already had a post), and it is listed first.
const LAUNCH = "hire-another-companys-ai-agent";
test("one post a day, newest first; the launch post alone shares its day, on top", { skip }, () => {
  const dates = SCHEDULED_POSTS.map(p => p.date), others = SCHEDULED_POSTS.filter(p => p.slug !== LAUNCH).map(p => p.date);
  assert.equal(new Set(others).size, others.length);
  const launch = SCHEDULED_POSTS.find(p => p.slug === LAUNCH);
  if (launch) assert.equal(SCHEDULED_POSTS.find(p => p.date === launch.date).slug, LAUNCH);
  assert.deepEqual(dates, [...dates].sort().reverse());
});

test("a post links only to posts that are out on its date", { skip }, () => {
  for (const p of SCHEDULED_POSTS) {
    const out = slugsOn(p.date);
    for (const [, s] of (p.tldr + p.body + JSON.stringify(p.faq)).matchAll(/\/blog\/([\w-]+)\.html/g)) assert.ok(out.includes(s), `${p.slug} links to ${s}`);
  }
});
