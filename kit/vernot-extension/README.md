# VERNOT browser extension

Keeps a signed copy of an AI chat, or of any page you have open. Click the button, sign the whole page or only the text
you selected, and download a small file. If one word of the copy changes later, the check fails.

Nothing leaves your computer. The extension makes its own key (ML-DSA-44), keeps it in the browser, and reads a page only
when you click it. It asks for no access to your sites.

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
- An outside time. The date is the signer's own clock.
- Text that was not loaded, images, or text inside embedded frames. Long chats often load older messages only when you
  scroll up.
- Who owns a key. Compare the key on the "Saved pages" screen with the person, by phone for example.

Files hold the page's text in the clear. The key is stored unencrypted in the browser profile; removing the extension
deletes it and the saved pages.

## Tested

`npm test`, and `npm run test:live`, which loads the extension in a real Chromium, signs a page, downloads the file, checks
it and then changes it. That test opens the popup as a tab and gives itself access to one local page, because only a
person's click on the toolbar grants it.
