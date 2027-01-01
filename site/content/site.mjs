import { readFileSync } from "node:fs";
import { address } from "../i18n/hosts.mjs";
// Site-wide settings. Contact is sales@cipherandrow.com; users with problems write to support@vernot.dev.
// VERNOT Cloud access terms (stage, free plan, sandbox, key lifetimes): one file shared with the worker,
// src/vernot/portal/cloud-terms.json. Pages read the numbers from here; never type them into copy.
export const TERMS = JSON.parse(readFileSync(new URL("../../src/vernot/portal/cloud-terms.json", import.meta.url), "utf8"));
export const SITE = {
  name: "VERNOT",
  longName: "VERNOT (Verified Notation)",
  byline: "by Cipher & Row",
  url: process.env.SITE_URL || "https://vernot.dev",
  contact: process.env.CONTACT_EMAIL || "sales@cipherandrow.com",
  security: "security@cipherandrow.com",
  // Public status page (Better Stack). Unset until it exists; status links are hidden while unset.
  status: (process.env.STATUS_URL || "").replace(/\/$/, ""),
  // The open repo. Linked only in the launch build: it stays private until launch.
  repo: process.env.LAUNCH === "1" ? (process.env.REPO_URL || "https://github.com/cipherandrowhq/vernot-protocol").replace(/\/$/, "") : "",
  // The VERNOT Cloud dashboard: sign in and sign up (email link or Google). Linked from the header.
  portal: address("PORTAL_URL"),
  // VERNOT Cloud, the paid service, lives on the Cipher & Row site (site/cipherandrow).
  cloud: address("CLOUD_URL"),
  // Press goes to the sales inbox.
  press: process.env.PRESS_EMAIL || "sales@cipherandrow.com",
  launch: process.env.LAUNCH === "1",
  // Launch features (blind stamping, self-hosted gateway, delegation grants) and their posts. On since the
  // 0.2.0 release; LAUNCH_FEATURES=0 (or empty) turns them off.
  features: (process.env.LAUNCH_FEATURES ?? "1") === "1",
  // Hourly anchoring of the VERNOT Cloud log to outside timestamp services (same env as site/cipherandrow). On by default.
  anchoring: process.env.ANCHORING !== "0", // live on the production worker since 13 Dec 2026 (api.vernot.dev/api/vernot/anchors); ANCHORING=0 hides the claim
  // Items that landed with the 0.2.0 release (approval records, model provenance). On by default; VERNOT_V020=0 hides them.
  v020: (process.env.VERNOT_V020 ?? "1") === "1",
  // Agent controls (Phase 2, paid). Same env as site/cipherandrow; its pages there also need CLOUD_OPEN=1.
  agentControls: process.env.AGENT_CONTROLS !== "0",
  // Items that ship with SDK 0.6.0 (Robots, drones and field systems page and posts). On from the 0.6.0 release; VERNOT_V060=0 turns it off.
  v060: process.env.VERNOT_V060 !== "0",
  // Grok / xAI API adapter (vernot.xai, withVernotGrok, create-vernot-app --grok): its page and post. On from the
  // 0.7.0 release; VERNOT_V070=0 turns it off (VERNOT_V070_GROK=1 keeps it alone).
  v070Grok: process.env.VERNOT_V070 !== "0" || process.env.VERNOT_V070_GROK === "1",
  // What ships with SDK 0.7.0: proof packages, key custody, file timestamps, several approvers, CNSA 2.0 mapping (sdk-070.mjs,
  // posts-070.mjs). On from the 0.7.0 release; VERNOT_V070=0 turns it off.
  v070: process.env.VERNOT_V070 !== "0",
  // The check kit in scheduled exports (check-kit.mjs). Set VERNOT_CHECK_KIT=1 here once the worker has it on.
  checkKit: process.env.VERNOT_V070 !== "0" && process.env.VERNOT_CHECK_KIT === "1",
  // Vercel AI SDK model middleware (vernotModel: signs each model step's answer): its section on /vercel-ai-sdk.html and its post. On from
  // the 0.7.0 release; VERNOT_V070=0 turns it off (VERNOT_V070_VERCEL=1 keeps it alone).
  v070Vercel: process.env.VERNOT_V070 !== "0" || process.env.VERNOT_V070_VERCEL === "1",
  // langchain-vernot package (kit/langchain-vernot): its guide at /langchain.html, its post and its integrations row. On from
  // langchain-vernot 0.1.0; VERNOT_V070_LANGCHAIN=0 turns it off.
  v070Langchain: process.env.VERNOT_V070_LANGCHAIN !== "0",
  // Haystack, Dify, Flowise, Langflow, Pi and the rest (posts-fw/more-tools.mjs): their post and integrations cards. On from
  // the 0.7.2 release; VERNOT_MORE_TOOLS=0 turns it off.
  moreTools: process.env.VERNOT_MORE_TOOLS !== "0",
  // LeRobot, Isaac Lab, Viam, Formant and DJI adapters: page, post and integrations cards. On from vernot-evidence 0.2.0;
  // VERNOT_ROBOT_PLATFORMS=0 turns it off.
  robotPlatforms: process.env.VERNOT_ROBOT_PLATFORMS !== "0",
  // Dropped connections (fileStampStore, onConnection, late receipts in the dashboard): page, post and FAQ answer. On since
  // package 0.7.10; VERNOT_DROPPED_CONNECTIONS=0 takes them out.
  droppedConnections: process.env.VERNOT_DROPPED_CONNECTIONS !== "0",
  // The conformance suite as a package (npx @vernotprotocol/conformance): the command on /test-vectors.html, its post, llms.txt and
  // What's new. On since the package went on npm (1 Jan 2027); VERNOT_CONFORMANCE_CLI=0 turns it off.
  conformanceCli: process.env.VERNOT_CONFORMANCE_CLI !== "0",
  // Claude Managed Agents guide, post and dashboard choice. On from the 0.7.9 release; VERNOT_MANAGED_AGENTS=0 turns it off.
  managedAgents: process.env.VERNOT_MANAGED_AGENTS !== "0",
  // Account recovery page, post and links. On since the worker has VERNOT_RECOVERY=1 (30 Dec 2026); VERNOT_RECOVERY_PAGES=0 turns it off.
  recovery: process.env.VERNOT_RECOVERY_PAGES !== "0",
  // VERNOT Cloud API (api.vernot.dev) answering. Off = llms.txt, openapi.json and the api-catalog say it opens
  // with VERNOT Cloud and list no endpoints for agents to call (Jack, 8 Dec 2026). Set CLOUD_API_LIVE=1 when it is up.
  apiLive: process.env.CLOUD_API_LIVE === "1",
  // VERNOT Cloud open for self sign up (see site/cipherandrow). Off = waitlist.
  // A launch build is open unless CLOUD_OPEN=0 (John, 20 Dec 2026), same rule as site/cipherandrow.
  cloudOpen: (process.env.CLOUD_OPEN ?? (process.env.LAUNCH === "1" ? "1" : "0")) === "1",
  // Sign in link in the header, to the Cloud dashboard. Off unless PORTAL_LINKS=1, as on cipherandrow.com
  // (John, 20 Dec 2026: no sign up or sign in links; customers go to dash.vernot.dev directly).
  portalLinks: (process.env.CLOUD_OPEN ?? (process.env.LAUNCH === "1" ? "1" : "0")) === "1" && process.env.PORTAL_LINKS === "1",
  // A word for how open Cloud is, such as "early beta". Empty since launch on 22 Dec 2026: pages just say "open". From cloud-terms.json; CLOUD_STAGE overrides it.
  cloudStage: process.env.CLOUD_STAGE ?? TERMS.stage,
  // Target window for VERNOT Cloud while it is on a waitlist (Jack, 6 Dec 2026). Same env as site/cipherandrow.
  cloudOpens: process.env.CLOUD_OPENS || "",
  // "Patent pending": the US provisional is on file (Jack, 5 Dec 2026). PATENT_PENDING=0 turns the wording off.
  patentPending: process.env.PATENT_PENDING !== "0",
  // Posts carry the draft date in preview and the launch date in the launch build.
  // The launch build must name its day: a guessed default dated every post a week ahead.
  postDate: process.env.LAUNCH === "1" ? (process.env.LAUNCH_DATE || "") : "2026-12-03",
  // Version on npm and PyPI today, shown in the header badge. Same as site/cipherandrow SITE.sdkPublished; bump both on a release.
  sdkPublished: process.env.VERNOT_V070 !== "0" ? "0.7.11" : "0.6.1",
  // The spec as an individual IETF Internet-Draft, posted 10 Dec 2026. Never call it a standard or an RFC.
  ietf: "https://datatracker.ietf.org/doc/draft-cipherandrow-vernot/",
  author: { name: "John Nowlan", jobTitle: "Co-Founder and CEO, Cipher & Row" },
  tagline: "Quantum safe, built for AI agents.",
  subline: "Signed. Verified. Quantum safe.",
  worksWith: "Works with A2A, MCP and x402 (draft)",
  description:
    "VERNOT is an open protocol for post-quantum message authentication between AI agents: every message signed with NIST standard ML-DSA-44, optionally encrypted with X-Wing (ML-KEM-768), verified on arrival, with receipts and built in support for MCP, A2A and x402. VERNOT Cloud, by Cipher & Row, adds spending and tool limits, human approvals, a kill switch and receipts kept 7 years.",
};

