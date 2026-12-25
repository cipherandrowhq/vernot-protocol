# Chrome Web Store listing

Upload the zip of `dist` (`node build.mjs`, then zip the files inside `dist`).

| Field | Text |
|---|---|
| Name (from the manifest) | VERNOT: sign what this page says |
| Summary (from the manifest) | Keep a signed copy of an AI chat or any page. If one word of your copy changes later, it shows. |
| Category | Tools |
| Language | English |
| Icon | `static/icon-128.png` |
| Screenshots | `1-sign.png`, `2-link.png`, `3-open.png` (1280 x 800) |
| Small promo tile | `promo-440x280.png` |
| Website | https://vernot.dev |
| Support | support@vernot.dev |
| Privacy policy | https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-extension/PRIVACY.md |

## Description

Keep a signed copy of an AI chat, or of any page you have open.

Click VERNOT, choose the whole page or only the text you selected, and sign. You get a small file. If one word of the copy changes later, the check fails.

• Add a trusted time. Outside time services confirm the copy existed by then. Only a fingerprint is sent, never the text.
• Make a link. Anyone can open and check the copy, with nothing to install. The copy is locked on your computer first, so we can't read it. Links end after 30 days, or when you end them.
• Both are your choice. Without them, nothing leaves your computer.
• No account, no tracking. It reads a page only when you click it.
• Signed with ML-DSA-44, the post-quantum signature standard from NIST.

Good to know: a signed copy shows that your copy has not changed since you signed it, and which key signed it. It does not show that the site really said it. Without a trusted time, the time comes from your computer's clock. Anyone who has a link can read that copy.

Do AI agents work for your company? VERNOT Cloud lets you delegate with signed limits, set controls that stop a bad call, and give both sides receipts they can check: cipherandrow.com

Open source: github.com/cipherandrowhq/vernot-protocol

## Privacy tab

- **Single purpose:** Save a signed copy of the text of the current page, and check or share such copies later.
- **activeTab:** Reads the text of the page the user is on, only after they click the extension or press its shortcut.
- **scripting:** Runs the small function that reads that page's text and selection.
- **storage:** Keeps the signing key, the saved signed copies and the links the user made on the user's computer.
- **Remote code:** No. All code is in the package.
- **Data collected:** tick "Website content" and "Web history". When the user clicks "Make a link", a copy encrypted on their computer is stored with us for 30 days. It holds the page's text, title and address, and we don't have the key. When the user ticks "Add a trusted time", a SHA-256 fingerprint is sent. Nothing is sent otherwise. Tick nothing else.
- **Certify all three:** not sold to third parties, not used for anything unrelated to the single purpose, not used for creditworthiness or lending.

## Before uploading 0.2.0

The two extras need the server and the page first: api.vernot.dev answers `/v1/page-time`, vernot.dev/page/ is up, and the public repo holds the new PRIVACY.md. Uploading earlier gives people buttons that fail and a policy that does not match.
