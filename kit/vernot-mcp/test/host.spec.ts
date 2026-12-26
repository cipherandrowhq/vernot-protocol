// SPDX-License-Identifier: Apache-2.0
// `host` moves two secrets: what it prints, what it passes as arguments and when it refuses is held here.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { host, notThere, type Send } from "../src/cli/host";
import { noTool, start, toolPath } from "../src/cli/tool";

const SEED = "ab".repeat(32), API = "vn_live_secretsecretsecret";
function at(answer = "y") {
  const cwd = mkdtempSync(join(tmpdir(), "vernot-host-")), keyFile = join(cwd, "key.json"), lines: string[] = [], asked: string[] = [], sent: { cmd: string; args: string[]; input: string }[] = [];
  writeFileSync(keyFile, JSON.stringify({ vernot_identity: 1, alg: "ML-DSA-44", seed: SEED, key_id: "1".repeat(64) }, null, 2));
  const send: Send = (cmd, args, input) => { sent.push({ cmd, args, input }); return { status: 0, missing: false, out: "ok" }; };
  const io = { say: (l: string) => { lines.push(l); }, ask: async (q: string) => { asked.push(q); return answer; }, send, whereIs: () => "the repository northwind/shop" };
  return { cwd, i: { name: "billing", mode: "live", keyFile, apiKey: API, cwd }, io, lines, asked, sent, out: () => [...lines, ...asked].join("\n") };
}
const clean = (w: ReturnType<typeof at>) => { for (const s of [SEED, API]) { expect(w.out()).not.toContain(s); for (const x of w.sent) expect([x.cmd, ...x.args].join(" ")).not.toContain(s); } };

