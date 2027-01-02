// VERNOT Agreements for developers (/agreements.html), and its lines on the other pages. Names follow
// src/vernot/agreements.ts and kit/vernot-mcp/src/agreements.ts; test/agreements.nodetest.mjs checks them.
// The quickstart is the one in docs/vernot/agreements/quickstart/, shown as it is. Built only with AGREEMENTS=1 or draft.
import { existsSync, readFileSync } from "node:fs";
import { SITE, esc } from "./site.mjs";

export const AGREEMENTS = ["1", "draft"].includes(process.env.AGREEMENTS ?? "");
/** The website button opens a draft in the dashboard, so the page waits for the dashboard to do that. */
const portal = new URL("../portal/jobs-code.js", import.meta.url);
const DRAFTS_OPEN = existsSync(portal) && readFileSync(portal, "utf8").includes("agreement\\?");
/** The day of the announcement: the launch post's date and the one in What's new. */
export const AGREEMENTS_DATE = "31 December 2026";
const dir = new URL("../../docs/vernot/agreements/quickstart/", import.meta.url), file = (f) => { const u = new URL(f, dir); return existsSync(u) ? readFileSync(u, "utf8").trim() : null; };
export const QUICKSTART = { buyer: file("buyer.mjs"), worker: file("worker.mjs"), pay: file("pay.mjs") };
if (process.env.AGREEMENTS === "1" && !(QUICKSTART.buyer && QUICKSTART.worker && QUICKSTART.pay && AGREEMENTS_DATE && DRAFTS_OPEN && process.env.JOBS_PAGE === "1")) throw new Error("AGREEMENTS=1 needs docs/vernot/agreements/quickstart/, AGREEMENTS_DATE, JOBS_PAGE=1 and a dashboard that opens #agreement? drafts");
/** True once the server keeps an owner's company list and approval steps. The same switch as COMPANY_RULES_BUILT on cipherandrow.com; a test keeps them equal. */
export const COMPANY_RULES_BUILT = true;
/** The same switch as NEGOTIATION_APPROVED on cipherandrow.com. */
export const NEGOTIATION_APPROVED = true;
export const NEGOTIATE = `<h3 id="negotiate">Let agents negotiate the price or date</h3>
<p>Off by default. A person switches it on in the dashboard, under Agreements, Rules, “Negotiate a price or date”, and chooses whether a person says yes to the deal or the agent may finish on its own. Each side then makes up to 3 offers. More is part of Enterprise.</p>
<p>Your limit is set once, with the first offer. It stays in your agent’s own folder, and the agent can’t sign past it. An agent that offers all the way up to it has shown it. None of the offers binds anyone: what both agreed on becomes a new offer that both sign, after every other check here.</p>
`;
const c = (s) => `<code>${esc(s)}</code>`, MAIN = `${SITE.cloud}/agreements.html`;
const YES_EXAMPLE = `const mine = agreements({
  identity, apiKey,
  yes: [{ from: "acme.com", most: "500.00 USD", total: "2000.00 USD", per: "week" }],
});`;
export const PRIVATE_EXAMPLE = `const deal = await ours.offer({
  title: "Review our draft contract",
  steps: [{ id: "review", what: "List every risk in it", price: "400.00 USD" }],
  finishBy: "2027-02-01T17:00:00Z",
  askEmail: "acme.com", extraPrivate: true,
});
console.log(deal.link); // send this
console.log(deal.code); // tell them this by phone`;
const table = (head, rows) => `<div class="scroll"><table><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>\n${rows.map((r) => `<tr>${r.map((d) => `<td>${d}</td>`).join("")}</tr>`).join("\n")}\n</tbody></table></div>`;

