// VERNOT Cloud for Startups: the launch post and a comparison of startup credit programs (19 Dec 2026).
// Our facts follow src/vernot/portal/startups.ts and site/cipherandrow/content/startups.mjs. The amounts were
// approved by John on 19 Dec 2026 (docs/launch/STARTUPS-PROGRAM.md); on 21 Dec 2026 the same totals became one grant given at once.
// Other programs: read from their own pages and announcements on 19 Dec 2026 (links in the post). Where their
// pages disagree with each other we say so instead of picking a number. Re-check before publishing.
// Published only in previews, or in the launch build with STARTUPS=1 (posts.mjs).
import { SITE } from "./site.mjs";

const n = (x) => x.toLocaleString("en-US");
// Total receipts granted at once, who it is for, list value over 12 months. No monthly limit (John, 21 Dec 2026).
const TIERS = [["Starter", 3_000_000, "Bootstrapped or pre-seed", 3_000], ["Seed", 12_000_000, "Seed, or raised up to $3M", 11_985], ["Growth", 36_000_000, "Series A, or raised up to $15M", 23_985]];
const page = `${SITE.cloud}/startups.html`;
const apply = `<p><a href="${page}">Read the program page and terms</a>, or sign up free and open <b>Startups program</b> in the VERNOT Cloud dashboard to apply.</p>`;