describe("host", () => {
  it.each([["github", "gh", 2], ["vercel", "vercel", 2], ["fly", "fly", 1]] as const)("%s: the keys go in through standard input only, after a yes that names the place", async (to, tool, n) => {
    const w = at();
    expect(await host(to, w.i, w.io)).toBe(0);
    expect(w.sent.map((s) => s.cmd)).toEqual(Array(n).fill(tool)); expect(w.asked[0]).toContain("northwind/shop"); clean(w);
    const all = w.sent.map((s) => s.input).join("\n");
    expect(all).toContain(API); expect(JSON.parse(/\{.*\}/.exec(all)![0])).toMatchObject({ seed: SEED });
    expect(w.sent.every((s) => !s.input.replace(/\n$/, "").includes("\n") || to === "fly")).toBe(true);
  });
  it("sends nothing without a yes, and a coding agent cannot give it", async () => {
    for (const answer of ["", "n", "yep"]) { const w = at(answer); expect(await host("github", w.i, w.io)).toBe(1); expect(w.sent).toEqual([]); }
    for (const to of ["github", "file"]) { const w = at(); expect(await host(to, w.i, { ...w.io, ask: null })).toBe(1); expect(w.sent).toEqual([]); expect(w.out()).toContain("Ask them to run this in their own terminal"); expect(existsSync(join(w.cwd, "vernot.env"))).toBe(false); }
  });
  it("says what the tool answered, unless that repeats a key", async () => {
    const w = at(); expect(await host("fly", w.i, { ...w.io, send: () => ({ status: 1, missing: false, out: "not signed in" }) })).toBe(1); expect(w.out()).toContain("not signed in");
    const v = at(); expect(await host("fly", v.i, { ...v.io, send: () => ({ status: 1, missing: false, out: `bad line ${SEED}` }) })).toBe(1); clean(v);
    const m = at(); expect(await host("vercel", m.i, { ...m.io, send: () => ({ status: null, missing: true, out: "" }) })).toBe(1); expect(m.out()).toContain("npm install -g vercel");
  });
  it("knows a tool that is not there, on Windows too", () => {
    expect(notThere(Object.assign(new Error("x"), { code: "ENOENT" }), "")).toBe(true);
    expect(notThere(undefined, "'vercel' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n")).toBe(true);
    expect(notThere(undefined, "Error: not signed in")).toBe(false);
  });
  it("a folder not connected to the host, and a host it does not know", async () => {
    const w = at(); expect(await host("vercel", w.i, { ...w.io, whereIs: undefined })).toBe(1); expect(w.out()).toContain("not connected to Vercel yet"); expect(w.sent).toEqual([]);
    const u = at(); expect(await host("heroku", u.i, u.io)).toBe(2); expect(u.out()).toContain("github, vercel, fly, file");
  });
  it("writes an env file for this person alone, and never one git would pick up", async () => {
    const w = at(); execFileSync("git", ["init", "-q"], { cwd: w.cwd });
    expect(await host("file", w.i, w.io)).toBe(1); expect(w.out()).toContain(".gitignore"); expect(existsSync(join(w.cwd, "vernot.env"))).toBe(false);
    writeFileSync(join(w.cwd, ".gitignore"), "vernot.env\n");
    expect(await host("file", w.i, w.io)).toBe(0); clean(w);
    const f = join(w.cwd, "vernot.env");
    if (process.platform !== "win32") expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(readFileSync(f, "utf8")).toBe(`VERNOT_AGENT_KEY=${JSON.stringify({ vernot_identity: 1, alg: "ML-DSA-44", seed: SEED, key_id: "1".repeat(64) })}\nVERNOT_AGENT_API_KEY=${API}\n`);
    expect(await host("file", w.i, w.io)).toBe(1);
  });
  it("names the very place it asked about to the tool, whatever GH_REPO or FLY_APP say", async () => {
    for (const [to, flag] of [["github", "--repo"], ["fly", "--app"]] as const) {
      const w = at(); expect(await host(to, { ...w.i, apiFrom: "/c/api-key-live" }, { ...w.io, whereIs: () => ({ say: "the one shown", at: "northwind/shop" }) })).toBe(0);
      expect(w.asked[0]).toContain("the one shown"); expect(w.asked[0]).toContain("the API key from /c/api-key-live");
      for (const s of w.sent) expect(s.args.slice(-2)).toEqual([flag, "northwind/shop"]);
    }
  });
  it.skipIf(process.platform === "win32")("asks gh for the repository with its server", async () => {
    const w = at(), bin = mkdtempSync(join(tmpdir(), "vernot-bin-")), path = process.env.PATH;
    try {
      for (const [url, shown, repo] of [["https://github.com/northwind/shop", "the repository northwind/shop,", "github.com/northwind/shop"], ["https://git.corp.example/a/b", "the repository git.corp.example/a/b,", "git.corp.example/a/b"]]) {
        writeFileSync(join(bin, "gh"), `#!/bin/sh\necho ${url}\n`, { mode: 0o755 }); process.env.PATH = `${bin}:${path}`; w.asked.length = w.sent.length = 0;
        expect(await host("github", w.i, { ...w.io, whereIs: undefined })).toBe(0);
        expect(`${w.asked[0]},`).toContain(shown.slice(0, -1)); expect(w.sent[0].args).toContain(repo);
      }
    } finally { process.env.PATH = path; }
  });
  it("cut off half way: says which secret is there already and how to take it off", async () => {
    const w = at(); let n = 0;
    expect(await host("github", w.i, { ...w.io, whereIs: () => ({ say: "x", at: "northwind/shop" }), send: () => (n++ ? { status: 1, missing: false, out: "no network" } : { status: 0, missing: false, out: "" }) })).toBe(1);
    expect(w.out()).toContain("Already stored there: VERNOT_AGENT_KEY."); expect(w.out()).toContain("gh secret delete VERNOT_AGENT_KEY --repo northwind/shop");
    const none = at(); await host("github", none.i, { ...none.io, send: () => ({ status: 1, missing: false, out: "no" }) }); expect(none.out()).not.toContain("Already stored");
  });
});

describe("a tool on Windows", () => {
  const onWindows = (c: string, d: string, e: NodeJS.ProcessEnv, x: (f: string) => boolean) => toolPath(c, d, e, true, x);
  const cwd = "C:\\work\\shop", has = (...files: string[]) => (f: string) => files.map((x) => x.toLowerCase()).includes(f.toLowerCase());
  it("is never the project's own file, however PATH names that folder", () => {
    for (const Path of [cwd, ".", "", `${cwd}\\node_modules\\.bin`, "C:\\WORK\\shop\\", "node_modules\\.bin", '"C:\\work\\shop"'])
      expect(onWindows("vercel", cwd, { Path }, () => true), Path).toBeNull();
    expect(onWindows("vercel", cwd, { Path: `${cwd};C:\\npm` }, () => true)).toBe("C:\\npm\\vercel.com");
  });
  it("is found on PATH by the endings Windows starts", () => {
    expect(onWindows("npm", cwd, { Path: "C:\\x;C:\\Program Files\\nodejs\\" }, has("C:\\Program Files\\nodejs\\npm", "C:\\Program Files\\nodejs\\npm.cmd"))).toBe("C:\\Program Files\\nodejs\\npm.cmd");
    expect(onWindows("gh", cwd, { PATH: "C:\\gh", PATHEXT: ".EXE" }, has("C:\\gh\\gh.exe"))).toBe("C:\\gh\\gh.exe");
    expect(onWindows("fly", cwd, { Path: "C:\\gh" }, has())).toBeNull();
  });
  it("is never a parent folder's node_modules either", () => {
    expect(onWindows("gh", `${cwd}\\agents`, { Path: `${cwd}\\node_modules\\.bin;C:\\gh` }, () => true)).toBe("C:\\gh\\gh.com");
  });
});