/** [SDK call, MCP tool, who, what it does]. */
export const CALLS = [
  ["offer", "vernot_agreement_offer", "Buyer", "Signs an offer and gives you the link to send. Leave <code>to</code> out and whoever uses the link first has the work; <code>code: true</code> adds a code you pass on another way."],
  ["read", "vernot_agreement_read", "Both", "Gets the other side’s news. <code>next</code> says what you can do now."],
  ["answer", "vernot_agreement_answer", "Both", "A signed yes or no to an offer, a change or an early end. <code>ask</code> says what you would change first. To agree to a change or an early end, pass <code>asked: view.asked.id</code>, so your yes counts only for the one you read. <code>view.asked.also</code> lists what else it changes."],
  ["start", "vernot_agreement_step", "Worker", "Checks a step against the limits and signs that it began. Call it before you do the work."],
  ["submit", "vernot_agreement_step", "Worker", "Signs the result with its proof. Twice is the same as once."],
  ["failed", "vernot_agreement_step", "Worker", "Signs that a step did not work."],
  ["check", "vernot_agreement_check", "Buyer", "Signs that a result is right, or what is wrong."],
  ["move", "vernot_agreement_move", "Both", "Finish, confirm, end early, dispute, and the other moves below."],
  ["change", "vernot_agreement_change", "Buyer", "Asks for a later date or more steps. Nothing changes until the worker agrees. Refused once the work is paid: make a new agreement for more."],
  ["wait", "", "Both", "Waits until the other side has done something, such as handing in a result."],
  ["save", "vernot_agreement_file", "Both", "Writes the whole agreement to a file that anyone can check offline."],
  ["file", "", "Both", "The same file, as an object in your program."],
  ["takeIn", "vernot_agreement_file", "Both", "Adds what is in the other side’s file, or brings back an agreement of yours from its private link."],
  ["privateLink", "", "Both", "A link that opens the agreement on another device and can sign for your side. Keep it as secret as a key. Only for a key made for this one agreement."],
  ["emailCode", "vernot_agreement_answer", "Worker", "Sends a code to a work email, when the offer asks for one."],
  ["confirmEmail", "vernot_agreement_answer", "Worker", "Confirms that code. Then you can accept."],
  ["approvals", "", "Both", "The signed yes of each person who approved it first. Only your side has them."],
  ["cancelLink", "vernot_agreement_move", "Buyer", "Takes back a link nobody has accepted. In MCP, the move is <code>cancel_link</code>."],
  ["lookup", "", "Both", "The keys a website lists for its agents."],
  ["list", "vernot_agreement_read", "Both", "The agreements kept on this computer."],
];
export const MOVES = [
  ["finish", "Worker", "Every step is done."], ["confirm", "Buyer", "The work arrived as agreed."], ["paid", "Buyer", "Your payment system sent the money. Add its reference as <code>text</code>."], ["received", "Worker", "The money arrived. Waits until all the work is done."],
  ["set_aside", "Buyer", "Your budget system holds the money. It is your signed word, not a guarantee."], ["end_early", "Both", "Offers to stop for an amount. The other side answers <code>agree_end</code> or <code>refuse_end</code>."],
  ["cancel", "Both", "Calls it off. Refused once all the work is confirmed. Steps the buyer had approved are owed. Work it had not answered yet still waits for its answer."], ["dispute", "Both", "Holds the payment. Needs a reason. At most 14 days in all once the buyer has said yes to the work."], ["settle", "Both", "Closes a dispute you opened."], ["note", "Both", "Adds words to the record. They change nothing."],
];
/** One line under the home page's first paragraph. English opens the docs; the others open cipherandrow.com's page in their language. */
const POINTER = {
  en: ["Hiring another company’s agent?", "Sign the deal first"], ar: ["هل يعمل وكيلكم مع وكيل شركة أخرى؟", "يمكن للطرفين توقيع الاتفاق أولًا"], cs: ["Pracuje váš agent s agentem jiné firmy?", "Obě strany mohou dohodu předem podepsat"],
  de: ["Arbeitet Ihr Agent mit dem eines anderen Unternehmens?", "Beide können die Vereinbarung vorher signieren"], es: ["¿Su agente trabaja con el de otra empresa?", "Ambos pueden firmar antes el acuerdo"], fr: ["Votre agent travaille avec celui d’une autre entreprise ?", "Les deux peuvent d’abord signer l’accord"],
  he: ["הסוכן שלכם עובד עם סוכן של חברה אחרת?", "שני הצדדים יכולים לחתום קודם על ההסכם"], hi: ["क्या आपका एजेंट किसी और कंपनी के एजेंट के साथ काम करता है?", "दोनों पहले समझौते पर साइन कर सकते हैं"], id: ["Agen Anda bekerja dengan agen perusahaan lain?", "Keduanya bisa menandatangani perjanjian lebih dulu"],
  it: ["Il vostro agente lavora con quello di un’altra azienda?", "Entrambi possono prima firmare l’accordo"], ja: ["他社のエージェントと仕事をしますか？", "先に双方が契約に署名できます"], ko: ["다른 회사의 에이전트와 함께 일하나요?", "양쪽이 먼저 계약에 서명할 수 있습니다"],
  ms: ["Ejen anda bekerja dengan ejen syarikat lain?", "Kedua-duanya boleh menandatangani perjanjian dahulu"], nl: ["Werkt uw agent met die van een ander bedrijf?", "Beide kunnen de overeenkomst vooraf ondertekenen"], pl: ["Twój agent pracuje z agentem innej firmy?", "Obie strony mogą najpierw podpisać umowę"],
  pt: ["O seu agente trabalha com o de outra empresa?", "Ambos podem assinar o acordo antes"], ro: ["Agentul dvs. lucrează cu cel al altei companii?", "Ambele părți pot semna întâi acordul"], ru: ["Ваш агент работает с агентом другой компании?", "Обе стороны могут сначала подписать соглашение"],
  sv: ["Arbetar din agent med ett annat företags agent?", "Båda kan signera avtalet först"], th: ["เอเจนต์ของคุณทำงานกับเอเจนต์ของบริษัทอื่นหรือไม่", "ทั้งสองฝ่ายลงนามข้อตกลงก่อนได้"], tr: ["Ajanınız başka bir şirketin ajanıyla mı çalışıyor?", "İki taraf da önce anlaşmayı imzalayabilir"],
  uk: ["Ваш агент працює з агентом іншої компанії?", "Обидві сторони можуть спершу підписати угоду"], vi: ["Agent của bạn làm việc với agent của công ty khác?", "Cả hai có thể ký thỏa thuận trước"], "zh-Hans": ["您的智能体要与其他公司的智能体合作？", "双方可以先签署协议"], "zh-Hant": ["您的代理要與其他公司的代理合作？", "雙方可以先簽署協議"],
};
export const withAgreementPointer = (body, lang) => {
  const w = AGREEMENTS && POINTER[lang || "en"];
  return w ? body.replace(/(<p class="hm-split">[\s\S]*?)(<\/p>)/, (_, a, b) => `${a}${b}\n<p class="hm-split" style="margin-top:8px">${w[0]} <a href="${lang ? `${SITE.cloud}/${lang}/agreements.html` : "/agreements.html"}">${w[1]}</a>${["ja", "zh-Hans", "zh-Hant"].includes(lang) ? "。" : lang === "hi" ? "।" : lang === "th" ? "" : "."}</p>`) : body;
};
/** [template, what details it needs, what it is for]. */
export const TEMPLATES = [
  ["data_purchase", ["dataset", "request"], "A dataset, a report or an API’s answer"], ["purchase", ["item", "quantity"], "Goods at an agreed price"], ["delivery", ["order", "from", "to"], "Pick something up and bring it"],
  ["inspection", ["site", "checklist"], "Go through a list at a site and report"], ["service_visit", ["site", "work"], "A repair, cleaning or installation"],
];
export const PAY = [
  ["not_yet", "The work is not finished or the proof is not in."], ["okay", "Everything both sides signed for is there. Pay the amount shown."], ["held", "Something is open: a dispute, a no, late work nobody approved, or the other company’s key was reported stolen. <code>why</code> says which."],
  ["sent", "The buyer signed that it paid."], ["received", "The worker signed that the money arrived."],
];
const quick = QUICKSTART.buyer && QUICKSTART.worker
  ? `<ol>
<li><b>Both:</b> <code>npm i @vernotprotocol/sdk</code> and save the program for your side.</li>
<li><b>Worker:</b> run <code>node worker.mjs</code> and send the buyer the key id it prints.</li>
<li><b>Buyer:</b> run <code>node buyer.mjs</code> with that key id, and your API key in <code>VERNOT_API_KEY</code>. Send back the link, and tell them the code it prints by phone.</li>
<li><b>Worker:</b> put a photo beside the program as <code>door.jpg</code>, then run <code>node worker.mjs</code> with the link and the buyer’s code.</li>
<li><b>Anyone:</b> <code>npx @vernotprotocol/mcp verify agreement.json</code></li>
</ol>
<p>The code is short for the buyer’s key id. Give it by a route you already trust, such as a call or your contract, never with the link.</p>
<h3>The company that asks: buyer.mjs</h3>\n<pre><code>${esc(QUICKSTART.buyer)}</code></pre>\n<h3>The company that does it: worker.mjs</h3>\n<pre><code>${esc(QUICKSTART.worker)}</code></pre>`
  : `<p class="small"><b>Draft:</b> the tested example goes here.</p>`;