// Plain "open", or "open in <stage>" when a stage is set: how every page says VERNOT Cloud is open.
export const OPEN_AS = SITE.cloudStage ? `open in ${SITE.cloudStage}` : "open";

export const PRICE = {
  free: TERMS.free_plan.stamps_a_month, // receipts a month, free (cloud-terms.json)
  base: 1.0,         // $ per 1,000 after the free tier
  tier: 1_000_000,   // monthly volume where the bulk rate starts
  bulk: 0.5,         // $ per 1,000 from tier to tier2
  tier2: 10_000_000, // monthly volume where the next rate starts
  bulk2: 0.2,        // $ per 1,000 from tier2 to tier3
  tier3: 50_000_000, // monthly volume where the next rate starts
  bulk3: 0.1,        // $ per 1,000 from tier3 to tier4
  tier4: 100_000_000, // monthly volume where the top rate starts; committed volume above it is contact us
  bulk4: 0.05,       // $ per 1,000 above tier4
  // Enterprise stamp rates above the included 1M: 20% under pay as you go at every band (Jack, 12 Dec 2026).
  entBulk: 0.4, entBulk2: 0.16, entBulk3: 0.08, entBulk4: 0.04,
  score: 0.5,        // $ per 1,000 for message scoring
  review: 4900,      // VERNOT integration review, once (list price)
  pilot: 0,          // the first `pilots` integration reviews are free (John, 10 Dec 2026)
  pilots: 3,
  badge: 0,          // registry badge: free for any company that proves its website
  enterprise: 1500,  // Enterprise from $1,500 a month, contact us (John, 4 Dec 2026)
  enterpriseStamps: 1_000_000, // receipts a month included in Enterprise (John, 10 Dec 2026)
  reviewAgents: 5,   // integration review scope: up to 5 agents
  retestDays: 60,    // one retest within 60 days
  founding: 10,      // first N paying customers
  foundingPct: 50,   // founding discount, for 12 months
  // Early offer: off for now (John and Louis, 10 Dec 2026). Kept for a later return; no page renders it.
  earlyPct: 25,      // anyone else who signs up by earlyBy, for lockMonths
  earlyBy: "2027-02-28",
  lockMonths: 12,    // early price locked this long
  noticeDays: 60,    // notice before either moves to list price
};