export const STARTUP_POSTS = [
{
  slug: "vernot-cloud-for-startups",
  title: "Introducing VERNOT Cloud for Startups: free receipts for a year",
  seoTitle: "VERNOT Cloud for Startups: up to 36M free receipts, all at once",
  description: `Early stage teams building with AI agents can get up to ${n(TIERS[2][1])} free VERNOT Cloud receipts, granted at once for 12 months. Who can apply, how the tiers work, and what we ask in return.`,
  summary: "A startup program for teams building with AI agents: a grant of free receipts, given at once and good for a year, picked from your stage, in return for a badge on your website.",
  date: SITE.postDate,
  tldr: `<p>VERNOT Cloud for Startups gives early stage teams ${n(TIERS[0][1])}, ${n(TIERS[1][1])} or ${n(TIERS[2][1])} free receipts, granted at once and good for 12 months, to use as fast or as slowly as you like. Your plan's 2,500 free receipts a month still apply, in addition to the grant. You apply from your dashboard with an account you already have, free or paid. A person reads every application and replies within 5 business days. In return you put a small "Backed by VERNOT Cloud for Startups" badge on your website.</p>`,
  faq: [
    ["Who can apply?", "Companies founded in the last 5 years that have raised $15M or less, have 50 people or fewer, and are live or launching within 6 months."],
    ["Do we need an account first?", "Yes. Sign up free, add a card by switching to pay as you go (no monthly fee), then apply from the Startups program page in the dashboard."],
    ["Do unused receipts roll over?", "Yes: what you do not use stays in the grant. After 12 months what is left expires. There is no monthly limit, so you can use it all in one month if you need to."],
    ["What happens after 12 months?", "Your account carries on as it is, with the 2,500 free receipts every month that every account gets."],
  ],
  body: `
<h2>Why we are doing this</h2>
<p>The teams that need signed records most are often the smallest. A three person company selling an agent to a bank or a clinic gets asked the same question as a large vendor: can you prove what your agent did? VERNOT answers that with a signature on every message and a stamp from VERNOT Cloud that anyone can check later. We would rather those teams build the habit now than bolt it on after the first audit.</p>

<h2>What you get</h2>
<table><thead><tr><th>Tier</th><th>Free receipts, granted at once</th><th>Who it is for</th><th>Worth over 12 months, at list price</th></tr></thead><tbody>
${TIERS.map(([name, stamps, who, usd]) => `<tr><td>${name}</td><td>${n(stamps)}</td><td>${who}</td><td>up to $${n(usd)}</td></tr>`).join("")}
</tbody></table>
<p>The whole grant goes onto your account at once and lasts 12 months. There are no codes to redeem. There is no monthly limit: use it as fast or as slowly as you like, and the normal rate limits still apply. What is left after 12 months expires. We email you at 75% and 90% used, and when it is all used. The program runs on pay as you go, which has no monthly fee: the free receipts come off your bill first, and anything past them bills at the normal rate, so a busy month never takes your agents offline. When the grant is used up or ends you are already on pay as you go, with nothing to switch.</p>
<p><b>The first 10 startups set up with a founder.</b> John Nowlan or Louis Gendron joins a call and works through your first integration with your team. It is free, and it goes to the first 10 startups we accept.</p>

<h2>How we pick a tier</h2>
<p>Your stage and the money you have raised each point at a tier, and the higher one wins. A team of 16 or more moves up one. That is a starting point: a person reads every application and can adjust it.</p>
<p>We chose the amounts by simulation, as monthly amounts first. For each stage we modelled how many receipts a startup might need a year in, growing month by month, and picked the smallest amount that covers about three in four of them. The program now gives the same totals as one grant (12 months of the monthly figure). For bootstrapped teams we went one step higher because the extra costs us very little. The model is in our repository, so we can rerun it once we have real numbers from the program.</p>

<h2>What we ask</h2>
<ul>
<li>You started in the last 5 years, have raised $15M or less, and are live or launching within 6 months.</li>
<li>Within 30 days of being accepted you put the badge on your website, linked to the program page. The dashboard gives you the files, for light and dark backgrounds, and a snippet to paste.</li>
<li>You keep a card on file on pay as you go while the grant runs.</li>
<li>You stay within our terms of service.</li>
</ul>
<p>If we can't accept you, we email the reason. Nothing changes on your account and you can apply again after 90 days.</p>

<h2>How to apply</h2>
<ol>
<li>Sign up for VERNOT Cloud, or sign in, and switch to pay as you go in Plan and billing (no monthly fee).</li>
<li>Open <b>Startups program</b> in the dashboard and answer the questions: your company, what you are building and how you plan to use VERNOT. It takes about 5 minutes.</li>
<li>We reply by email within 5 business days.</li>
</ol>
${apply}`,
},
{
  slug: "best-startup-credit-programs-ai-agents",
  title: "The best startup credit programs for teams building AI agents",
  seoTitle: "Best startup credit programs for AI agent builders (2027)",
  description: "Free credits from AWS, Cloudflare, Anthropic, ElevenLabs, Deepgram, AssemblyAI and VERNOT Cloud, compared: how much, for how long, who qualifies and what each one asks in return.",
  summary: "Seven startup credit programs worth applying to if you build AI agents, with how much each gives, how long it lasts and what it asks in return.",
  date: SITE.postDate,
  tldr: `<p>If you build AI agents, apply to your cloud provider's program first (AWS Activate or Cloudflare for Startups), then to the programs for the services you call most. Credit amounts get the headlines, but how long credits last and what is asked in return matter as much. Most programs here last 12 months. We list our own program second, and we are biased, so check every claim against each program's own page.</p>`,
  faq: [
    ["Can I join more than one program?", "Yes. These programs cover different services, and none of the ones listed here asks you to drop another provider."],
    ["Do startup credits expire?", "Almost always. Twelve months is the most common term. Anthropic's page does not state an expiry, so ask before you plan around it. Some programs refill on a schedule and some give one pool."],
    ["Why do some programs ask for a logo on my website?", "It is one way a free program pays for itself. VERNOT Cloud asks for a badge while the free receipts run, and Cloudflare asks for the right to use your company name and logo in its marketing."],
  ],
  body: `
<p class="note">We run VERNOT Cloud, so we are not neutral. We put ourselves second, not first, because a cloud credit pays for more of your stack than any single service can. Figures are from each program's own page or announcement in December 2026. Programs change often: check the linked page before you apply.</p>

<h2>How we ranked them</h2>
<p>We looked at what the credits pay for in an agent product, how long they last, how many early teams qualify without a special introduction, and what each program asks in return.</p>

<h2>1. AWS Activate</h2>
<p><b>What you get:</b> the Founders package starts at $1,000 in AWS credits and can reach $5,000 for self funded companies founded in the last 10 years. The Portfolio package, for pre-Series B companies through an AWS Activate Provider, is up to $200,000. The page does not say how long credits last.</p>
<p><b>Why it is first:</b> compute, storage, databases and model hosting all draw on the same credits, so it pays for the widest part of an agent stack. <a href="https://aws.amazon.com/startups/credits/" rel="noopener">AWS Activate</a></p>

<h2>2. VERNOT Cloud for Startups</h2>
<p><b>What you get:</b> ${n(TIERS[0][1])}, ${n(TIERS[1][1])} or ${n(TIERS[2][1])} free receipts granted at once for 12 months, picked from your stage, money raised and team size. Worth up to $${n(TIERS[2][3])} at list price for the largest tier. Every account also keeps the 2,500 free receipts a month everyone gets.</p>
<p><b>Who qualifies:</b> founded in the last 5 years, $15M or less raised, 50 people or fewer, live or launching within 6 months. You apply from an account you already have.</p>
<p><b>What it asks:</b> a "Backed by VERNOT Cloud for Startups" badge on your website within 30 days.</p>
<p><b>Why it is here:</b> it pays for the part of an agent product that tends to come up in the first enterprise deal: proof of what your agents said and did, checkable without trusting you. <a href="${page}">Program page</a></p>

<h2>3. Cloudflare for Startups</h2>
<p><b>What you get:</b> Cloudflare credits in three tiers: $10,000 for self funded companies that have raised under $1M, then $100,000 and $350,000 for companies funded through a Cloudflare partner (under $5M raised, and $5M or more). Credits last one year or until used, whichever comes first.</p>
<p><b>What it asks:</b> a valid payment method on file, and the right for Cloudflare to use your company name and logo in its marketing. <b>Good to know:</b> some products are capped, usage above the caps is billed to you, and once credits expire Cloudflare bills your payment method. <a href="https://www.cloudflare.com/startups/" rel="noopener">Cloudflare for Startups</a></p>

<h2>4. Claude for Startups (Anthropic)</h2>
<p><b>What you get:</b> credits and discounts from companies building with Claude, worth up to $45,000 according to Anthropic's page, plus up to $100K in additional API credits claimed through a partner VC. The page does not state a standard API credit amount or an expiry, and it said the current cohort was full when we checked.</p>
<p><b>Who qualifies:</b> early stage founders building on Claude, with a Claude Console account and a company email. Anthropic's page does not give founding or funding limits. <a href="https://claude.com/programs/startups" rel="noopener">Claude for Startups</a></p>

<h2>5. ElevenLabs Startup Grants</h2>
<p><b>What you get:</b> 33 million characters of audio generation over 12 months, across text to speech, voice agents and dubbing.</p>
<p><b>Who qualifies:</b> companies with fewer than 25 people and a business email, building a long term product with a way to make money. Agencies and consultancies are not eligible. <a href="https://elevenlabs.io/startup-grants" rel="noopener">ElevenLabs Startup Grants</a></p>

<h2>6. Deepgram for Startups</h2>
<p><b>What you get:</b> up to $100,000 in speech credits over 12 months, with a $1,000 starter offer when you apply directly. Credits expire 12 months after they are issued and are used after the normal sign up credits.</p>
<p><b>Who qualifies:</b> early stage teams in production or launching within 6 months. <a href="https://deepgram.com/startup-program" rel="noopener">Deepgram for Startups</a></p>

<h2>7. AssemblyAI Startup Program</h2>
<p><b>What you get:</b> 12 months of recurring free credits, for pre-seed to Series A teams (bootstrapped teams are welcome) building with voice or audio and launching within 6 months. The page gives no dollar amount. <a href="https://www.assemblyai.com/startup-program" rel="noopener">AssemblyAI Startup Program</a></p>

<h2>At a glance</h2>
<table><thead><tr><th>Program</th><th>How much</th><th>How long</th><th>In return</th></tr></thead><tbody>
<tr><td>AWS Activate</td><td>$1,000 to $5,000 (Founders); up to $200,000 through a partner (Portfolio)</td><td>Not stated</td><td>Nothing beyond the terms</td></tr>
<tr><td>VERNOT Cloud for Startups</td><td>${n(TIERS[0][1])} to ${n(TIERS[2][1])} receipts, granted at once</td><td>12 months</td><td>Badge on your website, card on file</td></tr>
<tr><td>Cloudflare for Startups</td><td>$10,000; $100,000 and $350,000 through a partner</td><td>1 year or until used</td><td>Card on file; Cloudflare may use your name and logo</td></tr>
<tr><td>Claude for Startups</td><td>Perks up to $45,000; up to $100K more via a partner VC</td><td>Not stated</td><td>Nothing beyond the terms</td></tr>
<tr><td>ElevenLabs Startup Grants</td><td>33M characters</td><td>12 months</td><td>Nothing beyond the terms</td></tr>
<tr><td>Deepgram for Startups</td><td>$1,000 to $100,000</td><td>12 months</td><td>Nothing beyond the terms</td></tr>
<tr><td>AssemblyAI Startup Program</td><td>Not stated on the page</td><td>12 months, recurring</td><td>Nothing beyond the terms</td></tr>
</tbody></table>

<h2>Tips before you apply</h2>
<ul>
<li>Apply when you are ready to build, not months before: most credits start their clock on approval.</li>
<li>Use a company email on your website's domain. Several programs check.</li>
<li>Say plainly what you are building and when you launch. Every program here asks.</li>
</ul>
${apply}`,
},
];
