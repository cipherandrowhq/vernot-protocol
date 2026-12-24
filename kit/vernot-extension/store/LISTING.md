# Chrome Web Store listing

Upload the zip of `dist` (`node build.mjs`, then zip the files inside `dist`).

| Field | Text |
|---|---|
| Name (from the manifest) | VERNOT: sign what this page says |
| Summary (from the manifest) | Keep a signed copy of an AI chat or any page. If one word of your copy changes later, it shows. |
| Category | Tools |
| Language | English |
| Icon | `static/icon-128.png` |
| Screenshots | `1-sign.png`, `2-saved.png`, `3-check.png` (1280 x 800) |
| Small promo tile | `promo-440x280.png` |
| Website | https://vernot.dev |
| Support | support@vernot.dev |
| Privacy policy | https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-extension/PRIVACY.md |

## Description

Keep a signed copy of an AI chat, or of any page you have open.

Click VERNOT, choose the whole page or only the text you selected, and sign. You get a small file. If one word of the copy changes later, the check fails.

• Nothing leaves your computer. No account, no tracking.
• It reads a page only when you click it.
• Anyone can check a file: drop it on the Saved pages screen, or use the free open source SDK.
• Signed with ML-DSA-44, the post-quantum signature standard from NIST.

Good to know: a signed copy shows that your copy has not changed since you signed it, and which key signed it. It does not show that the site really said it, and the time comes from your computer's clock.

Open source: github.com/cipherandrowhq/vernot-protocol

## Privacy tab

- **Single purpose:** Save a signed copy of the text of the current page, and check such copies later.
- **activeTab:** Reads the text of the page the user is on, only after they click the extension or press its shortcut.
- **scripting:** Runs the small function that reads that page's text and selection.
- **storage:** Keeps the signing key and the saved signed copies on the user's computer.
- **Remote code:** No. All code is in the package.
- **Data collected:** None is sent off the device. If the form counts data handled only on the device, tick "Website content" and say it stays on the device.
- **Certify all three:** not sold to third parties, not used for anything unrelated to the single purpose, not used for creditworthiness or lending.