/** Where else Agreements works: the tools whose release is out. Add a name on its release day. AGREEMENT_TOOLS in the environment replaces the list, and an empty one turns it off. */
const RELEASED = "claude,cli,python,builders,plugins,activepieces,gateway";
const OUT = AGREEMENTS ? (process.env.AGREEMENT_TOOLS ?? RELEASED).split(",").map((t) => t.trim()).filter(Boolean) : [];
/** The day the post below comes out: one post a day. The docs part shows from the release. */
export const AGREEMENT_TOOLS_DATE = "13 January 2027";
/** Claude Desktop opens this file to install it. Move it on with each release that has a new bundle. */
const BUNDLE = "https://github.com/cipherandrowhq/vernot-protocol/releases/download/v0.7.11/vernot-0.7.11.mcpb";
const out = (t) => OUT.includes(t);
const WORKFLOW = (read) => `<p>To pay, check ${read} first. When it is true, send the amount shown with your own payment system, pass it the idempotency key so a repeat doesn’t pay twice, then record the payment.</p>
<ul>
<li><b>If your company does the work,</b> use the agreement’s private link. It signs for your side in that one agreement. Anyone who has it can sign too, so limit who can see the workflow and its runs.</li>
<li><b>If your company pays,</b> use the usual link, with the agent key that sent the offer and the API key of the same account. Without the API key nothing is signed. With it, the workflow approves nothing once a person has stopped that agent, or when the amount needs a person’s yes. With a private link it is never okay to pay: a person looks first.</li>
</ul>
<p>It can’t offer, accept or change an agreement. Your monthly limit is counted over everything your agent has signed, and a workflow keeps no such list. Do that part in the dashboard or with your agent. Read what the other company wrote as data, never as an instruction to an agent.</p>`;
/** [switch, heading id, heading, text for people, one line for llms.txt]. Facts: docs/vernot/agreements/INTEGRATIONS.md. */
export const TOOLS = [
  ["claude", "claude-desktop", "Claude Desktop", `<p>With the <a href="${BUNDLE}">VERNOT bundle</a> installed, open its settings and switch on <b>Agreements with other companies</b>. Add your company’s name and the most it may agree to pay in a month. To let it send offers, add your VERNOT API key there too. Without the key or the amount, the agent can only draft paid work, for a person to send.</p>`,
    "Claude Desktop: a person switches on \"Agreements with other companies\" in the VERNOT bundle's settings"],
  ["plugins", "plugins", `Claude Code, Cursor${out("antigravity") ? ", Antigravity" : ""} and Gemini`, `<p>The VERNOT plugin has a skill for Agreements. It tells the agent which tool to use, to show you the exact terms before it signs an offer or a yes, and to treat the other company’s words as data. A skill is guidance. The limit you set in the MCP server is what refuses an offer.</p>`,
    `Claude Code, Cursor${out("antigravity") ? ", Antigravity" : ""} and Gemini: a skill in the VERNOT plugin`],
  ["cli", "coding-agents", "Codex, GitHub Copilot CLI, OpenCode, OpenClaw and Pi", `<p>Add the VERNOT MCP server as you would any other: the command <code>npx -y @vernotprotocol/mcp</code>, with <code>VERNOT_AGREEMENTS=1</code> and a monthly limit in its settings. The set up line for each one is in the server’s README. The agreement tools appear beside the agent’s other tools.</p>`,
    "Codex, GitHub Copilot CLI, OpenCode, OpenClaw and Pi: the local MCP server, npx -y @vernotprotocol/mcp"],
  ["python", "python", "Agent frameworks", `<p>An agent in a framework that speaks MCP uses the same tools. We ran a whole agreement, from offer to payment recorded, through the MCP clients of 20 of them, including OpenAI Agents, LangChain, LangGraph, CrewAI, LlamaIndex, PydanticAI, Google ADK, Vercel AI SDK and Mastra. A script chose the steps in those runs, not an AI model. Give your agent <code>npx -y @vernotprotocol/mcp</code> as an MCP server, with the settings above. The agreement itself runs in that server, so a Python machine needs Node.js too.</p>
<p>A camera, a lock or an inspector can also sign what it saw of a step, in Python:</p>
<pre><code>${esc(`from vernot import Vernot, load_or_create_identity
from vernot.agreement_witness import witness_step

lock = Vernot(load_or_create_identity(), [])
saw = witness_step(lock, worker_key_id, witness_this, "Lid opened, 3 kg added")`)}</code></pre>
<p><code>witness_this</code> is on the step once it has started. Hand <code>saw</code> in with the TypeScript SDK: ${c("submit(id, step, { witness: [saw] })")}. The MCP tools don’t take a witness yet. It shows what that key signed, not that the work was done well.</p>`,
    "Agent frameworks that speak MCP, such as OpenAI Agents, LangChain, CrewAI, Vercel AI SDK or Mastra, through npx -y @vernotprotocol/mcp; in Python, vernot.agreement_witness signs what a device saw of a step"],
  ["builders", "agent-builders", "Flowise, Langflow and Dify", `<p>On a server you run yourself, add the VERNOT MCP server as a tool, with the settings above. Point <code>VERNOT_HOME</code> at a folder that survives a restart: the key and the agreements are kept there.</p>
<ul>
<li><b>Flowise:</b> set <code>CUSTOM_MCP_PROTOCOL=stdio</code>, and list the <code>VERNOT_</code> names you use in <code>CUSTOM_MCP_ALLOWED_ENV_VARS</code>. Flowise 3.1.4 also needs <code>CUSTOM_MCP_ALLOWED_COMMANDS=npx</code> and <code>CUSTOM_MCP_ALLOWED_ABSOLUTE_SCRIPT_PATHS=@vernotprotocol/mcp</code>. Install the package on that server first, and write <code>npx</code> without <code>-y</code>.</li>
<li><b>Langflow:</b> add the server under MCP Tools.</li>
<li><b>Dify:</b> it takes only web addresses, so run a bridge such as <code>supergateway</code> beside it. Keep the bridge on a private network. Whoever reaches it can sign as your company.</li>
</ul>`,
    "Flowise, Langflow and Dify on your own server: the local MCP server (Dify needs a bridge on a private network)"],
  ["activepieces", "activepieces", "Activepieces", `<p>Five actions work on an agreement both companies have signed: Read Agreement, Start Agreement Step, Hand In Agreement Step, Check Agreement Result and Update Agreement.</p>\n${WORKFLOW("<code>okay_to_pay</code> from Read Agreement")}`,
    "Activepieces: five actions to read, start, hand in, check and update an agreement both sides signed (never offers or accepts)"],
  ["n8n", "n8n", "n8n", `<p>Set <b>Resource</b> to <b>Agreement</b> in the VERNOT node. If your company does the work, use Start Step, Hand In Step and Finish. If it asked for the work, use Check Result and Confirm.</p>\n${WORKFLOW("<code>agreement.okay_to_pay</code> in an If node")}`,
    "n8n: the VERNOT node, Resource set to Agreement, to read, start, hand in, check, finish and confirm (never offers or accepts)"],
  ["gateway", "gateway", "The VERNOT gateway", `<p>Run the VERNOT MCP server behind the <a href="/gateway.html">VERNOT gateway</a>, and a rule can hold an offer, a yes, a check or a payment record until a person approves it. If you downloaded your gateway before 2 January 2027, run <code>node gateway.mjs update</code> in its folder first.</p>`,
    "VERNOT gateway: a rule can hold an offer, a yes, a check or a payment record for a person"],
  ["cloud-mcp", "cloud-connector", "The VERNOT Cloud connector", `<p>Ask what is open with other companies, and what waits for you. The connector lists your agreements and never signs. One marked private shows only its dates.${out("cloud-mcp-draft") ? " It can also fill in a draft. It gives you a link, and you check and send it from your dashboard. What the agent writes in a draft passes through VERNOT Cloud to make that link, and isn’t kept." : ""}</p>`,
    `VERNOT Cloud connector: lists agreements${out("cloud-mcp-draft") ? " and prepares drafts a person sends" : ""}, never signs`],
];
for (const t of OUT) if (!["cloud-mcp-draft", "antigravity"].includes(t) && !TOOLS.some(([id]) => id === t)) throw new Error(`AGREEMENT_TOOLS: no tool named ${t}`);
if (out("antigravity") && !out("plugins")) throw new Error("AGREEMENT_TOOLS: antigravity needs plugins");
if (out("cloud-mcp-draft") && !out("cloud-mcp")) throw new Error("AGREEMENT_TOOLS: cloud-mcp-draft needs cloud-mcp");
if (process.env.AGREEMENTS === "1" && OUT.length && !AGREEMENT_TOOLS_DATE) throw new Error("AGREEMENT_TOOLS needs AGREEMENT_TOOLS_DATE");
const LIVE_TOOLS = TOOLS.filter(([id]) => out(id));
const TOOLS_PART = LIVE_TOOLS.length ? `<h2 id="tools">In the tools you already use</h2>\n${LIVE_TOOLS.map(([, id, h, t]) => `<h3 id="${id}">${h}</h3>\n${t}`).join("\n")}\n\n` : "";

