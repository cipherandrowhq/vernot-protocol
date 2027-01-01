#!/usr/bin/env node
// Runs the VERNOT conformance suite against any implementation, through a program or a URL (conformance/README.md).
//   npx @vernotprotocol/conformance test ./my-adapter            a program: one JSON request per line on stdin, one answer per line on stdout
//   npx @vernotprotocol/conformance test http://localhost:8080   a URL: one JSON request per POST, the answer is the response body
//   node conformance/run.mjs -- <command>               the same, from a clone
// Exit code: 0 all answered cases passed and no required area is missing, 1 something failed, 2 the suite could not run.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const read = (...p) => readFileSync(join(here, ...p), "utf8");
const CMD = "npx @vernotprotocol/conformance";
const USAGE = `Runs the VERNOT conformance suite against your implementation.

  ${CMD} test [options] <program> [args...]   test a program that reads stdin and writes stdout
  ${CMD} test [options] <url>                 test a service that answers POST requests
  ${CMD} show <case>                          print one case: the request your code gets, and the right answer
  ${CMD} list                                 list every case

Options (before the program or URL)
  --json <file>       also write a JSON report
  --only <name>       run one area or one case, such as merkle.inclusion or verify/nq2-valid (repeatable)
  --timeout <secs>    how long to wait for one answer (default 30)
  --header <"N: v">   send this header with every request to the URL (repeatable)

How to write the program: https://github.com/cipherandrowhq/vernot-protocol/blob/main/conformance/README.md`;

const stop = (msg) => { console.error(msg); process.exit(2); };

/** Options come before the target; everything after the target belongs to the program. */
function parse(argv) {
  const o = { json: null, only: [], timeout: 30, headers: {}, target: [] };
  let i = 0;
  const value = (name) => argv[++i] ?? stop(`${name} needs a value`);
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { o.target = argv.slice(i + 1); break; }
    if (!a.startsWith("-")) { o.target = argv.slice(i); break; }
    if (a === "--json") o.json = value(a);
    else if (a === "--only") o.only.push(value(a));
    else if (a === "--timeout") {
      o.timeout = Number(value(a));
      if (!(o.timeout > 0 && o.timeout <= 86_400)) stop("--timeout is a number of seconds, such as 60");
    } else if (a === "--header") {
      const [, name, val] = /^([^:\s]+):\s*(.*)$/.exec(value(a)) ?? stop('--header looks like "Name: value"');
      o.headers[name] = val;
    } else stop(`unknown option ${a}\n\n${USAGE}`);
  }
  if (!o.target.length) stop(`Name the program or the URL to test.\n\n${USAGE}`);
  return o;
}

/** The cases, checked against the SHA-256 that suite.json lists for each file. */
function loadSuite() {
  const suite = JSON.parse(read("suite.json"));
  const files = suite.files.map((f) => {
    const text = read("vectors", f.file).replaceAll("\r\n", "\n");
    if (createHash("sha256").update(text).digest("hex") !== f.sha256) stop(`vectors/${f.file} is not the file suite.json lists, so a result would not count.`);
    return { ...f, cases: JSON.parse(text).cases.map((c) => ({ ...c, name: `${f.op}/${c.id}` })) };
  });
  return { ...suite, files };
}

