// The blog's cover pictures (assets/covers/, drawn by covers3d/): one per topic, no words in them, light and dark.
import { topicOf } from "./blog-index.mjs";

// Posts shown side by side under "Start here" that would otherwise share their topic's picture.
const OWN = { "why-ai-agents-need-signed-messages": "controls", "vernot-vs-vernot-cloud": "cloud", "signed-receipts-for-ai-agents-compared": "compliance" };
export const coverOf = slug => OWN[slug] || topicOf(slug);
/** The picture itself. Decorative: the title beside it says what it is about. */
export const cover = (id, cls = "") => `<span class="cover${cls ? " " + cls : ""}" aria-hidden="true"><img class="cv-lt" src="/assets/covers/${id}.webp" width="1440" height="720" alt="" loading="lazy" decoding="async"><img class="cv-dk" src="/assets/covers/${id}-dark.webp" width="1440" height="720" alt="" loading="lazy" decoding="async"></span>`;