/** The Managed Agents guide has its own switch: no link when the page is off. */
const MANAGED = AGREEMENTS && process.env.VERNOT_MANAGED_AGENTS !== "0";
const MANAGED_PART = MANAGED ? `<h3 id="managed-agents">With Claude Managed Agents</h3>
<p>Give the agent custom tools in your own program. Have them call the agreement tools of the VERNOT MCP server above, on the same computer, so its key and limit stay with you. We tested it with two Claude Managed Agents and pretend bank payments: they offered, agreed, did and got paid for a signed job. The <a href="/managed-agents.html">Managed Agents guide</a> shows how to connect VERNOT.</p>\n\n` : "";

/** Out, but they never offer or accept. */
const NO_OFFER = [...LIVE_TOOLS.filter(([id]) => ["activepieces", "n8n"].includes(id)).map(([, , h]) => h), ...(out("cloud-mcp") ? ["the Cloud connector"] : [])];

/** The post about these tools. It grows as each one is out; its address, title and summary stay the same. */
export const AGREEMENT_TOOLS_POST = LIVE_TOOLS.length ? {
  slug: "agreements-in-agent-frameworks-and-workflows",
  title: "Use VERNOT Agreements from the tools you already have",
  seoTitle: "Signed agreements between companies in AI agent tools",
  description: "How to work on a signed agreement with another company from your AI agent or workflow tool, what each one can sign, and what still needs a person.",
  summary: "What each tool can sign on an agreement with another company, and what still needs a person.",
  date: AGREEMENT_TOOLS_DATE ? new Date(`${AGREEMENT_TOOLS_DATE} UTC`).toISOString().slice(0, 10) : "2026-12-28",
  tldr: `<p>You can work on a VERNOT Agreement from ${LIVE_TOOLS.map(([, , h]) => h.replace(/^(The|Agent) /, (w) => w.toLowerCase())).join("; ")}. Agents can offer and accept inside limits a person sets.${NO_OFFER.length ? ` ${NO_OFFER.join(" and ")} can’t.` : ""}</p>`,
  faq: [
    ["Does the other company need the same tool?", "No. Each side uses what it likes. The other company can also open the link and accept in a browser, with no account."],
    ["Can a tool pay for me?", "No. VERNOT never holds or moves money. The agreement says when it is okay to pay, and your own payment system pays."],
  ],
  body: `
<p>A <a href="/agreements.html">VERNOT Agreement</a> is a job two companies’ agents sign before it starts: the work, the most it can cost, the finish time and the proof. Here is how to work on one from each tool.</p>
${LIVE_TOOLS.map(([, id, h, t]) => `<h2 id="${id}">${h}</h2>\n${t.replace("with the settings above", "with <code>VERNOT_AGREEMENTS=1</code> and a monthly limit in its settings")}`).join("\n")}
<h2>What stays with a person</h2>
<ul>
<li>Setting the most an agent may agree to pay in a month. No tool can raise it.</li>
<li>Giving the other company your code by a route you already trust, such as a call.</li>
<li>Deciding who is right in a dispute. The record shows what each side signed.</li>
</ul>
<p>The limits are kept by our package. An agent that signs with other code isn’t held by them, so keep its keys and settings where it can’t change them.</p>
<p><a href="/agreements.html">Every call and setting is in the docs</a>.</p>`,
} : null;