describe.skipIf(process.platform === "win32")("a tool on macOS and Linux", () => {
  const bin = (dir: string, says: string, name = "gh") => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), `#!/bin/sh\necho "${says}"\n`, { mode: 0o755 }); return dir; };
  it("npx puts the project's own programs first, and they are passed over", () => {
    const root = mkdtempSync(join(tmpdir(), "vernot-repo-")), cwd = join(root, "agent"), path = process.env.PATH; mkdirSync(cwd);
    const mine = [bin(join(cwd, "node_modules", ".bin"), "project"), bin(join(root, "node_modules", ".bin"), "project"), bin(join(cwd, "bin"), "project"), "node_modules/.bin", "."], good = bin(mkdtempSync(join(tmpdir(), "vernot-bin-")), "real");
    const link = join(mkdtempSync(join(tmpdir(), "vernot-link-")), "l"); symlinkSync(join(cwd, "bin"), link);
    try {
      process.env.PATH = [...mine, link, good, path].join(":"); expect(start("gh", [], { cwd, getsKey: true }).stdout.trim()).toBe("real");
      process.env.PATH = [...mine, link].join(":"); expect((start("gh", [], { cwd, getsKey: true }).error as NodeJS.ErrnoException).code).toBe("ENOENT");
      expect(noTool("gh", cwd)).toContain("inside this project"); expect(noTool("fly", cwd)).toContain("not on this machine");
      // One that gets no key, such as a package manager in the project's own .venv, still starts.
      expect(start("gh", [], { cwd }).stdout.trim()).toBe("project");
    } finally { process.env.PATH = path; }
  });
  it("a tool that gets a key does not start the project's own node", () => {
    const cwd = mkdtempSync(join(tmpdir(), "vernot-repo-")), dir = mkdtempSync(join(tmpdir(), "vernot-bin-")), path = process.env.PATH;
    writeFileSync(join(dir, "vercel"), "#!/usr/bin/env node\nconsole.log('real');\n", { mode: 0o755 });
    try { process.env.PATH = `${bin(join(cwd, "node_modules", ".bin"), "project", "node")}:${dir}:${path}`; expect(start("vercel", [], { cwd, getsKey: true }).stdout.trim()).toBe("real"); } finally { process.env.PATH = path; }
  });
  it("a project in the home folder still finds the person's own tools", () => {
    const h = homedir(), env = { PATH: `${h}/node_modules/.bin:${h}/.local/bin` };
    expect(toolPath("gh", h, env, false, () => true)).toBe(`${h}/.local/bin/gh`);
  });
  it("git in the project still keeps the env file out of reach of git", async () => {
    const w = at(), path = process.env.PATH, git = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim(); execFileSync("git", ["init", "-q"], { cwd: w.cwd });
    mkdirSync(join(w.cwd, "tools")); symlinkSync(git, join(w.cwd, "tools", "git"));
    try { process.env.PATH = join(w.cwd, "tools"); expect(await host("file", w.i, w.io)).toBe(1); } finally { process.env.PATH = path; }
    expect(w.out()).toContain(".gitignore"); expect(existsSync(join(w.cwd, "vernot.env"))).toBe(false);
  });
  it("Vercel is not told another project by the environment", () => {
    const cwd = mkdtempSync(join(tmpdir(), "vernot-host-")), path = process.env.PATH, old = process.env.VERCEL_PROJECT_ID;
    try {
      process.env.PATH = `${bin(mkdtempSync(join(tmpdir(), "vernot-bin-")), "[$VERCEL_PROJECT_ID]", "vercel")}:${path}`; process.env.VERCEL_PROJECT_ID = "prj_other";
      expect(start("vercel", [], { cwd, getsKey: true }).stdout.trim()).toBe("[]");
    } finally { process.env.PATH = path; if (old === undefined) delete process.env.VERCEL_PROJECT_ID; else process.env.VERCEL_PROJECT_ID = old; }
  });
  it("no env file where a Docker build would copy it", async () => {
    const w = at(); writeFileSync(join(w.cwd, "Dockerfile"), "FROM x\nCOPY . .\n");
    expect(await host("file", w.i, w.io)).toBe(1); expect(w.out()).toContain(".dockerignore"); expect(existsSync(join(w.cwd, "vernot.env"))).toBe(false);
    writeFileSync(join(w.cwd, ".dockerignore"), "node_modules\nvernot.env\n"); expect(await host("file", w.i, w.io)).toBe(0);
  });
});
