// node --test test/blog-index.nodetest.mjs (after node build.mjs): the blog index stays short to look at while every
// post keeps a plain link, in every language it has.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { POSTS } from "../content/posts.mjs";
import { START_HERE, blogIndexBody, topicOf } from "../content/blog-index.mjs";
import { BLOG_UI } from "../i18n/blog.mjs";
import { LANGS } from "../i18n/langs.mjs";

const dist = p => new URL(`../dist/${p}`, import.meta.url);
const built = { skip: !existsSync(dist("blog/index.html")) };
const topicLinks = html => [...html.slice(html.indexOf('class="blog-jump"')).matchAll(/<li><a href="[^"]*\/blog\/([\w-]+)\.html"/g)].map(m => m[1]).filter(s => s !== "index");
const english = blogIndexBody(POSTS, { title: "Blog", lede: "", esc: s => s });

test("every post is listed once under a topic", () => {
  assert.deepEqual(topicLinks(english).sort(), POSTS.map(p => p.slug).sort());
});

test("the start here picks are real posts", () => {
  for (const s of START_HERE) assert.ok(POSTS.some(p => p.slug === s), s);
});

test("what shows before anything is opened stays under 900 words", () => {
  const seen = english.replace(/<details>[\s\S]*?<\/details>/g, "").replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
  assert.ok(seen < 900, `${seen} words`);
});

test("every language has every label", () => {
  const topics = Object.keys(BLOG_UI.en.topics);
  for (const p of POSTS) assert.ok(topics.includes(topicOf(p.slug)), p.slug);
  for (const { code } of LANGS) {
    assert.ok(BLOG_UI[code], code);
    assert.deepEqual(Object.keys(BLOG_UI[code].topics), topics, code);
    assert.ok(BLOG_UI[code].all.includes("{n}"), code);
  }
});

test("a translated index links every translated post", built, () => {
  for (const { code } of LANGS) {
    if (!existsSync(dist(`${code}/blog/index.html`))) continue;
    const posts = readdirSync(dist(`${code}/blog/`)).filter(f => f.endsWith(".html") && f !== "index.html").map(f => f.slice(0, -5));
    assert.deepEqual(topicLinks(readFileSync(dist(`${code}/blog/index.html`), "utf8")).sort(), posts.sort(), code);
  }
});
