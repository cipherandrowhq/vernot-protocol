// Post for the browser and computer-use kit (kit/vernot-browser, 0.1.0).
// Open wrapper: signs and stamps only. Tested with a fake page and headless Chromium on a data: page; no model run on a real site.
import { SITE } from "./site.mjs";

const d = SITE.postDate;
const REPO = SITE.repo || "/sdks.html";

export const BROWSER_POSTS = [
{
  slug: "signed-browser-agent-actions-playwright-computer-use",
  title: "A signed record of every click your browser agent makes",
  seoTitle: "Sign browser and computer-use agent actions: Playwright, Stagehand, Claude computer use | VERNOT",
  description: "Sign each navigate, click, typed value and form submit of a browser or computer-use agent, with the agent's reason and a screenshot hash before and after, into one trail. Passwords are never signed.",
  summary: "Every action, why the agent did it, and what the screen looked like before and after, signed into one trail you can hand over without handing over the passwords.",
  date: d,
  tldr: `<p>A browser agent logs in, fills a form and clicks Pay, and later someone asks what it actually did and why. A normal log is your own word. <code>@vernotprotocol/browser</code> wraps a Playwright-style page, or a computer-use loop, and signs each action with ML-DSA-44 into one hash-chained trail: what it did, the reason the agent gave, and a SHA-256 of the screen before and after. Typed passwords, one-time codes and card numbers are never signed or kept. With Vernot Cloud the trail is also stamped, so it carries a receipt that it existed at that time. It records. It does not stop a click.</p>`,
  faq: [
    ["Does this stop my agent from doing something risky?", "No. It signs and records each action. Holding, approving or blocking a click is an agent control and runs in your own gateway."],
    ["What happens to passwords?", "A password field, one-time code, card number or anything you mark secret is never signed, digested or kept. The record says only that a secret was typed: no value, no length, no hash. Fields are recognised from their type, autocomplete hint, name, id and label, which is a guess; mark anything it could miss as secret."],
    ["What is the screenshot hash good for?", "It is the SHA-256 of the screenshot taken just before and just after each action. If you keep the image you can show it matches what was signed; the trail does not store images. It does not prove the page was genuine, and the same screen can render to different bytes, so keep the image you hashed."],
    ["Is the agent's reason true?", "Not necessarily. The why is what the agent said, signed in the clear, cut to 500 characters. The signature proves it was said at that point in the trail, not that it was the real cause."],
    ["Does it work with Claude computer use, Stagehand and Browserbase?", "It signs around a page object (Playwright, and Stagehand or Browserbase pages that expose the same calls) or around the executor of a computer-use loop. We ran it on Playwright with headless Chromium. The Stagehand and computer-use examples are written but were not run against those services."],
    ["Is this published?", "Yes, on npm as @vernotprotocol/browser, version 0.1.0. Treat it as new."],
  ],
  body: `
<h2>What gets signed</h2>
<p>Each action is two signed records: the call, written before the action runs, and the result, written after. They sit in one trail where each record points at the one before it, so a removed, edited or reordered record fails the check.</p>
<div class="scroll"><table><thead><tr><th scope="col">Action</th><th scope="col">What the record holds</th></tr></thead><tbody>
<tr><td>Navigate</td><td>URL (secret-looking query values and any fragment replaced), the page address and title after</td></tr>
<tr><td>Click</td><td>The selector, the page address after</td></tr>
<tr><td>Type</td><td>The selector and the text, or only "a secret was typed"</td></tr>
<tr><td>Form submit</td><td>Every field with secrets redacted, the submit control, as one action with one before and after screenshot</td></tr>
<tr><td>Computer-use action</td><td>Click coordinates, typed text (redactable), key presses</td></tr>
</tbody></table></div>
<p>On every action, in the clear: the kind of action, the reason the agent gave, and the SHA-256 of the screenshot before and after. The URL, selector and typed text are signed as salted digests. The values stay beside the record on your machine, and the copy you share has them removed and still verifies.</p>

<h2>Playwright</h2>
<pre><code>import { createIdentity } from "@vernotprotocol/sdk";
import { signedPage, readActions } from "@vernotprotocol/browser";

const sp = signedPage(page, { agent: await createIdentity(), stamper, stamp: "ends" });
await sp.goto("https://shop.example/login", { why: "Open the login page to check the order" });
await sp.submit({
  fields: [{ selector: "#email", value: email }, { selector: "#pw", value: password }],
  submit: "#go",
}, { why: "Sign in" });
const { report, shareable, keys } = await sp.finish("2 orders found");
await readActions(shareable, keys);   // one line per record: action, why, screenshot hashes</code></pre>
<p><code>stamper</code> is optional. With it, <code>stamp: "ends"</code> has Vernot Cloud stamp the first and the closing record, and the closing record chains to all the rest, so two receipts cover the trail.</p>

<h2>Computer use</h2>
<p>A screen-driven agent sends coordinates and keystrokes, and it cannot tell you which field has focus. So the wrapper goes around your executor, and you tell it when typed text is secret:</p>
<pre><code>const c = new SignedComputer({ agent, screenshot, execute: runOnVm, isSecret: () => passwordFieldHasFocus() });
await c.run(toolUse.input, { why: modelTextBeforeTheCall });</code></pre>

<h2>What we ran</h2>
<ul>
<li>Ten tests: a fake page and a real headless Chromium on a <code>data:</code> page with a login-style form. The password appears nowhere in the records or the kept values. An edited typed value fails with a digest mismatch, and a removed record fails the chain.</li>
<li>Overhead on one machine, 4 cores: a signed <code>fill</code> took about 90 ms against 7 ms bare. About 66 ms of that is the two screenshots. Leave out the screenshot function to drop the hashes and most of the cost.</li>
</ul>

<h2>Honest limits</h2>
<ul>
<li>It records. It does not hold, approve or block an action. Those are agent controls, which run in your own gateway.</li>
<li>Not run with a model driving a real website, and not run against Browserbase, Stagehand or the computer-use API.</li>
<li>Secret detection reads field attributes. It will miss a password in a plain text box with an innocent name. Mark it secret.</li>
<li>Anthropic's and OpenAI's computer-use tools run inside the model API. This signs what your side executed, not what the model decided internally.</li>
<li>A trail proves what your code was asked to do and when. It does not prove the page content was true or that a click had the effect the agent wanted.</li>
<li>The package is new, at version 0.1.0.</li>
</ul>
<p>Source: <a href="${REPO}">the open repository</a>, <code>kit/vernot-browser</code>. All integrations in one place: <a href="/integrations.html#browser">Integrations</a>.</p>
<p class="small">VERNOT is not yet at 1.0 and has had internal review only, no outside audit yet.</p>`,
},
];
