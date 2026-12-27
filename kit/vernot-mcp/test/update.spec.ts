// SPDX-License-Identifier: Apache-2.0
// `update` and the line `check` prints: what is old, the right command for each project, and nothing said that is not so.
import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { oldPackages, update } from "../src/cli/update";

function project(files: Record<string, string>) {
  const cwd = mkdtempSync(join(tmpdir(), "vernot-update-")), lines: string[] = [], ran: string[] = [], asked: string[] = [];
  const put = (f: string, t: string) => { mkdirSync(dirname(join(cwd, f)), { recursive: true }); writeFileSync(join(cwd, f), t); };
  for (const [f, t] of Object.entries(files)) put(f, t);
  const npm = (v: unknown = "0.7.6", status = 200) => (async (u: string) => { asked.push(u); return new Response(JSON.stringify(u.includes("pypi") ? { info: { version: v } } : { version: v }), { status }); }) as unknown as typeof fetch;
  /** What the package manager would leave behind. */
  const run = (leaves: string | null, ok = true) => (c: string, a: string[], d: string) => { ran.push([c, ...a].join(" ")); if (leaves) put(`${d.slice(cwd.length + 1)}/node_modules/@vernotprotocol/sdk/package.json`.replace(/^\//, ""), JSON.stringify({ version: leaves })); return ok; };
  return { cwd, npm, run, ran, asked, put, out: () => lines.join("\n"), io: { cwd, env: {}, say: (l: string) => { lines.push(l); } } };
}
const pkg = (...names: string[]) => JSON.stringify({ dependencies: Object.fromEntries(names.map((n) => [n, "^0.7.5"])) });
const at = (v: string, name = "@vernotprotocol/sdk") => ({ [`node_modules/${name}/package.json`]: JSON.stringify({ version: v }) });

describe("update", () => {
  it.each([["package-lock.json", "npm install"], ["pnpm-lock.yaml", "pnpm add"], ["yarn.lock", "yarn add"], ["bun.lock", "bun add"]])("%s: %s", async (lock, cmd) => {
    const p = project({ "package.json": pkg("@vernotprotocol/sdk", "ai"), [lock]: "", ...at("0.7.5") });
    expect(await update({ ...p.io, fetch: p.npm(), run: p.run("0.7.6") })).toBe(0);
    expect(p.ran).toEqual([`${cmd} @vernotprotocol/sdk@latest`]); expect(p.out()).toContain("from 0.7.5 to 0.7.6"); expect(p.out()).toContain("deploy the agent again");
    expect(p.asked).toEqual(["https://registry.npmjs.org/@vernotprotocol/sdk/latest"]);
  });
  it.each([["uv.lock", "uv add vernot --upgrade-package vernot"], ["poetry.lock", "poetry add vernot@latest"], ["Pipfile", "pipenv update vernot"]])("Python with %s", async (lock, cmd) => {
    const p = project({ "requirements.txt": "vernot==0.7.5\n", ".venv/lib/python3.12/site-packages/vernot-0.7.5.dist-info/METADATA": "", [lock]: "" });
    await update({ ...p.io, fetch: p.npm(), run: p.run(null) }); expect(p.ran).toEqual([cmd]);
  });
  it("plain pip is left to the person, who knows which Python it is", async () => {
    const p = project({ "requirements.txt": "openai\nvernot==0.7.5\n" });
    expect(await update({ ...p.io, fetch: p.npm(), run: p.run(null) })).toBe(1);
    expect(p.ran).toEqual([]); expect(p.out()).toContain("pip install -U vernot"); expect(p.out()).toContain("requirements.txt too");
  });
  it("runs nothing when it is the newest, newer, or the newest is not known", async () => {
    for (const [now, npm, code, says] of [["0.7.6", "0.7.6", 0, "the newest"], ["0.8.0", "0.7.6", 0, "the newest"], ["0.10.0", "0.9.9", 0, "the newest"], ["0.7.5", "1; rm -rf", 1, "could not see"]] as const) {
      const p = project({ "package.json": pkg("@vernotprotocol/sdk"), ...at(now) });
      expect(await update({ ...p.io, fetch: p.npm(npm), run: p.run(null) })).toBe(code); expect(p.ran).toEqual([]); expect(p.out()).toContain(says);
    }
  });
  it("does not call it done when the tool failed, or left the old one in place", async () => {
    for (const [left, ok, says] of [[null, false, "Run the command above yourself"], ["0.7.5", true, "still 0.7.5"]] as const) {
      const p = project({ "package.json": pkg("@vernotprotocol/sdk"), ...at("0.7.5") });
      expect(await update({ ...p.io, fetch: p.npm(), run: p.run(left, ok) })).toBe(1); expect(p.out()).toContain(says); expect(p.out()).not.toContain("done");
    }
  });
  it("run inside a workspace: the lock file above says which tool, up to the repository and no further", async () => {
    const p = project({ ".git/HEAD": "", "pnpm-lock.yaml": "", "packages/bot/package.json": pkg("@vernotprotocol/sdk"), ...at("0.7.5") }), cwd = join(p.cwd, "packages/bot");
    await update({ ...p.io, cwd, fetch: p.npm(), run: p.run(null) }); expect(p.ran).toEqual(["pnpm add @vernotprotocol/sdk@latest"]);
    const q = project({ "yarn.lock": "", "repo/.git/HEAD": "", "repo/package.json": pkg("@vernotprotocol/sdk"), ...at("0.7.5") });
    await update({ ...q.io, cwd: join(q.cwd, "repo"), fetch: q.npm(), run: q.run(null) }); expect(q.ran).toEqual(["npm install @vernotprotocol/sdk@latest"]);
  });
  it("the nearest lock file counts, and a plain requirements.txt is no part of the project above", async () => {
    const p = project({ ".git/HEAD": "", "pnpm-lock.yaml": "", "tool/package.json": pkg("@vernotprotocol/sdk"), "tool/package-lock.json": "", ...at("0.7.5") });
    await update({ ...p.io, cwd: join(p.cwd, "tool"), fetch: p.npm(), run: p.run(null) }); expect(p.ran).toEqual(["npm install @vernotprotocol/sdk@latest"]);
    const q = project({ ".git/HEAD": "", "uv.lock": "", "bot/requirements.txt": "vernot==0.7.5\n" });
    await update({ ...q.io, cwd: join(q.cwd, "bot"), fetch: q.npm(), run: q.run(null) }); expect(q.ran).toEqual([]); expect(q.out()).toContain("pip install -U vernot");
  });
  it("says so when the version that is used now can't be seen", async () => {
    const p = project({ Pipfile: "[packages]\nvernot = \"==0.7.5\"\n", "requirements.txt": "vernot==0.7.5\n" });
    await update({ ...p.io, fetch: p.npm(), run: p.run(null) }); expect(p.out()).toContain("can't be seen from here"); expect(p.out()).toContain("See that it is 0.7.6");
  });
  it("every VERNOT package, also in a workspace, and no other", async () => {
    const p = project({ "package.json": pkg("@vernotprotocol/sdk", "@vernotprotocol/voice", "@vernotprotocol/x;y", "vernot-like"), "packages/bot/package.json": pkg("@vernotprotocol/sdk"), ...at("0.7.5"), ...at("0.1.0", "@vernotprotocol/voice") });
    await update({ ...p.io, fetch: p.npm(), run: p.run(null) });
    expect(p.ran).toEqual(["npm install @vernotprotocol/sdk@latest", "npm install @vernotprotocol/voice@latest", "npm install @vernotprotocol/sdk@latest"]);
    const none = project({ "package.json": pkg("ai") });
    expect(await update({ ...none.io, fetch: none.npm(), run: none.run(null) })).toBe(1); expect(none.asked).toEqual([]); expect(none.out()).toContain("No VERNOT package");
  });
});

it("check says what is out of date, and nothing when it is not or cannot tell", async () => {
  const p = project({ "package.json": pkg("@vernotprotocol/sdk"), ...at("0.7.5") });
  expect(await oldPackages(p.cwd, p.npm(), {})).toEqual(["@vernotprotocol/sdk is 0.7.5, and 0.7.6 is out. To update it: npx -y @vernotprotocol/mcp@latest update"]);
  expect(await oldPackages(p.cwd, p.npm("0.7.5"), {})).toEqual([]);
  expect(await oldPackages(p.cwd, p.npm("0.7.6", 500), {})).toEqual([]);
  expect(await oldPackages(p.cwd, (async () => { throw new Error("offline"); }) as never, {})).toEqual([]);
  const later = project({ "package.json": pkg("@vernotprotocol/sdk") }); // not installed yet
  expect(await oldPackages(later.cwd, later.npm(), {})).toEqual([]); expect(later.asked).toEqual([]);
});
