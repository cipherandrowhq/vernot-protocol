# @vernotprotocol/browser

A signed, checkable record of what a browser or computer-use agent did: each navigate, click, typed value and
form submit, the agent's stated reason, and a hash of the screen before and after, in one hash-chained trail.
Each record is signed with ML-DSA-44; with a stamper, Vernot Cloud adds a receipt that the trail existed at a given time.

Guide: [Sign browser and computer-use agent actions](https://vernot.dev/blog/signed-browser-agent-actions-playwright-computer-use.html)

It signs and stamps. It does not hold, approve or block an action: holds, approvals,
kill and rollback are Vernot Cloud (the paid gateway) features.

## Try it

```sh
npm install @vernotprotocol/browser @vernotprotocol/sdk
```

Runs as is, with no account and no network: it signs, checks and prints.

```js
import { createIdentity } from "@vernotprotocol/sdk";
import { signedPage } from "@vernotprotocol/browser";

// Any Playwright-style page works; this stand-in keeps the example free of a browser download.
let step = 0;
const page = {
  goto: async () => { step++; }, click: async () => { step++; }, fill: async () => { step++; },
  screenshot: async () => new TextEncoder().encode("screen" + step), url: () => "https://shop.example/orders",
};
const sp = signedPage(page, { agent: await createIdentity() });
await sp.goto("https://shop.example/orders", { why: "Open the order list" });
await sp.click("#order-1", { why: "Open the first order" });
const { report, records } = await sp.finish("1 order found");
console.log("trail ok:", report.ok, "| records:", records.length);
```

## Playwright (also Stagehand, Browserbase)

```ts
import { createIdentity } from "@vernotprotocol/sdk";
import { signedPage } from "@vernotprotocol/browser";

const sp = signedPage(page, { agent: await createIdentity(), stamper /* optional, Vernot Cloud */, stamp: "ends" });
await sp.goto("https://shop.example/login", { why: "Open the login page to check the order" });
await sp.submit({ fields: [{ selector: "#email", value: email }, { selector: "#pw", value: password }], submit: "#go" }, { why: "Sign in" });
await sp.click("#orders", { why: "Open the order list" });
const { report, records, shareable } = await sp.finish("2 orders found");   // seals and checks the trail
```

Anything with a Playwright-style `Page` works (`goto`, `click`, `fill`, `screenshot`, `url`). Stagehand and
Browserbase give you one; see `examples/stagehand.ts`.

## Computer use (screen and coordinates)

```ts
const c = new SignedComputer({ agent, screenshot: takeScreenshot, execute: runAction, isSecret: (a) => passwordHasFocus() });
const result = await c.run(toolUse.input, { why: "Focus the search box" });   // in place of your executor
```

`examples/computer-use.ts` shows the loop with Anthropic's computer tool. The executor is yours; this signs around it.

## What is signed, and what is not

| In the clear (anyone with the trail sees it) | Digested (kept beside the record on your machine, dropped from the shareable copy) | Never signed or kept |
|---|---|---|
| action kind (`browser.click`), the agent's `why`, screenshot SHA-256 before and after, whether it errored | URL (secret query values and fragment already replaced), selector, typed text, error text | passwords, one-time codes, card numbers, and anything you mark `secret: true` |

- A field is a secret when its `type` is `password`, its `autocomplete` is a password, one-time code or card hint,
  or its name, id or label looks like one (`pass`, `otp`, `cvv`, `card`, `token`, ...). The record says only
  that a secret was typed: no value, no length, no hash. This is a guess from the field's attributes. For anything
  it can miss, pass `secret: true`. In computer use the harness must say it (`isSecret`).
- `why` is the agent's own words, truncated to 500 characters, signed in the clear. It proves the agent said
  it, not that it is true. Do not let a model paste a secret into it.
- Screenshots are hashed, never stored. Pass `onScreenshot` to keep the images; a hash only helps if you keep the
  image, and the same screen can render to different bytes.
- `readActions(shareable, keys)` reads a trail back as one line per record: action, why, screenshot hashes.
- `finish()` seals the trail. `verifyTrail` fails if a record is edited, removed or reordered, or a kept value is changed.

## What a stamp adds

With a `stamper` (Vernot Cloud), `stamp: "ends"` stamps the first and the closing record; the closing one chains to
every record before it. `"best_effort"` stamps every record; `"required"` refuses an action whose stamp failed.
A receipt shows the trail existed at that time. It does not show the page or the screenshot was genuine.

## Limits

- Not run against a model driving a real site. Tested with a fake page and a real headless Chromium on a `data:` page.
- Anthropic's computer-use tool and OpenAI's run inside the model API: this signs your executor's side, not the model's.
- A signed record is not a control. For a trail you can act on before the click, use the paid gateway.
- Overhead (red-team bench, `test/bench/bench.ts`, 4-core cloud VM, headless Chromium, local pages): a signed `fill` took
  about 80 ms against 5 ms bare, a signed `click` about 103 ms against 34 ms. Two screenshots are about 50 ms of that; the
  rest is ML-DSA signing (about 94 actions a second with no screenshot). Verifying a 1,000-action trail took about 4 s.
- Bounds: 10,000 actions per trail (`maxActions`), screenshots over 32 MiB or slower than 10 s are recorded as
  `unavailable` (`maxScreenshotBytes`, `screenshotTimeoutMs`), URLs cut at 2,048 characters, other strings at 8,192.
- Also hidden from the trail: text shaped like a key, a JWT, a Bearer header or a Luhn-valid card number, wherever it
  is typed, and the same text in the `why`, errors and page titles. A field whose attributes cannot be read counts as
  a secret. Free text a person types that looks like none of these (a PIN in a note box) is still kept locally.
- In the clear on a record: `source` (user, agent, page), `tab`, URL scheme, the origin the page ended on (punycode for
  look-alike hosts, flagged `idn`) and whether a redirect crossed origins. Turn that off by not using `goto`; the full
  chain is in the kept values. `observe(text, { source: "page" })` records what the agent read as page data.
- `runId` signs your run id into every record; `readActions(..., { trailId, head })` refuses a valid trail from another run.
- Not tested: a model driving a real site, real Claude computer-use or Stagehand/Browserbase sessions, pixels that show
  a typed secret (a screenshot hash does not hide a password shown on screen; kept images do), a field that changes its
  type after the check, and iframes other than through Playwright's `enter-frame` selector.
