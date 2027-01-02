// The runner itself, against small adapters: a good one, and the ways an adapter goes wrong.
//   node --test conformance/run.nodetest.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "conformance-"));
const suite = JSON.parse(readFileSync(join(here, "suite.json"), "utf8"));
const answers = Object.fromEntries(suite.files.flatMap((f) =>
  JSON.parse(readFileSync(join(here, "vectors", f.file), "utf8")).cases.map((c) => [`${f.op}/${c.id}`, c.expect])));
writeFileSync(join(dir, "answers.json"), JSON.stringify(answers));

const run = (...args) => new Promise((done) => execFile(process.execPath, [join(here, "run.mjs"), ...args], { cwd: dir },
  (e, out, err) => done({ code: e ? e.code : 0, out, err })));
/** An adapter that knows every answer. `body` may change `res` for `req`, or return false to stay silent. */
const adapter = (name, body = "") => {
  writeFileSync(join(dir, name), `
import { readFileSync } from "node:fs"; import { createInterface } from "node:readline";
const answers = JSON.parse(readFileSync(${JSON.stringify(join(dir, "answers.json"))}, "utf8"));
for await (const line of createInterface({ input: process.stdin })) {
  const req = JSON.parse(line); let res = { id: req.id, result: answers[req.id] };
  const keep = await (async () => { ${body} })();
  if (keep !== false) console.log(JSON.stringify(res));
}`);
  return [process.execPath, name];
};
const good = adapter("good.mjs");
const serve = async (t, handler) => {
  const s = createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)).on("end", () => handler(req, res, JSON.parse(b))); });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  t.after(() => s.close());
  return `http://127.0.0.1:${s.address().port}/check?token=abc`;
};

test("a right program passes, and the report says so", async () => {
  const r = await run("test", "--json", "r.json", ...good);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /Every required area passed\.\n$/);
  const rep = JSON.parse(readFileSync(join(dir, "r.json"), "utf8"));
  assert.equal(rep.passed, true);
  assert.equal(rep.files.reduce((n, f) => n + f.pass, 0), suite.files.reduce((n, f) => n + f.cases, 0));
});

test("the older form with -- still works, and the program keeps its own options", async () => {
  assert.equal((await run("--json", "r2.json", "--", ...good, "--only", "x")).code, 0);
  assert.equal((await run("test", ...good, "--timeout", "x")).code, 0);
});

test("a wrong answer fails and names the case", async () => {
  const r = await run("test", ...adapter("wrong.mjs", `if (req.id === "merkle.inclusion/" + ${JSON.stringify(Object.keys(answers).find((k) => k.startsWith("merkle.inclusion/")).split("/")[1])}) res.result = { valid: "no" };`));
  assert.equal(r.code, 1);
  assert.match(r.out, /merkle\.inclusion +required +\d+\/\d+ +FAIL/);
  assert.match(r.out, /1 required area\(s\) did not pass/);
});

test("a required area that is not offered fails; a recommended one does not", async () => {
  const skip = (op) => `if (req.op === "${op}") res = { id: req.id, unsupported: true };`;
  assert.equal((await run("test", ...adapter("noreq.mjs", skip("checkpoint.verify")))).code, 1);
  const r = await run("test", ...adapter("norec.mjs", skip("trail.verify")));
  assert.equal(r.code, 0);
  assert.match(r.out, /trail\.verify .*not offered/);
});

test("part of the suite is never reported as a conformance result", async () => {
  const r = await run("test", "--only", "merkle.inclusion", "--only", "verify/nq2-valid", "--json", "part.json", ...good);
  assert.equal(r.code, 0);
  assert.match(r.out, /not a conformance result/);
  assert.doesNotMatch(r.out, /Every required area passed/);
  const rep = JSON.parse(readFileSync(join(dir, "part.json"), "utf8"));
  assert.deepEqual([rep.complete, rep.passed, rep.files.length], [false, false, 2]);
  assert.equal((await run("test", "--only", "nope", ...good)).code, 2);
});

test("a program that hangs is given up on after three cases", async () => {
  const r = await run("test", "--timeout", "0.5", ...adapter("hang.mjs", "return false;"));
  assert.equal(r.code, 1);
  assert.match(r.out, /not asked: the last three got no answer/);
});

test("a program that exits, or prints something else, is explained", async () => {
  const gone = await run("test", ...adapter("gone.mjs", "process.exit(3);"));
  assert.equal(gone.code, 1);
  assert.match(gone.out, /the program exited \(code 3\)/);
  const noisy = await run("test", ...adapter("noisy.mjs", `console.log("debug"); console.log("null");`));
  assert.equal(noisy.code, 0);
  assert.match(noisy.err, /not a JSON answer, ignored: debug/);
  const missing = await run("test", "./not-here");
  assert.equal(missing.code, 2);
  assert.match(missing.err, /no such program/);
  assert.match((await run("test", "python3 adapter.py")).err, /Leave out the quotes/);
});

