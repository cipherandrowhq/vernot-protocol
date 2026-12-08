// Token cost of the same agent traffic as A2A / MCP JSON-RPC vs VERNOT-J (signature left out).
import { getEncoding } from "js-tiktoken";
import { writeFileSync } from "node:fs";

const enc = { o200k: getEncoding("o200k_base"), cl100k: getEncoding("cl100k_base") };
let s = 20261204; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
const pick = (a) => a[Math.floor(rnd() * a.length)];
const hex = (n) => Array.from({ length: n }, () => "0123456789abcdef"[Math.floor(rnd() * 16)]).join("");
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
const jcs = (v) => v === null || typeof v !== "object" ? JSON.stringify(v) : Array.isArray(v) ? "[" + v.map(jcs).join(",") + "]" :
  "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + jcs(v[k])).join(",") + "}";

const cities = ["Chicago IL", "Dallas TX", "Atlanta GA", "Denver CO", "Memphis TN", "Phoenix AZ", "Columbus OH", "Reno NV"];
const tools = [
  () => ({ name: "search_invoices", arguments: { quarter: pick(["Q1", "Q2", "Q3", "Q4"]), status: pick(["unpaid", "paid", "disputed"]), customer_id: "cus_" + hex(4), limit: pick([10, 25, 50]) } }),
  () => ({ name: "verify_carrier", arguments: { mc_number: String(100000 + Math.floor(rnd() * 900000)), include_insurance: true } }),
  () => ({ name: "quote_lane", arguments: { origin: pick(cities), destination: pick(cities), equipment: pick(["dry_van", "reefer", "flatbed"]), pickup_date: "2026-12-" + String(5 + Math.floor(rnd() * 20)).padStart(2, "0") } }),
  () => ({ name: "get_weather", arguments: { city: pick(cities), days: pick([1, 3, 5]) } }),
];
const results = [
  () => `Found ${Math.floor(rnd() * 40)} unpaid invoices totalling $${(rnd() * 90000).toFixed(2)}. Oldest is ${Math.floor(rnd() * 90)} days past due.`,
  () => `Carrier is active, insured to $1,000,000 cargo and $${pick(["750,000", "1,000,000"])} auto liability. No open safety alerts.`,
  () => `Spot rate ${pick(cities)} to ${pick(cities)}: $${(1.8 + rnd()).toFixed(2)} per mile, fuel surcharge $${(0.4 + rnd() * 0.3).toFixed(2)}. Market tightening this week.`,
  () => `Forecast: ${pick(["clear", "light snow", "rain", "high winds"])}, high ${Math.floor(20 + rnd() * 60)}F. ${pick(["No delays expected.", "Expect 1 to 2 hour delays on I-80.", "Chain laws possible in the mountains."])}`,
];
const notes = [
  () => `Can you book the ${pick(cities)} load for tomorrow if the rate stays under $${(2 + rnd()).toFixed(2)} per mile? Shipper needs a pickup window before 10am.`,
  () => `Done. I booked carrier MC ${100000 + Math.floor(rnd() * 900000)} at the quoted rate and sent the rate confirmation. Tracking link goes out at pickup.`,
  () => `Heads up: the consignee in ${pick(cities)} changed dock hours to 6am to 2pm. I moved delivery to Thursday and told the driver.`,
  () => `Please review the detention charge of $${Math.floor(50 + rnd() * 300)} on load ${hex(6)}. The driver waited ${(2 + rnd() * 4).toFixed(1)} hours at the receiver.`,
];

function traffic(n) {
  const out = []; let t = Date.parse("2026-12-04T06:00:00.000Z"); let rpc = 1;
  const ctx = "ctx-" + hex(6), task = "task-" + hex(6);
  for (let i = 0; i < n; i++) {
    t += Math.floor(rnd() * 60000);
    const ts = new Date(t).toISOString(), kind = i % 10 < 4 ? "note" : i % 10 < 7 ? "call" : "result";
    if (kind === "note") {
      const text = pick(notes)(), mid = uuid(), role = pick(["ROLE_USER", "ROLE_AGENT"]);
      out.push({
        kind,
        a2a: { jsonrpc: "2.0", id: rpc++, method: "message/send", params: { message: { kind: "message", messageId: mid, role: role === "ROLE_USER" ? "user" : "agent", contextId: ctx, taskId: task, parts: [{ kind: "text", text }] } } },
        vernot: { id: mid, type: role === "ROLE_USER" ? "task_request" : "agent_message", content: text, confidence: null, metadata: { a2a_role: role, a2a_context_id: ctx, a2a_task_id: task }, timestamp: ts },
      });
    } else if (kind === "call") {
      const c = pick(tools)(), id = rpc++;
      out.push({ kind, a2a: { jsonrpc: "2.0", id, method: "tools/call", params: c },
        vernot: { id: "req_" + hex(12), type: "tool_call", content: jcs(c), confidence: null, metadata: {}, timestamp: ts } });
    } else {
      const text = pick(results)(), id = rpc++;
      out.push({ kind, a2a: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: false } },
        vernot: { id: "resp_" + hex(12), type: "tool_result", content: jcs({ content: [{ type: "text", text }], isError: false }), confidence: 0.9, metadata: { in_reply_to: "req_" + hex(12) }, timestamp: ts } });
    }
  }
  return out;
}

const count = (e, str) => enc[e].encode(str).length;
const forms = {
  "MCP / A2A JSON-RPC": (m) => JSON.stringify(m.a2a),
  "VERNOT-J": (m) => JSON.stringify(m.vernot),
  "MCP / A2A JSON-RPC, pretty": (m) => JSON.stringify(m.a2a, null, 2),
  "VERNOT-J, pretty": (m) => JSON.stringify(m.vernot, null, 2),
};
const out = { generated_at: new Date().toISOString(), mix: "40% A2A messages, 30% MCP tool calls, 30% MCP tool results", tokenizers: Object.keys(enc), sizes: [], per_kind: {} };
for (const n of [10, 100, 1000]) {
  const msgs = traffic(n); const row = { messages: n, tokens: {}, chars: {} };
  for (const e of Object.keys(enc)) row.tokens[e] = Object.fromEntries(Object.entries(forms).map(([k, f]) => [k, msgs.reduce((a, m) => a + count(e, f(m)), 0)]));
  row.chars = Object.fromEntries(Object.entries(forms).map(([k, f]) => [k, msgs.reduce((a, m) => a + f(m).length, 0)]));
  out.sizes.push(row);
  if (n === 1000) for (const kind of ["note", "call", "result"]) {
    const ms = msgs.filter((m) => m.kind === kind);
    out.per_kind[kind] = Object.fromEntries(Object.entries(forms).map(([k, f]) => [k, +(ms.reduce((a, m) => a + count("o200k", f(m)), 0) / ms.length).toFixed(1)]));
    out.per_kind[kind].example_jsonrpc = JSON.stringify(ms[0].a2a); out.per_kind[kind].example_vernot = JSON.stringify(ms[0].vernot);
  }
}
writeFileSync(process.argv[2], JSON.stringify(out, null, 1));
for (const r of out.sizes) console.log(r.messages, JSON.stringify(r.tokens));
console.log(JSON.stringify(out.per_kind, (k, v) => k.startsWith("example") ? undefined : v));