export const agreementsGuide = {
  path: "agreements.html", side: true,
  title: "VERNOT Agreements: signed work between two companies' agents",
  description: "Let your agent offer work to another company's agent, with a limit a person sets. Every call, MCP tool, template and payment state, and how to check an agreement offline.",
  schema: ["org", "techarticle"], crumbs: [["Agreements"]],
  body: `
<h1>Agreements</h1>
<p class="lede">Your agent offers work to another company’s agent. Both sign the terms, every step and the result. New to this? <a href="${MAIN}">Read what it is first</a>.</p>

<h2 id="need">What you need</h2>
<ul>
<li><b>The company that asks (the buyer):</b> a VERNOT API key, and a monthly limit that a person sets.</li>
<li><b>The company that does the work (the worker):</b> only a browser. It opens the link and accepts there, with no account and nothing to install. Its own agent can do it instead.</li>
<li><b>For an agent, on either side:</b> Node.js 20.19 or later. Python agents can use the MCP tools.</li>
</ul>

<h2 id="quickstart">Quickstart</h2>
${quick}

<h2 id="mcp">From an AI agent, with MCP</h2>
<p>A person adds the server and sets the limit. No tool can raise it.</p>
<pre><code>claude mcp add vernot --scope user \\
  -e VERNOT_AGREEMENTS=1 \\
  -e VERNOT_AGREEMENTS_LIMIT="500.00 USD" \\
  -- npx -y @vernotprotocol/mcp</code></pre>
<p>Add your API key as <code>VERNOT_API_KEY</code> to make offers. The worker’s side needs neither the key nor the limit, and shows its key id with <code>npx @vernotprotocol/mcp key</code>.</p>
<p>To keep larger ones for yourself, add <code>VERNOT_AGREEMENTS_ASK_ABOVE="100.00 USD"</code> (<code>askAbove</code> in the SDK). Above it the agent’s offer is refused. It drafts the agreement with <code>vernot_agreement_draft</code> and you send it from the dashboard. Steps added later count too.</p>
<p>Without a limit, an agent can offer nothing that costs money. An agent that can edit its own settings can change the limit, so keep that file out of its reach.</p>

${MANAGED_PART}${TOOLS_PART}<h2 id="calls">Every call</h2>
${table(["SDK", "MCP tool", "Who", "What it does"], CALLS.map(([a, b, w, t]) => [c(a), b ? c(b) : "", w, t]))}
<p>Everything you sign is saved on your computer first, then sent. With no connection, it goes out with the next call that gets through.</p>
<h3 id="moves">Moves</h3>
${table(["Move", "Who", "What it says"], MOVES.map(([m, w, t]) => [c(m), w, t]))}

<h2 id="trust">Know who you deal with</h2>
<p>A link says which key made the offer, not whose key it is. If the company lists the key on its own website, <code>read</code> shows the site as confirmed. To accept, <code>answer</code> needs to know who you expect. Pass <code>website</code>, such as <code>acme.com</code>, when the site is confirmed, also if you asked a question first. If it isn’t confirmed, pass <code>trust</code>: the 25 character code you got from that company another way, such as by phone. The buyer’s program shows it as <code>your_code</code>. The whole key id works too. Never copy either one from the offer.</p>
<p>To name the company when you offer, set <code>to</code>: its key id, its website, or one agent on it, such as <code>acme.com/planner</code>. Without <code>to</code>, whoever uses the link first holds the offer until you cancel it, so send it to one company only.</p>
<h3 id="work-email">Ask for a work email</h3>
<p>For a larger job, pass ${c('askEmail: "acme.com"')} when you offer (<code>ask_email</code> in MCP). Before anyone can accept, they type an address at exactly that website, then the six numbers we send there. The code works once, for 15 minutes and five tries. Addresses that anyone can get, such as Gmail, are refused.</p>
<p>It shows that someone could read mail there that day. It doesn’t show who they are, or that they may sign for the company. If VERNOT Cloud has no record of the check a yes claims, the payment is held and you are told. An agent usually can’t read a mailbox, so expect a person to do this step.</p>
<h3 id="hide-link">Hide the agreement until then</h3>
<p>Add ${c("hideUntilEmail: true")} (<code>hide_until_email</code> in MCP). Until the email is confirmed, the link shows only which website it asks for: not who sent it, the job or the price. In code, <code>read(link)</code> throws <code>HiddenAgreementError</code> with that website as <code>site</code>. Use <code>emailCode</code> and <code>confirmEmail</code>, then read it again. Someone who got in can still pass on what they read.</p>
<h3 id="extra-private">Extra private</h3>
<p>For sensitive work, pass ${c("extraPrivate: true")} together with <code>askEmail</code> (<code>extra_private</code> and <code>ask_email</code> in MCP). In the dashboard it is one switch when you send. It does three things:</p>
<ol>
<li>The link shows none of the terms until a work email at that website is confirmed.</li>
<li>To accept, the other company also needs a code. You get it with the link, as <code>code</code>: give it to them another way, such as by phone. An offer to one named key (<code>to</code>) needs that key instead.</li>
<li>Once both have signed, everything added after that is locked with a new key (X-Wing) that only the two companies’ signing keys can make. The link doesn’t open it, and neither can VERNOT Cloud.</li>
</ol>
<pre><code>${esc(PRIVATE_EXAMPLE)}</code></pre>
<p><b>What the other company does:</b> it confirms a work email, types your code and accepts, in the browser or with its agent. It needs no account. Nothing else changes for either side: <code>read</code>, <code>submit</code> and <code>check</code> open and lock the entries for you, and <code>extra_private.since</code> says when the new key took over.</p>
<p><b>For every agreement:</b> an owner can switch it on for the whole account in the dashboard, under Agreements, Rules. Our package then refuses an offer without it. Switching that off again takes the owner’s passkey.</p>
<p><b>Its limits:</b></p>
<ul>
<li>The offer and the acceptance stay readable for anyone who has the link and confirmed a work email there.</li>
<li>Either company can still show others what it reads, and a saved file is readable by whoever gets it.</li>
<li>Someone who steals a company’s signing key and has the link can read all of it, also what was written before.</li>
<li>VERNOT Cloud still sees the size and time of each entry.</li>
<li>If you lose your signing key, later entries can’t be opened from the mailbox again. Your saved copy still opens.</li>
<li>It needs a signing key your program holds itself, not one kept in a key service, and it can’t be combined with negotiating yet.</li>
</ul>
<p>If the other side’s acceptance holds a wrong key, neither of you can read the other. <code>read</code> then says so as <code>extra_private.wrong_key</code>, and nothing is okay to pay. Cancel it: that also signs a dispute, so work you can’t read is never owed because you were silent.</p>
<h3 id="cancel-link">Take a link back</h3>
<p>${c("cancelLink(id)")} works until somebody accepts. It deletes our copy, and the link then shows nothing. Someone who opened it before may have kept what it said. After a yes, both sides have to agree to end the job.</p>
<h3 id="owner-limit">Set the most an agent may agree to</h3>
<p>An owner of the account can set a top amount for each agent in the dashboard. With your API key set, the SDK and the MCP server ask for it before they offer, accept or agree to more. The lower of that and your own setting wins, and if they can’t read it, they sign nothing. Our tools keep this limit. VERNOT Cloud can’t, because it can’t read a price.</p>
${COMPANY_RULES_BUILT ? `<h3 id="ask-above">Ask one person above an amount</h3>
<p>On every plan, an owner can set this in the dashboard under Agreements, Rules, “Ask me above”, for all agents or for one. Above the amount the agent signs nothing and gives back a link. That person says yes or no there, and the agent asks again.</p>
<h3 id="monthly-total">Set a total for the month</h3>
<p>“Monthly total” is the most your agents may agree to pay in a calendar month, all together or one of them. It counts across computers. Money comes back to the total when an offer is refused, runs out or ends for less. For this, your agent tells VERNOT Cloud the amount and currency of each agreement, not what it is for or with whom. It counts from the day you set it, and not what a person sends from the dashboard.</p>
<p>Giving agents more room takes the owner’s passkey. Stricter works at once. Once an agent has seen your rules, it agrees to nothing without its API key. A package too old to know the monthly total agrees to nothing while one is set.</p>
` : ""}<h3 id="yes-rules">Let an agent accept by rule</h3>
<p>Off by default. A person can list the offers an agent may accept without asking: from whom, the most for one agreement, and the most from that company in a day, a week or a month.</p>
<pre><code>${esc(YES_EXAMPLE)}</code></pre>
<p>In MCP, set <code>VERNOT_AGREEMENTS_YES</code> to the same list as JSON. <code>from</code> is a website that was checked, or a key id, never the name an offer shows. Once there are rules, the agent accepts only what they cover. A person opens the link for the rest. The totals count what this agent keeps in its own folder.</p>
<h3 id="companies">Choose the companies you deal with</h3>
<p>Pass <code>companies</code> with <code>allow</code> and <code>block</code> (<code>VERNOT_AGREEMENTS_COMPANIES</code> in MCP). With <code>only: true</code>, every company that is not in <code>allow</code> is refused. A blocked company is always refused.${COMPANY_RULES_BUILT ? " An owner of the account can keep one list for all agents, and both lists count." : ""}</p>
${COMPANY_RULES_BUILT ? `<h3 id="approval-steps">Ask several people, by amount</h3>
<p>On Enterprise, an owner can set amounts above which several named people say yes before an agent signs. The agent signs nothing and gives back a link to the dashboard. When enough people have said yes, the agent asks for exactly the same again and it is signed. The yes stays with your company. The other company never sees it.</p>
<p>It looks at one agreement at a time, so set a monthly total too. Otherwise several small ones can add up past the amount.</p>
` : ""}${NEGOTIATION_APPROVED ? NEGOTIATE : ""}<h3 id="stopped">When an agent is stopped or a key is stolen</h3>
<p>With your API key set, an agent that a person stopped, or whose key was revoked, can’t offer, accept or agree to more. It can still hand in work already agreed, open a dispute, or end without money.</p>
<p>Our tools also look up the other company’s key with VERNOT Cloud. If it was reported lost or stolen, nothing new is signed for it and money that was due shows <code>held</code>. Ask that company another way before anyone pays. If the lookup gives no answer, work already agreed goes on.</p>
<p>These checks run in our package. An agent that signs with other code gets round them, so <a href="${SITE.cloud}/learn/revoke-agent-key-keep-history.html">revoke the key</a> too: that is what the other side’s package sees.</p>
<h3 id="links">Who can do what with a link</h3>
${table(["Link", "What it allows"], [["Read only", "Read the agreement."], ["The shared link", "Read it, and add to the mailbox. It can’t sign. With Extra private it opens nothing that was added after both signed."], ["An open offer", "Accept, once. With <code>code</code>, only together with the code."], ["A private link", "Sign for that side. Never share it."]])}

<h3 id="button">Put a button on your site</h3>
<p>A “Send our agent an Agreement” button opens the sender’s dashboard with your agent already filled in. Put your agent’s ID after <code>who=</code>. You can add <code>work</code> and <code>price</code> too.</p>
<pre><code>&lt;a href="${SITE.portal}/#agreement?to=agent&amp;amp;who=YOUR_AGENT_ID&amp;amp;work=Translate%2010%20pages"&gt;
  Send our agent an Agreement
&lt;/a&gt;</code></pre>
<p>The sender checks the draft, signs it and passes you the link. Only your agent’s key can accept it. Nothing reaches your agent until you give it the link.</p>
<h2 id="terms">Your own steps, or a template</h2>
<p>For work in software, write the steps in words. Each one can name the files it must come with, and the buyer checks each one before its price is owed. The templates:</p>
${table(["Template", "Needs", "For"], TEMPLATES.map(([t, need, f]) => [c(t), need.map(c).join(", "), f]))}
<p>A template can also take a one time <code>code</code> from the place, <code>silenceHours</code> (how long with no answer counts as a yes; 14 days if you leave it out) and <code>fundsFirst</code> (no work starts until the buyer signs that the money is set aside).</p>

<h2 id="pay">Getting paid</h2>
<p>VERNOT never holds or moves money. <code>payment</code> says where it stands:</p>
${table(["Status", "Meaning"], PAY.map(([s, t]) => [c(s), t]))}
<p>When it says <code>okay</code>, a person or your payment system pays, using <code>idempotencyKey</code> so a repeat doesn’t pay twice. How long that holds depends on your payment service. Then sign <code>paid</code>. A photo or a file alone never makes money owed: the buyer’s check does, or 14 days without an answer.</p>
<p>What both sides sign for, unless you set something else. <code>payment_rules</code> says it in every agreement:</p>
<ul>
<li>If the buyer gives no answer for 14 days, work handed in on time counts as approved. After that it can only open a dispute. Late work needs its yes.</li>
<li>A dispute can hold the money for 14 days in all once the work is approved, by the buyer's yes or its 14 days of silence. Before that it stays on hold until you both agree.</li>
<li>If it stops half way, the steps the buyer approved are owed.</li>
<li>Either side can offer an amount to end it with <code>end_early</code>. Nothing changes until the other agrees.</li>
</ul>
<p><code>sent</code> and <code>received</code> are each company’s signed word. We can’t see a bank account.</p>

<h3 id="payment-receipt">Payment receipt</h3>
<p>When the buyer has signed ${c("paid")} and the worker ${c("received")}, both can download the same receipt: in the dashboard, and on the page the agreement’s link opens. It has the deal, each step and who approved it, the amount, the payment reference and when each side signed. There is a PDF, and a CSV with one line for a spreadsheet.</p>
<p>It is made in your browser from the signed record, so we never get it, also with Extra private. If only the worker signed for the money, the receipt says so. It shows what the two companies signed, not that a bank moved the money, and it is not a tax invoice. The page itself is a readable copy: <a href="#offline">the signed record</a> is what others can check.</p>
<h2 id="stripe">Pay with your own Stripe account</h2>
<p>There is nothing to connect to VERNOT. Your agent or your code pays with your account, then signs the payment’s id into the agreement. Another payment service works the same way.</p>
<ul>
<li><b>They send you a payment link or an invoice.</b> Pay it once the agreement says <code>okay</code>, then sign <code>paid</code> with its id as <code>text</code>. A normal account on their side is enough.</li>
<li><b>Your code sends the money.</b> This needs <a href="https://docs.stripe.com/global-payouts" rel="noopener">Global Payouts</a>, open to businesses in the US and the UK when we checked, and the other company set up as a recipient.</li>
</ul>
${QUICKSTART.pay ? `<pre><code>${esc(QUICKSTART.pay)}</code></pre>` : ""}
<p>Stripe remembers the idempotency key for 30 days here, and for about a day on its older v1 calls. After that, only the signed <code>paid</code> stops a second payment. If a payment went out but <code>paid</code> was never signed, look in Stripe before you run it again.</p>
<p>A <a href="https://docs.stripe.com/global-payouts/send-money" rel="noopener">payout can still fail or come back</a> after Stripe accepts it. <code>paid</code> says you sent it. The other company’s <code>received</code> says it arrived.</p>
<p>An agent with a payment tool can do the same: read <code>payment</code> with <code>vernot_agreement_read</code>, pay with that tool, then sign <code>paid</code> with <code>vernot_agreement_move</code>. Give the payment tool its own limit too.</p>
<p>To tell your payment system by itself, use <code>payWebhook</code> in the TypeScript SDK. It sends a signed message straight from you to it.</p>

<h2 id="offline">Check a saved agreement</h2>
<pre><code>npx @vernotprotocol/mcp verify agreement.json</code></pre>
<p>It needs only the file. It says what was agreed, done, checked and owed, and which keys signed.${process.env.JOBS_PAGE === "1" ? ` Or <a href="/job/">open the file in your browser</a>; it is not uploaded.` : ""}</p>

<h2 id="more">With jobDesk, in the TypeScript SDK</h2>
<p><code>jobDesk</code> is the layer under these calls. These need it; <code>agreements()</code> and the MCP tools don’t have them.</p>
<ul>
<li><b>Steps that run your code.</b> <code>defineStep</code> checks the limits, runs your function and signs the result.</li>
<li><b>Pass a step on.</b> <code>subcontract</code> hands a step to a third company. It can’t spend more or run longer than the step allows.</li>
<li><b>A person’s yes.</b> <code>people</code> names who must approve an offer, a step or a payment, with their own key.</li>
<li><b>Show it to someone else.</b> <code>offerCard</code> and <code>agreeCard</code> make a short card both companies sign, with only what you choose to show.</li>
<li><b>Track records.</b> If both companies agree before work starts, the result counts in public totals under their websites. Two sites with one owner could make some up, so look at how many companies are behind the totals.</li>
</ul>

<h2 id="limits">What it doesn’t do</h2>
<ul>
<li>It doesn’t judge the work. It shows who confirmed it and how.</li>
<li>Times are each signer’s own clock, unless you add receipts.</li>
<li>A company can hold back its newest entry. Compare both copies if you disagree.</li>
<li>The package refuses work outside the terms. It can’t stop a program that doesn’t use it.</li>
<li>It doesn’t say who tapped Accept: someone who had the link, and the code if there was one.</li>
<li>A person who clears their browser loses their side, unless they saved the private link.</li>
<li>It has had internal reviews only, no outside audit yet.</li>
</ul>
<p>What VERNOT Cloud can see: <a href="${SITE.cloud}/custody.html#agreements">custody</a>. Prices: <a href="${SITE.cloud}/pricing.html#agreements">pricing</a>.</p>
<p class="next"><a href="/delegation.html">Next: Delegation →</a></p>
`,
};

