# Privacy: VERNOT browser extension

The extension sends nothing anywhere unless you ask it to. Signing, saving and checking all happen on your computer.

- It reads the text of a page only when you click it, and only that page.
- What you sign (the text, the page's title and address, the time), the signing key and the links you make are kept in this
  browser's own storage on your computer. They are stored unencrypted in your browser profile.
- Files leave your computer only when you download and send them yourself. They hold the page's text in the clear.
- Delete a saved page on the "Saved pages" screen. This also ends its link, if it has one. Removing the extension deletes
  the key and every saved page.

## Two extras that send something, only when you choose them

**Trusted time** (version 0.2.0 and later, off until you tick it). The extension sends VERNOT a fingerprint (SHA-256) of
the signed copy. VERNOT passes it to outside time services, today FreeTSA, DigiCert or Sectigo, which sign the time they
saw it. The page's text, title and address are not sent, and can't be worked out from the fingerprint. We don't keep it.

**Link** (version 0.2.0 and later, made only when you click "Make a link"). The extension locks the signed copy on your
computer (AES-256) and sends VERNOT the locked copy. The key is only in the link, after the `#`, a part browsers do not
send to a website. So we can't read the copy. Anyone who has the whole link can.

- We keep the locked copy for 30 days, then it is deleted. End the link sooner on the "Saved pages" screen. It can take a
  minute to stop everywhere.
- Someone who opened the link may have saved the file. Ending the link does not take that back.
- Removing the extension does not end your links. They end after 30 days, or end them first.

For both, and when someone opens a link, our server sees a network address, as any website does. We use it to limit how
often these can be used. Our server logs can show an address next to the id of a link. The id does not show what the link
holds.

## What we never do

No accounts, analytics, ads or tracking. We don't sell or share what the extension handles, use it for anything but these
features, or use it to decide credit. Our use of it follows the Chrome Web Store User Data Policy, including the Limited
Use requirements.

Questions, or a link to report: support@vernot.dev. VERNOT is made by CIPHERANDROW LLC.
