# VERNOT browser extension

Keeps a signed copy of an AI chat, or of any page you have open. Click the button, sign the whole page or only the text
you selected, and download a small file. If one word of the copy changes later, the check fails.

Signing and checking happen on your computer. The extension makes its own key (ML-DSA-44), keeps it in the browser, and
reads a page only when you click it. It asks for no access to your sites.

Two extras send something, and only when you choose them:

- **Trusted time.** Sends VERNOT a fingerprint of the copy, never the text. Outside time services sign it, which shows the
  copy existed by then. The answer is kept in the file and is checked with no connection.
- **A link.** Locks the copy on your computer and stores the locked copy with VERNOT for 30 days. The key is only in the
  link, so we can't read it. Anyone with the link can open and check the copy, with nothing to install. End it early on the
  "Saved pages" screen.

[Privacy](PRIVACY.md) says what is sent and kept.

## Try it

```sh
node build.mjs
```

In Chrome, open `chrome://extensions`, switch on Developer mode, choose "Load unpacked" and pick `dist`. Open a page and
click VERNOT, or press Alt+Shift+V.

Check a file on the extension's "Saved pages" screen, or with the SDK and no extension:

```js
const { records, publicKey } = JSON.parse(readFileSync("chat.vernot.json", "utf8"));
(await verifyTrail(records, [keyRecordFromJson(publicKey)])).ok;
```

## What it does not show

- That the site really said it. The person who signs could have edited the page first. It shows the copy has not changed
  since, and which key signed it.
- When it was signed, except by the signer's own clock. A trusted time shows only that the copy existed by then.
- Text that was not loaded, images, or text inside embedded frames. Long chats often load older messages only when you
  scroll up.
- Who owns a key. Compare the key on the "Saved pages" screen with the person, by phone for example.

Files hold the page's text in the clear, and so does a link for anyone who has it. The key is stored unencrypted in the browser profile; removing the extension
deletes it and the saved pages.

## Tested

`npm test`, and `npm run test:live`, which loads the extension in a real Chromium, signs a page, downloads the file, checks
it and then changes it. That test opens the popup as a tab and gives itself access to one local page, because only a
person's click on the toolbar grants it.