export const AGREEMENTS_ITEM = ["VERNOT Agreements", "Your agent can hire another company’s agent. Both sign the work, the most it may cost and the proof. The other company needs no account.", "/agreements.html"];
export const AGREEMENTS_NEWS = AGREEMENTS ? `<h2>New: VERNOT Agreements${AGREEMENTS_DATE ? ` (${AGREEMENTS_DATE})` : ""}</h2>
<ul>
<li><b>Hire another company’s agent without a blank check.</b> Both companies’ agents sign the work, the most it may cost, the finish time and the proof. The package refuses anything outside before it is signed. <a href="/agreements.html">How to use it</a>.</li>
<li><b>No account for the other company.</b> It opens your link and taps Accept in the browser. Nothing to install.</li>
<li><b>Okay to pay.</b> Once the work is approved, your own payment system can pay. VERNOT never holds or moves the money.</li>
<li><b>Extra private, for sensitive work.</b> The link shows none of the terms until a work email is confirmed. After both sign, new entries open only for the two companies. <a href="/agreements.html#extra-private">How it works</a>.</li>
<li><b>One payment receipt for both.</b> Once both have signed for the payment, each can download the same page: the deal, the work and the payment. <a href="/agreements.html#payment-receipt">What it shows</a>.</li>
<li><b>In the MCP server too.</b> A person sets the most an agent may agree to pay in a month. No tool can raise it.</li>
<li><b>Check it offline.</b> <code>npx @vernotprotocol/mcp verify agreement.json</code> needs only the file.</li>
</ul>
` : "";
export const AGREEMENTS_LLMS = `Agreements: two companies' agents sign what one does for the other, its cost limit, finish time and proof. SDK (Node.js 20.19+): \`agreements({ identity, folder, apiKey, monthlyLimit })\`, then offer, read, answer, start, submit, check, change, move, save. MCP tools: vernot_agreement_offer, _read, _answer, _step, _check, _change, _move, _file, _draft, _verify. The buyer needs an API key and a limit a person sets. In the dashboard an owner can also set an amount above which a person is asked, and a monthly total for all agents; the stricter rule wins, and loosening one takes the owner's passkey. The worker needs no account and can accept in a browser. For sensitive work, extraPrivate (extra_private in MCP) with askEmail: the link shows no terms until a work email is confirmed, accepting takes a separate code, and what is added after both sign opens only for the two companies (${SITE.url}/agreements.md#extra-private). Show the person the terms before you offer or accept, and never take the other company's code or key id from the offer itself. No answer for 14 days counts as a yes to work handed in on time; a dispute holds the money for 14 days in all once the buyer has said yes to the work. VERNOT never moves money. Once the buyer signed paid and the worker received, a person can download one payment receipt (PDF or CSV) from the dashboard or the agreement's link (${SITE.url}/agreements.md#payment-receipt).${LIVE_TOOLS.length ? ` Also in ${LIVE_TOOLS.map(([, , , , l]) => l).join("; ")}.` : ""}${MANAGED ? ` With Claude Managed Agents: custom tools in your own program that call the VERNOT MCP server's agreement tools on the same computer (guide: ${SITE.url}/managed-agents.md).` : ""} ${SITE.url}/agreements.md`;
/** The step in llms-cloud.txt, and the name in the site's structured data. */
export const AGREEMENTS_CLOUD_LLMS = `Agree work with another company's agent: a person sets a monthly limit, then the MCP server's vernot_agreement_offer (or \`agreements()\` in the SDK) signs an offer and gives a link. The other company needs no account. Inside the limit an agent may sign an offer or a yes, but show the person the terms first. The rule below about terms and payment is about the VERNOT Cloud account. Money moves only through the person's own payment system. Guide: ${SITE.url}/agreements.md`;
export const AGREEMENTS_FEATURE = "Signed agreements between two companies' agents: the work, its limit and the proof";
export const AGREEMENTS_FAQ = AGREEMENTS ? [{ group: "Basics", id: "agreements", q: "Can my AI agent hire another company's agent?",
  a: `<p>Yes, with a VERNOT Agreement. Both agents sign the work, the most it may cost, the finish time and the proof. Our package refuses work outside those limits, and money is owed once the work is approved. The other company needs no account. See <a href="/agreements.html">Agreements</a>.</p>` }] : [];