/** A program that answers over stdin and stdout. */
function program([cmd, ...args], timeoutMs) {
  const pending = new Map();
  let gone = null;
  const end = (why) => { gone ??= why; for (const done of pending.values()) done({ error: gone }); pending.clear(); };
  // Its own process group, so that whatever it starts (npx, go run, a shell) can be stopped with it.
  const group = process.platform !== "win32";
  const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "inherit"], detached: group });
  const kill = () => { try { if (group) process.kill(-child.pid, "SIGKILL"); else child.kill(); } catch { /* already gone */ } };
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(s, () => { kill(); process.exit(2); });
  child.on("error", (e) => stop(`could not start ${cmd}: ${e.code === "ENOENT" ? "no such program" : e.message}${
    e.code === "ENOENT" && /\s/.test(cmd) ? ". Leave out the quotes: test python3 adapter.py"
      : process.platform === "win32" ? ". For a .cmd or .bat file, use: test cmd /c <command>" : ""}`));
  child.on("close", (code, signal) => end(`the program exited (${signal ?? `code ${code}`})`));
  child.stdin.on("error", () => {}); // it exited: "close" reports that
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (!line.trim()) return;
    let res;
    try { res = JSON.parse(line); } catch { /* reported below */ }
    if (res === null || typeof res !== "object") return console.error(`not a JSON answer, ignored: ${line.slice(0, 200)}`);
    const done = pending.get(res.id);
    if (!done) return console.error(`an answer to no open request, ignored: id ${JSON.stringify(res.id)}`);
    pending.delete(res.id);
    done(res);
  });
  return {
    ask: (req) => new Promise((resolve) => {
      if (gone) return resolve({ error: gone });
      const t = setTimeout(() => { pending.delete(req.id); resolve({ error: "no answer in time", late: true }); }, timeoutMs);
      pending.set(req.id, (r) => { clearTimeout(t); resolve(r); });
      child.stdin.write(JSON.stringify(req) + "\n");
    }),
    // End of input asks it to stop. One that stays, or leaves a child of its own behind, must not hold the runner.
    close: () => {
      child.stdin.end();
      const t = setTimeout(() => { kill(); child.stdout.destroy(); child.unref(); }, 1000);
      child.on("close", () => clearTimeout(t));
    },
  };
}

/** A service that answers POST requests. */
function service(url, headers, timeoutMs) {
  let reached = false;
  return {
    ask: async (req) => {
      try {
        const res = await fetch(url, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
          headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(req),
        });
        reached = true;
        const text = await res.text();
        if (!res.ok) return { error: `HTTP ${res.status} ${text.slice(0, 200)}`.trim() };
        let body;
        try { body = JSON.parse(text); } catch { /* reported below */ }
        if (body === null || typeof body !== "object") return { error: `not a JSON answer: ${text.slice(0, 200)}` };
        return body.id === req.id ? body : { error: `the answer has id ${JSON.stringify(body.id)}, not the request's` };
      } catch (e) {
        if (e.name === "TimeoutError") return { error: "no answer in time", late: true };
        if (e.cause?.code === "ECONNREFUSED") {
          if (!reached) stop(`nothing is listening at ${url.origin}`);
          return { error: "the service stopped answering (connection refused)" };
        }
        return { error: e.cause?.message ?? e.message };
      }
    },
    close: () => {},
  };
}

/** Deep equality on JSON values; key order does not matter. */
const same = (a, b) => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
};

