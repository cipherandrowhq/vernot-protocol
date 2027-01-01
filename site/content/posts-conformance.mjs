// Post: the conformance suite in one command (conformance/package.json). Shown with SITE.conformanceCli.
// No outside implementation is claimed: say so only once one is listed.
import { SITE } from "./site.mjs";

const REPO = SITE.repo || "https://github.com/cipherandrowhq/vernot-protocol";
const pre = s => `<pre><code>${s.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`;

export const CONFORMANCE_POSTS = SITE.conformanceCli ? [
{
  slug: "test-your-vernot-implementation-one-command",
  title: "Test your VERNOT implementation with one command",
  seoTitle: "Test a VERNOT implementation in Rust, Go, Swift or any language with one command",
  description: "npx @vernotprotocol/conformance test runs the VERNOT conformance suite against a program or a URL, in any language, with nothing to clone. What it checks, how to write the adapter and how to read the result.",
  summary: "Writing VERNOT in Rust, Go or Swift? One command says what passes, what fails and why.",
  date: "2027-01-01",
  tldr: `<p>Run <code>npx @vernotprotocol/conformance test ./my-adapter</code>, or give it a URL. It sends your code the cases of the VERNOT conformance suite and reports each area as pass or fail, with the section of the spec behind every failure. You need Node 20 or newer to run it. Your code can be in any language.</p>`,
  faq: [
    ["Which languages can I test?", "Any. Your code sits behind a small program that reads and writes JSON lines, or behind a URL that answers POST requests."],
    ["Do I have to clone the repo?", "No. The package holds the runner and every case."],
    ["Can I run it in CI?", "Yes. The exit code is 0 when it passes, 1 when a case or a required area fails and 2 when the suite could not run. --json writes a report."],
    ["Does a pass mean my code is secure?", "No. It means your code gave the right answer to these cases. It is not an audit, and the result is your own statement: there is no fee and no mark."],
  ],
  body: `
<h2>Run it</h2>
${pre(`npx @vernotprotocol/conformance test ./my-adapter
npx @vernotprotocol/conformance test python3 adapter.py
npx @vernotprotocol/conformance test http://localhost:8080/`)}
<p>A Go program that so far only checks Merkle inclusion proofs gets this:</p>
${pre(`  verify                 required      0/20  not offered
  merkle.inclusion       required     21/21  pass
  merkle.consistency     required      0/13  not offered
  checkpoint.verify      required      0/6  not offered
  receipt_header.parse   recommended   0/12  not offered
  ...

3 required area(s) did not pass.`)}
<p>So you can start with one area and add the rest. An implementation conforms when every required area passes.</p>

<h2>Write the adapter</h2>
<p>The adapter is a small program around your code. Each line it reads is one case. Each line it writes is one answer.</p>
${pre(`import json, sys

for line in sys.stdin:
    req = json.loads(line)                     # {"id", "op", "input"}
    if req["op"] == "merkle.inclusion":
        answer = {"result": {"valid": my_check(req["input"])}}
    else:
        answer = {"unsupported": True}         # not built yet
    print(json.dumps({"id": req["id"], **answer}), flush=True)`)}
<p>If your code is a service, answer the same JSON over POST instead. Use a test copy: an adapter trusts the keys and the clock it is sent. The <a href="${REPO}/blob/main/conformance/README.md">README</a> has a full starter you can copy and lists what each area sends.</p>

<h2>When a case fails</h2>
<p>The report names the case, the spec section, the right answer and yours. To see what was sent:</p>
${pre(`npx @vernotprotocol/conformance show verify/nq2-valid
npx @vernotprotocol/conformance test --only verify/nq2-valid ./my-adapter`)}

<h2>What it checks</h2>
<p>Two implementations of a signing protocol must refuse the same messages, not only accept the same ones. So most cases are about refusing: replays, revoked keys, old messages, changed bytes, proofs that don't add up. <a href="/test-vectors.html#areas">The full list</a>. Our TypeScript and Python code run the same cases.</p>
<p>Passed the whole suite? <a href="${REPO}/issues/new?template=implementation.yml">List your implementation</a>.</p>`,
},
] : [];
