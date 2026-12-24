# Browser agent action trail: sign every click, typed value and form submit

**Problem:** a browser or computer-use agent signs in, fills forms and clicks Pay, and later you cannot show what it did or why.
**What this does:** each navigate, click, typed value and submit is signed with the agent's stated reason and a hash of the screen before and after, in one hash-chained trail. Typed passwords, one-time codes and card numbers are never signed or kept.

Status: `@vernotprotocol/browser` 0.1.0 on npm. Tested with a fake page and headless Chromium on a local page, not with a model on a real site. It records; it does not stop a click.

```ts
import { createIdentity } from "@vernotprotocol/sdk";
import { signedPage } from "@vernotprotocol/browser";

const sp = signedPage(page, { agent: await createIdentity(), stamp: "ends" });   // page: Playwright, Stagehand or Browserbase
await sp.goto("https://shop.example/login", { why: "Open the login page to check the order" });
await sp.submit({ fields: [{ selector: "#email", value: email }, { selector: "#pw", value: password }], submit: "#go" }, { why: "Sign in" });
await sp.click("#orders", { why: "Open the order list" });
const { report, records, shareable } = await sp.finish("2 orders found");   // seals and checks the trail
```

Guide: https://vernot.dev/blog/signed-browser-agent-actions-playwright-computer-use.html