async function test(o) {
  const suite = loadSuite();
  const picked = (f, c) => !o.only.length || o.only.includes(f.op) || o.only.includes(c.name);
  for (const n of o.only) if (!suite.files.some((f) => f.op === n || f.cases.some((c) => c.name === n))) stop(`no area or case is called ${n}. See: ${CMD} list`);

  const isUrl = /^https?:\/\//i.test(o.target[0]);
  if (isUrl && o.target.length > 1) stop("Put options before the URL.");
  let url;
  if (isUrl) {
    try { url = new URL(o.target[0]); } catch { stop(`not a URL: ${o.target[0]}`); }
    if (url.username || url.password) stop("Send a login with --header, not in the URL.");
  } else if (Object.keys(o.headers).length) stop("--header is for a URL.");
  const peer = isUrl ? service(url, o.headers, o.timeout * 1000) : program(o.target, o.timeout * 1000);

  // The query is left out of the report, since it can hold a token.
  const report = { suite: suite.suite, protocol_version: suite.protocol_version, adapter: isUrl ? url.origin + url.pathname : o.target.join(" "), complete: !o.only.length, files: [] };
  let late = 0;
  for (const f of suite.files) {
    const row = { file: f.file, op: f.op, level: f.level, pass: 0, fail: 0, unsupported: 0, failures: [] };
    for (const c of f.cases.filter((c) => picked(f, c))) {
      // Three silent cases in a row means it has hung: don't wait for the rest.
      const r = late >= 3 ? { error: "not asked: the last three got no answer" } : await peer.ask({ id: c.name, op: f.op, input: c.input });
      const error = r.error ?? undefined; // many languages write an unused field as null
      late = late >= 3 ? late : r.late ? late + 1 : 0;
      if (error === undefined && r.unsupported === true) { row.unsupported++; continue; }
      if (error === undefined && same(r.result, c.expect)) { row.pass++; continue; }
      row.fail++;
      row.failures.push({ id: c.id, spec: c.spec, expected: c.expect, got: error !== undefined ? { adapter_error: error } : r.result ?? null });
    }
    if (row.pass + row.fail + row.unsupported) report.files.push(row);
  }
  peer.close();

  // A required area counts as failed if anything in it failed or was not answered.
  const required = report.files.filter((r) => r.level === "required" && (r.fail || r.unsupported)).length;
  const failed = report.files.reduce((n, r) => n + r.fail, 0);
  report.passed = report.complete && !required && !failed;

  console.log(`VERNOT conformance ${suite.protocol_version}: ${report.adapter}`);
  for (const r of report.files) {
    const total = r.pass + r.fail + r.unsupported;
    const status = r.fail ? "FAIL" : r.unsupported === total ? "not offered" : r.unsupported ? "partial" : "pass";
    console.log(`  ${r.op.padEnd(22)} ${r.level.padEnd(11)} ${String(r.pass).padStart(3)}/${total}  ${status}`);
    for (const x of r.failures) console.log(`    ${x.id} (spec ${x.spec}): expected ${JSON.stringify(x.expected)}, got ${JSON.stringify(x.got)}`);
  }
  console.log("");
  if (!report.complete) console.log(`${failed ? `${failed} case(s) failed.` : "No case failed."} This was part of the suite, so it is not a conformance result.`);
  else if (required) console.log(`${required} required area(s) did not pass.`);
  else console.log(`Every required area passed.${failed ? ` ${failed} recommended case(s) failed.` : ""}`);
  if (failed) console.log(`Look at one case with: ${CMD} show <area>/<case>`);
  if (o.json) writeFileSync(o.json, JSON.stringify(report, null, 2) + "\n");
  process.exitCode = required || failed ? 1 : 0;
}

const [command, ...rest] = process.argv.slice(2);
if (command === "test") await test(parse(rest));
else if (command === "show") {
  for (const f of loadSuite().files) for (const c of f.cases) if (c.name === rest[0]) {
    console.log(JSON.stringify({ description: c.description, spec: c.spec, level: f.level, request: { id: c.name, op: f.op, input: c.input }, expect: c.expect }, null, 2));
    process.exit(0);
  }
  stop(`no case is called ${rest[0] ?? "(none given)"}. See: ${CMD} list`);
} else if (command === "list") {
  for (const f of loadSuite().files) for (const c of f.cases) console.log(`${c.name.padEnd(46)} ${f.level.padEnd(11)} ${c.description}`);
} else if (command === "--version" || command === "-v") console.log(JSON.parse(read("package.json")).version);
else if (command === undefined || command === "help" || command === "--help" || command === "-h") {
  console.log(USAGE);
  process.exitCode = command === undefined ? 2 : 0;
} else if (command.startsWith("-")) await test(parse(process.argv.slice(2))); // run.mjs [--json <file>] -- <command>
else stop(`unknown command ${command}. Did you mean: ${CMD} test ${[command, ...rest].join(" ")}\n\n${USAGE}`);
