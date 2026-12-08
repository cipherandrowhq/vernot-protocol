// Tap-or-hover explanations for terms a reader may ask about ("What is a stamp?"), shared by
// vernot.dev and cipherandrow.com. Page bodies carry __TIP:key__ right after the term; the build
// swaps it for a small (i) button; site.js adds its note. __MORE:key__ becomes a visible "Learn more" link.
// Translations: i18n/tips/<code>.json, { ui, tips: { key: { term, text, src } } }; `src` is the
// fingerprint of the English below, so an English change shows up as stale.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

// `more` starts with "cloud:" (cipherandrow.com) or "proto:" (vernot.dev).
export const TIPS = {
  stamp: { term: "Stamp", text: "Our countersignature on a signed message. We check the signature and the key, then sign the result with our own key and the time. Anyone can check it later without asking us.", more: "cloud:/faq.html#stamp" },
  receipt: { term: "Receipt log", text: "Every stamp goes into a log that nobody can quietly edit, us included. Your receipt comes with a proof that it is in the log, and it checks offline.", more: "cloud:/faq.html#receipt" },
  registry: { term: "Key registry", text: "Where your partners look up your agents' public keys. When you revoke a key, the revocation feed tells every checker at once.", more: "cloud:/vernot-cloud.html#registry" },
  ruleset: { term: "Rule set", text: "The checks we run before stamping, such as which agents may send which kinds of message, and to whom.", more: "cloud:/vernot-cloud.html#stamps" },
  blind: { term: "Blind stamping", text: "You send only a fingerprint of the signed message and its signature, never the content. We still prove who signed it and when.", more: "cloud:/vernot-cloud.html#blind" },
  anchoring: { term: "Timestamp anchoring", text: "Every hour, a fingerprint of the whole receipt log is recorded with outside public timestamp services, so not even we could rewrite it without it showing. Not live yet.", more: "cloud:/vernot-cloud.html#log" },
  scoring: { term: "Message scoring", text: "An optional 0 to 100 risk score for each stamped message: prompt injection phrases, risky promises, leaked reasoning and bad links. Rule based, no AI model, and kept apart from the signature checks.", more: "cloud:/faq.html#message-scoring" },
  witness: { term: "Independent witnesses", text: "Outside parties who also sign our log checkpoints, so you would not have to trust us alone. Planned, not live yet.", more: "cloud:/vernot-cloud.html#log" },
  checkpoint: { term: "Checkpoint", text: "Our signature over the whole receipt log at one moment. Once you have seen a checkpoint, no receipt under it can be removed or backdated without it showing.", more: "cloud:/vernot-cloud.html#log" },
  seat: { term: "Seat", text: "One person on your team who can sign in to the VERNOT Cloud dashboard. Agents and API keys do not use seats.", more: "" },
  sso: { term: "Single sign-on (SSO)", text: "Your team signs in with your company login, such as Okta, Microsoft Entra ID or Google Workspace, instead of email links.", more: "" },
  scim: { term: "User provisioning (SCIM)", text: "When someone joins or leaves in your company directory, they are added to or removed from VERNOT Cloud automatically.", more: "" },
  gateway: { term: "Self-hosted gateway", text: "A free program you run next to your own services. It signs and checks their traffic for them, so you do not have to change their code.", more: "cloud:/vernot-cloud.html#gateway" },
  retention: { term: "Retention", text: "How long we keep your receipts. Every plan keeps them 7 years; this add-on keeps them longer.", more: "" },
  kmskey: { term: "Key in a cloud KMS", text: "Your agent's signing key is made and kept inside a cloud key service (KMS), so the private key never leaves its secure hardware.", more: "" },
  mldsa: { term: "ML-DSA", text: "The post-quantum signature standard NIST published in 2024 (FIPS 204). VERNOT signs with ML-DSA-44 by default.", more: "cloud:/faq.html#quantum-safe" },
  // Dashboard only (English).
  overage: { term: "Overage", text: "Stamps past your plan keep working and are billed at your normal rate, up to the monthly spending cap you set. With overage off, stamps pause at your limit.", more: "" },
};

// Where the visible "Learn more" links go (faq.html anchors are the FAQ entry ids on cipherandrow.com).
export const MORE = {
  scoring: "cloud:/faq.html#message-scoring",
  sandbox: "cloud:/faq.html#sandbox",
  pilots: "cloud:/integration-review.html#pilots",
};

export const TIP_UI_EN = { info: "what is this?", more: "Learn more" };
export const tipSrc = key => createHash("sha256").update(JSON.stringify([TIPS[key].term, TIPS[key].text])).digest("hex").slice(0, 12);

const DIR = new URL("../i18n/tips/", import.meta.url);
const cache = {};
export function loadTips(code) {
  if (!code || code === "en") return { ui: TIP_UI_EN, tips: {} };
  if (!cache[code]) {
    const f = new URL(`${code}.json`, DIR);
    cache[code] = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : { ui: {}, tips: {} };
  }
  return cache[code];
}
// A translated tip is used only while it matches the English it was made from.
export function tipFor(key, code) {
  const t = loadTips(code).tips[key];
  return t && t.src === tipSrc(key) ? t : TIPS[key];
}

const escA = s => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const href = (more, site, other) => !more ? "" : more.startsWith(site + ":") ? more.slice(site.length + 1) : other + more.slice(more.indexOf(":") + 1);

// site: "cloud" or "proto"; other: the other site's origin, for cross-site links.
export function renderTips(html, { lang = "en", site, other }) {
  const L = loadTips(lang), ui = { ...TIP_UI_EN, ...(L.ui || {}) };
  let i = 0;
  return html
    .replace(/__TIP:([a-z]+)__/g, (_, key) => {
      if (!TIPS[key]) throw new Error(`unknown tip ${key}`);
      const t = tipFor(key, lang), id = `tip-${key}-${++i}`, h = href(TIPS[key].more, site, other);
      // The note itself is built by site.js from these attributes, so page text, Markdown and search stay clean.
      return `<span class="tip"><button type="button" class="tip-b" aria-expanded="false" aria-controls="${id}" aria-label="${escA(t.term)}: ${escA(ui.info)}" data-term="${escA(t.term)}" data-text="${escA(t.text)}"${h ? ` data-href="${escA(h)}" data-more="${escA(ui.more)} →"` : ""}><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9.5"/><path d="M12 11v6"/><circle cx="12" cy="7.6" r=".6"/></svg></button></span>`;
    })
    .replace(/__MORE:([a-z]+)__/g, (_, key) => {
      if (!MORE[key]) throw new Error(`unknown Learn more link ${key}`);
      return `<a class="more-link" href="${href(MORE[key], site, other)}">${ui.more} →</a>`;
    });
}
// Markdown, search and word counts leave the buttons out.
export const stripTips = s => s.replace(/__(TIP|MORE):[a-z]+__/g, "");
