// Home page: one live code panel (delegation, handoffs, approvals) in place of three still sections. Every result comes
// from the open SDK running in the tab (live-lab/entry.ts -> assets/live-lab.js, fetched when the panel is near).
// Added at build time, after the translation fingerprints are taken, so the 24 home translations stay valid. Its own
// translations are in content/words/<lang>.json; code, results and record text stay English. assets/live.js drives it.
import { existsSync, readFileSync } from "node:fs";
export const words = lang => (f => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null))(new URL(`./words/${lang}.json`, import.meta.url));
const k = t => `<span class="k">${t}</span>`, s = t => `<span class="s">${t}</span>`, c = t => `<span class="c">${t}</span>`, v = (id, t) => `<b data-v="${id}">${t}</b>`;
const CODE = {
  delegation: `${k("const")} first = ${k("await")} issueGrant(jane, {
  subject: agent.keyId, scope: [${s('"mcp:tool:pay_invoice"')}],
  caveats: [{ type: ${s('"max"')}, field: ${s('"/amount"')}, value: ${v("first", "50000")} }],
});
${k("const")} second = ${k("await")} issueGrant(agent, {
  parent: first, subject: bot.keyId,
  scope: [${s('"mcp:tool:pay_invoice"')}],
  caveats: [{ type: ${s('"max"')}, field: ${s('"/amount"')}, value: ${v("second", "10000")} }],
});
${c("// Globex, before it acts")}
${k("await")} checkMessageDelegation(msg, signerKeyId,
  { action: ${s('"mcp:tool:pay_invoice"')}, args: { amount: ${v("amount", "12400")} } },
  { resolver, trustedRoots: [jane.keyId], required: ${k("true")} });`,
  handoffs: `${k("const")} trail = ${k("new")} Trail({ identity: agent, peers });
${k("await")} trail.call(${s('"q"')}, ${s('"get_quote"')}, { lane: ${s('"Chicago to Dallas"')} });
${k("await")} trail.result(${s('"q"')}, { rate: ${s('"$2.41 per mile"')} });
${k("await")} trail.handoff(${s('"planner-agent"')}, ${s('"booking-agent"')});
${k("await")} trail.seal();
${c("// later, on any machine")}
<span data-tamper>${c("// the copy is untouched")}</span>
${k("await")} verifyTrail(records, peers, { requireSealed: ${k("true")} });`,
  approvals: `${k("const")} call = ${k("await")} trail.call(${s('"p"')}, ${s('"pay_invoice"')}, { amount: 12400 });
<span data-ask>${k("await")} trail.approval(${s('"p"')}, ${k("await")} signApproval(jane, {
  agent: agent.keyId, action: ${s('"mcp:tool:pay_invoice"')},
  target: call.wire_sha256, decision: ${v("decision", '"approved"')},
}));</span>
${k("await")} trail.result(${s('"p"')}, ${s('"paid"')});

${k("await")} verifyTrail(trail.records, peers, { approvals: {
  approvers: [jane.keyId], require: [${s('"pay_invoice"')}],
} });`,
};
const range = (id, label, min, max, step, val) => `<label class="lc-range"><span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${val}" data-r="${id}" aria-valuetext="$${val.toLocaleString("en-US")}"><output>$${val.toLocaleString("en-US")}</output></label>`;
const choices = (name, label, list) => `<div class="lc-pick" role="group" aria-label="${label}">${list.map(([id, t], i) => `<button type="button" data-${name}="${id}" aria-pressed="${i === 0}">${t}</button>`).join("")}</div>`;
const lim = (id, who, what, val) => `<li data-lim="${id}"><b class="mono">${who}</b><span>${what} <em data-amt>${val}</em></span><i class="lc-bar"><u></u></i></li>`;
const rec = (i, kind, text) => `<li data-rec="${i}"><i></i><b class="mono">${kind}</b><span lang="en" dir="ltr">${text}</span><code data-hash></code></li>`;
const out = (id, text) => `<div class="lc-out" data-out="${id}" role="status" lang="en" dir="ltr"><pre><code>${text}</code></pre></div>`;
// The result in one plain sentence. {a} and {b} are the amounts; assets/live.js picks the line.
const SAY = {
  delegation: { ok: "Allowed. {a} is within the {b} limit.", over: "Refused. {a} is over the {b} limit.", wide: "Refused. An agent can't hand on more than it was given.", off: "Refused. The agent's key was revoked." },
  handoffs: { ok: "Nothing was changed.", bad: "Failed the check. The copy was changed." },
  approvals: { ok: "Approved. Jane's yes is in the record.", denied: "Failed the check. Jane said no.", none: "Failed the check. Nobody approved it." },
};
const verdict = (id, t) => `<p class="lc-say" data-verdict="${id}"${Object.entries(SAY[id]).map(([k, s]) => ` data-${k}="${t(s)}"`).join("")}>${id === "delegation" ? t(SAY[id].over).replace("{a}", "$12,400").replace("{b}", "$10,000") : t(SAY[id].ok)}</p>`;
const tabs = t => [
  ["delegation", t("Delegation"), t("Send the permission with the message, even to another company."), t("Jane sets a limit. Her agent can hand on less, never more. Another company checks the whole chain offline, with no shared login."),
    range("second", t("Handed on"), 1000, 50000, 1000, 10000) + range("amount", t("Asked for"), 400, 60000, 400, 12400) + `<button type="button" class="lc-btn" data-revoke data-on="${t("Restore the agent's key")}" data-off="${t("Revoke the agent's key")}" aria-pressed="false">${t("Revoke the agent's key")}</button>`,
    `<ul class="lc-lims">${lim("first", "jane@acme", t("allows up to"), "$50,000")}${lim("second", "procurement-agent", t("hands on up to"), "$10,000")}${lim("amount", "invoice-bot", t("asks for"), "$12,400")}</ul>`, `{ ok: false, reason: "delegation_caveat" }`],
  ["handoffs", t("Handoffs"), t("Proof of every handoff, not just a log of it."), t("Each step is signed and names the one before it. Change the copy and see which record gives it away."),
    choices("tamper", t("Change the copy"), [["", t("Untouched")], ["edit", t("Edit a price")], ["remove", t("Remove one")], ["swap", t("Swap two")], ["cut", t("Cut the end")]]),
    `<ol class="lc-recs" data-recs="handoffs">${rec(0, "tool_call", "get_quote, Chicago to Dallas")}${rec(1, "tool_result", '<span data-rate>$2.41</span> per mile')}${rec(2, "handoff", "planner-agent to booking-agent")}${rec(3, "sealed", "4 records, nothing after this")}</ol>`, `{ ok: true, problems: [] }`],
  ["approvals", t("Approvals"), t("A person's yes, signed into the record."), t("Jane signs her decision on one exact call. If the tool ran without it, the check says so."),
    choices("decision", t("What Jane does"), [["approved", t("Jane approves")], ["denied", t("Jane refuses")], ["none", t("Nobody asked")]]),
    `<ol class="lc-recs" data-recs="approvals">${rec(0, "tool_call", "pay_invoice, $12,400")}${rec(1, "approval", '<span data-dec>approved by jane@acme</span>')}${rec(2, "tool_result", "paid")}</ol>`, `{ ok: true, problems: [] }`],
];
const FOOT = '<b>The free SDK lets the receiver refuse. The gateway stops your own agent before the call goes out.</b> This demo is the free SDK, running in this tab with sample keys. Nothing is sent. <a href="/gateway.html">The gateway</a> comes with every VERNOT Cloud plan, with 3 protected agents free each month.';
export const liveSection = lang => {
  const own = lang === "en" ? {} : words(lang), t = s => own?.[s] ?? s, TABS = tabs(t);
  return `<section class="bk-live" id="live"${own ? "" : ' lang="en" dir="ltr"'}><span id="delegation"></span><span id="handoffs"></span><span id="controls"></span><div class="wrap">
<div class="lc-top"><h2>${t("Change a value. See the check.")}</h2>
<div class="hm-tabs" role="tablist" aria-label="${t("What to try")}">${TABS.map(([id, t], i) => `<button type="button" role="tab" id="lct-${id}" aria-controls="lcp-${id}" aria-selected="${i === 0}" tabindex="${i ? -1 : 0}">${t}</button>`).join("")}</div></div>
<div class="lc" data-live data-lab="/assets/live-lab.js">
${TABS.map(([id, , h, p, ctl, view, first], i) => `<div class="lc-p${i ? "" : " on"}" role="tabpanel" id="lcp-${id}" aria-labelledby="lct-${id}"${i ? " inert" : ""}>
<div class="lc-code"><pre tabindex="0" lang="en" dir="ltr" aria-label="${id} code"><code>${CODE[id]}</code></pre><div class="lc-ctl">${ctl}</div></div>
<div class="lc-side"><h3>${h}</h3><p>${p}</p>${view}${verdict(id, t)}${out(id, first)}</div>
</div>`).join("\n")}
</div>
<p class="small lc-foot">${t(FOOT)}</p>
<div class="actions"><a class="btn ghost" href="/delegation.html">${t("How delegation works")}</a><a class="btn ghost" href="/handoff-chains.html">${t("Signed handoff chains")}</a><a class="btn ghost" href="/capabilities.html">${t("Everything VERNOT does")}</a></div>
</div></section>`;
};

export function withLive(body, lang = "en") {
  const a = body.indexOf('<section class="bk-hand bk-deleg" id="delegation">'), c0 = body.indexOf('<section class="bk-hand" id="controls">');
  if (a < 0 || c0 < 0) throw new Error("withLive: home sections not found");
  return body.slice(0, a) + liveSection(lang) + body.slice(body.indexOf("</section>", c0) + 10);
}