test("a URL is tested with one POST per case, and its query stays out of the report", async (t) => {
  let seen = 0;
  const url = await serve(t, (req, res, body) => {
    assert.equal(req.method, "POST");
    assert.equal(req.headers["x-test"], "a: b");
    seen++;
    res.end(JSON.stringify({ id: body.id, result: answers[body.id] }));
  });
  const r = await run("test", "--header", "X-Test: a: b", "--json", "url.json", url);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(seen, Object.keys(answers).length);
  assert.doesNotMatch(r.out + readFileSync(join(dir, "url.json"), "utf8"), /token=abc/);
});

test("a service's errors, redirects and wrong ids are failures", async (t) => {
  const one = ["test", "--only", "verify/nq2-valid"];
  assert.match((await run(...one, await serve(t, (q, res) => { res.statusCode = 500; res.end("boom"); }))).out, /HTTP 500 boom/);
  assert.equal((await run(...one, await serve(t, (q, res) => { res.statusCode = 307; res.setHeader("location", "http://127.0.0.1:1/"); res.end(); }))).code, 1);
  assert.match((await run(...one, await serve(t, (q, res) => res.end("<html>")))).out, /not a JSON answer/);
  assert.match((await run(...one, await serve(t, (q, res) => res.end(`{"id":"x"}`)))).out, /the answer has id/);
  const closed = createServer();
  const port = await new Promise((r) => closed.listen(0, "127.0.0.1", () => { const p = closed.address().port; closed.close(() => r(p)); }));
  const nobody = await run(...one, `http://localhost:${port}/`);
  assert.equal(nobody.code, 2);
  assert.match(nobody.err, /nothing is listening/);
});

test("a service that crashes part way still gets a report that names the case", async (t) => {
  let n = 0;
  const s = createServer((req, res) => { req.resume().on("end", () => { if (++n < 3) return res.end("{}"); s.close(); s.closeAllConnections(); }); });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const r = await run("test", "--json", "crash.json", `http://127.0.0.1:${s.address().port}/`);
  assert.equal(r.code, 1, r.err);
  assert.match(r.out, /the service stopped answering/);
  assert.equal(JSON.parse(readFileSync(join(dir, "crash.json"), "utf8")).passed, false);
});

test("a program that leaves a child behind does not hold the runner", { skip: process.platform === "win32" }, async () => {
  const start = Date.now();
  const r = await run("test", "--timeout", "0.3", "sh", "-c", "sleep 20; true");
  assert.equal(r.code, 1);
  assert.ok(Date.now() - start < 10_000, "the runner waited for the sleeping child");
});

test("unused fields sent as null are read as left out", async () => {
  const r = await run("test", ...adapter("nulls.mjs", `res = req.op === "trail.verify" ? { id: req.id, unsupported: true, result: null, error: null } : { ...res, error: null };`));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /trail\.verify .*not offered/);
});

test("show and list print the cases, and the right answer is never sent to the program", async () => {
  const shown = JSON.parse((await run("show", "verify/nq2-valid")).out);
  assert.deepEqual(shown.expect, answers["verify/nq2-valid"]);
  assert.equal("expect" in shown.request, false);
  assert.equal((await run("list")).out.trim().split("\n").length, Object.keys(answers).length);
  assert.equal((await run("show", "nope")).code, 2);
  assert.match((await run("./my-adapter")).err, /conformance test \.\/my-adapter/);
});

test("the README's starter adapter runs as written", async () => {
  const readme = readFileSync(join(here, "README.md"), "utf8");
  writeFileSync(join(dir, "adapter.py"), readme.match(/```python\n([\s\S]*?)```/)[1]);
  const r = await run("test", "--only", "merkle.inclusion", "python3", "adapter.py");
  assert.equal(r.code, 0, r.out + r.err);
  const whole = await run("test", "python3", "adapter.py");
  assert.equal(whole.code, 1);
  assert.match(whole.out, /3 required area\(s\) did not pass/);
});

test("the package, packed and installed in an empty project, runs the same", async () => {
  const npm = (args, cwd) => new Promise((ok, no) => execFile("npm", args, { cwd }, (e, out) => (e ? no(e) : ok(out))));
  const [pack] = JSON.parse(await npm(["pack", "--json", "--pack-destination", dir], here));
  const files = pack.files.map((f) => f.path).sort();
  assert.deepEqual(files, ["LICENSE", "NOTICE", "README.md", "package.json", "run.mjs", "suite.json", ...suite.files.map((f) => `vectors/${f.file}`)].sort());
  const app = mkdtempSync(join(dir, "app-"));
  writeFileSync(join(app, "package.json"), `{"name":"empty","private":true}`);
  await npm(["install", "--offline", "--no-audit", "--no-fund", join(dir, pack.filename)], app);
  const out = await npm(["exec", "--offline", "--", "vernot-conformance", "test", process.execPath, join(dir, "good.mjs")], app);
  assert.match(out, /Every required area passed/);
});
