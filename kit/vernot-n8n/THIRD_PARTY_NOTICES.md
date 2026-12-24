# Notices for bundled code

The MIT license in `LICENSE` covers the n8n node and credential in this package. n8n does not allow a package to install
others, so `dist/nodes/Vernot/Vernot.node.js` also contains the code below. Each part keeps its own license.

| Bundled code | License | Text |
|---|---|---|
| VERNOT SDK (`@vernotprotocol/sdk`) and the shared signing step (`kit/shared`), CIPHERANDROW LLC | Apache 2.0 | `licenses/vernot-sdk-LICENSE.txt`, `licenses/vernot-sdk-NOTICE.txt` |
| `@noble/hashes`, `@noble/curves`, `@noble/post-quantum`, Paul Miller | MIT | `licenses/noble-LICENSE.txt`, `licenses/noble-post-quantum-LICENSE.txt` |

The build stops if anything else is bundled (`build.mjs`).