// PRICE.earlyBy as "28 Feb 2027", the date style used on both sites.
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const EARLY_BY = (([y, m, d]) => `${+d} ${MON[m - 1]} ${y}`)(PRICE.earlyBy.split("-"));

// The protocol site sells nothing itself: the main button goes to VERNOT Cloud on the Cipher & Row site.
// While VERNOT Cloud is waitlist only (CLOUD_OPEN off), the button says so rather than offering to sell.
export const CTA = { href: SITE.cloud + (SITE.cloudOpen ? "/" : "/early-access.html"), label: SITE.cloudOpen ? "Get VERNOT Cloud" : "VERNOT Cloud waitlist" };

// The header button is the Quickstart; VERNOT Cloud is one plain link (audit 17 Dec: no pricing or waitlist in the protocol header).
export const NAV = [
  ["/how-it-works.html", "How it works"],
  ["/capabilities.html", "Features"],
  ["/spec.html", "Specification"],
  ...(process.env.LAUNCH_FEATURES === "0" ? [] : [["/gateway.html", "Gateway"]]),
  ["/verify.html", "Verify"],
  ["/blog/index.html", "Blog"],
  ["/help.html", "Help"],
  [SITE.cloud + "/", "VERNOT Cloud"],
];

// Station drawings for the signing rail, reused on Home and How it works.
export const ICON = {
  check: `<svg viewBox="0 0 160 96" aria-hidden="true"><rect x="44" y="6" width="72" height="86" rx="6" fill="var(--bg)" stroke="var(--ink)" stroke-width="2"/><rect x="64" y="2" width="32" height="10" rx="3" fill="var(--ink)"/><g stroke="var(--rule)" stroke-width="5" stroke-linecap="round"><line x1="76" y1="30" x2="104" y2="30"/><line x1="76" y1="50" x2="104" y2="50"/><line x1="76" y1="70" x2="98" y2="70"/></g><g fill="none" stroke="var(--ok)" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M56 30l4 4 7-8"/><path d="M56 50l4 4 7-8"/></g><g stroke="var(--accent)" stroke-width="3.5" stroke-linecap="round"><line x1="57" y1="65" x2="66" y2="74"/><line x1="66" y1="65" x2="57" y2="74"/></g></svg>`,
  sign: `<svg viewBox="0 0 160 96" aria-hidden="true"><rect x="22" y="20" width="76" height="60" rx="5" fill="var(--bg)" stroke="var(--ink)" stroke-width="2"/><g stroke="var(--rule)" stroke-width="5" stroke-linecap="round"><line x1="34" y1="36" x2="84" y2="36"/><line x1="34" y1="50" x2="76" y2="50"/></g><circle cx="108" cy="62" r="26" fill="var(--accent)"/><circle cx="108" cy="62" r="19" fill="none" stroke="#fff" stroke-width="2" stroke-dasharray="3 3"/><text x="108" y="67" text-anchor="middle" font-family="Geist Mono,monospace" font-size="13" font-weight="700" fill="#fff">PQ</text></svg>`,
  record: `<svg viewBox="0 0 160 96" aria-hidden="true"><g fill="var(--bg)" stroke="var(--ink)" stroke-width="2"><rect x="36" y="58" width="88" height="22" rx="4"/><rect x="36" y="34" width="88" height="22" rx="4"/><rect x="36" y="10" width="88" height="22" rx="4" fill="var(--panel)"/></g><g font-family="Geist Mono,monospace" font-size="10" fill="var(--soft)"><text x="46" y="25">#4f2a…91</text><text x="46" y="49">#c07e…3b</text><text x="46" y="73">#18d9…e0</text></g><circle cx="112" cy="21" r="5" fill="var(--accent)"/><circle cx="112" cy="45" r="5" fill="var(--ink)"/><circle cx="112" cy="69" r="5" fill="var(--ink)"/></svg>`,
  verify: `<svg viewBox="0 0 160 96" aria-hidden="true"><path d="M80 6l34 12v24c0 24-15 40-34 48-19-8-34-24-34-48V18z" fill="var(--bg)" stroke="var(--ink)" stroke-width="2"/><path d="M64 48l11 11 22-24" fill="none" stroke="var(--ok)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
};

export const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// The clip is inlined so it plays where only the page itself is served (a single-file preview).
const SAY_CLIP = "data:audio/mpeg;base64," + readFileSync(new URL("../assets/say-vernot.mp3", import.meta.url)).toString("base64");
export const SAY_BTN = `<button type="button" class="say-btn" data-audio="${SAY_CLIP}" data-say="ver no" aria-label="Hear how to say VERNOT" title="Hear it"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg></button>`;
// data-audio is the clip; replace assets/say-vernot.mp3 with a human recording when there is one. data-say is the fallback.
