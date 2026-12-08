// SPDX-License-Identifier: Apache-2.0
/** The trail viewer page: one self-contained document, no outside requests. */
export const VIEWER_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>VERNOT trail viewer</title>
<style>
:root{--bg:#f7f6f2;--fg:#1c1c1a;--mute:#6b6a63;--line:#dedcd3;--card:#fff;--ok:#1d7a46;--okbg:#e6f4ec;--bad:#b3261e;--badbg:#fbe9e7;--warn:#8a5a00;--warnbg:#fff4dc;--acc:#24408e}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--fg:#ecebe6;--mute:#9b9a92;--line:#33332f;--card:#1d1d1b;--ok:#6fcf97;--okbg:#18301f;--bad:#f28b82;--badbg:#3a1d1b;--warn:#f2c06b;--warnbg:#33290f;--acc:#9fb4ff}}
*{box-sizing:border-box}body{margin:0;font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;background:var(--bg);color:var(--fg)}
header{padding:14px 20px;border-bottom:1px solid var(--line);display:flex;gap:12px;align-items:baseline}
header b{font-size:16px;letter-spacing:.04em}header span{color:var(--mute)}
main{display:grid;grid-template-columns:280px 1fr;min-height:calc(100vh - 50px)}
@media (max-width:800px){main{grid-template-columns:1fr}}
nav{border-right:1px solid var(--line);padding:10px;overflow:auto}
nav button{display:block;width:100%;text-align:left;border:1px solid transparent;background:none;color:inherit;padding:8px 10px;border-radius:8px;cursor:pointer;font:inherit}
nav button:hover{background:var(--card)}nav button.on{background:var(--card);border-color:var(--line)}
nav small{display:block;color:var(--mute)}
section{padding:18px 22px;overflow:auto}
.banner{border-radius:10px;padding:12px 14px;margin-bottom:14px}
.ok{background:var(--okbg);color:var(--ok)}.bad{background:var(--badbg);color:var(--bad)}.warn{background:var(--warnbg);color:var(--warn)}
.stats{display:flex;gap:10px;flex-wrap:wrap;margin:0 0 16px}
.stat{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:8px 12px;min-width:110px}
.stat b{display:block;font-size:20px}.stat small{color:var(--mute)}
.tools{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px}
.tools a,.tools button,.rec button{font:inherit;border:1px solid var(--line);background:var(--card);color:var(--acc);border-radius:8px;padding:6px 10px;cursor:pointer;text-decoration:none}
.rec{background:var(--card);border:1px solid var(--line);border-radius:10px;margin:0 0 8px;padding:10px 12px}
.rec.result{margin-left:28px}
.rec .top{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.pill{font-size:12px;border-radius:999px;padding:1px 8px}
.k{color:var(--mute);font-size:12px}
code,pre{font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace}
pre{white-space:pre-wrap;word-break:break-word;background:var(--bg);border-radius:8px;padding:8px;margin:8px 0 0;max-height:260px;overflow:auto}
details summary{cursor:pointer;color:var(--mute);font-size:12px;margin-top:6px}
.empty{color:var(--mute);padding:30px 0}
.tamper{margin-top:8px;font-size:13px}
</style></head><body>
<header><b>VERNOT</b><span>signed trail viewer · local only · nothing leaves this machine</span></header>
<main><nav id="list"></nav><section id="view"><p class="empty">Loading…</p></section></main>
<script>
const $=(t,a={},...kids)=>{const e=document.createElement(t);for(const[k,v]of Object.entries(a)){if(k==="class")e.className=v;else if(k.startsWith("on"))e.addEventListener(k.slice(2),v);else e.setAttribute(k,v)}for(const c of kids.flat())if(c!=null)e.append(c);return e};
const short=s=>s?s.slice(0,12)+"…":"";
const pretty=v=>JSON.stringify(v,null,2);
let current=null,lastSig="";
async function j(u){const r=await fetch(u);return r.json()}
async function loadList(){
  const list=await j("/api/trails");const nav=document.getElementById("list");nav.replaceChildren();
  if(!list.length){nav.append($("p",{class:"empty"},"No trails yet."));document.getElementById("view").replaceChildren(
    $("h2",{},"No trails yet"),$("p",{},"Wrap any stdio MCP server and every tool call gets a signed record:"),
    $("pre",{},"npx @vernotprotocol/mcp run -- npx -y @modelcontextprotocol/server-filesystem ~/Documents"),
    $("p",{},"Or see it catch tampering first:"),$("pre",{},"npx @vernotprotocol/mcp demo"));return}
  if(!current){const want=new URLSearchParams(location.search).get("trail");current=list.some(t=>t.file===want)?want:list[0].file}
  for(const t of list)nav.append($("button",{class:t.file===current?"on":"",onclick:()=>{current=t.file;lastSig="";loadList()}},t.name,$("small",{},new Date(t.started_at).toLocaleString()+" · "+t.records+" records · "+t.mode)));
  await show();
}
function badge(x){
  if(x.action==="allowed")return $("span",{class:"pill ok"},"signed call, verified");
  if(x.action==="refused")return $("span",{class:"pill bad"},"refused: "+(x.reason||""));
  if(x.action==="would_refuse")return $("span",{class:"pill warn"},"unsigned · --enforce would refuse");
  return null}
async function show(){
  const d=await j("/api/trail/"+encodeURIComponent(current));const sig=JSON.stringify([current,d.records.length,d.report.ok]);
  if(sig===lastSig)return;lastSig=sig;
  const v=document.getElementById("view");v.replaceChildren();const m=d.meta||{};const rep=d.report;const recs=d.records;
  v.append($("h2",{style:"margin:0 0 10px"},m.name||current));
  v.append(rep.ok?$("div",{class:"banner ok"},"✓ All "+rep.records+" records verify: every post-quantum signature checks and the hash chain is unbroken. Signed by key "+short(rep.signer)+(m.key_source?" ("+m.key_source+")":"")+".")
    :$("div",{class:"banner bad"},"✗ This trail does not verify: "+rep.problems.join("; ")));
  if(d.signer_pinned===false)v.append($("div",{class:"banner warn"},"⚠ Signer not pinned: key "+short(m.signer&&m.signer.key_id||"")+" is not this machine's key or a pinned peer. The signer is read from the file beside the trail, so a rewritten trail signed with another key would also verify. Check the key with its owner, then run: vernot-mcp peer add <key_id> <public_key>"));
  const would=recs.filter(r=>r.view.action==="would_refuse").length,refused=recs.filter(r=>r.view.action==="refused").length;
  if(m.mode==="observe")v.append($("div",{class:"banner warn"},"Observe mode: every call went through. "+would+" call(s) were unsigned, so --enforce would have refused them."));
  const ms=recs.map(r=>r.view.ms).filter(x=>typeof x==="number");
  const st=(n,l)=>$("div",{class:"stat"},$("b",{},String(n)),$("small",{},l));
  v.append($("div",{class:"stats"},st(recs.filter(r=>r.kind==="tool_call").length,"tool calls"),st(recs.filter(r=>r.view.isError).length,"errors"),
    st(refused,"refused"),st(ms.length?Math.round(ms.reduce((a,b)=>a+b,0)/ms.length)+" ms":"–","avg tool time"),st(recs.length,"signed records")));
  v.append($("div",{class:"tools"},
    $("a",{href:"/api/export/"+encodeURIComponent(current)},"Download shareable trace (values removed)"),
    $("a",{href:"/api/export/"+encodeURIComponent(current)+"?values=1"},"Download full trace")));
  v.append($("p",{class:"k"},"Anyone can check a trace you send them: npx @vernotprotocol/mcp verify <file> --key-id "+(rep.signer||(m.signer&&m.signer.key_id)||"")));
  const seqOf={};for(const r of recs)if(r.view.msgId)seqOf[r.view.msgId]=r.seq;
  for(const r of recs){
    const x=r.view,out=$("div",{class:"tamper"});
    const reply=x.metadata&&seqOf[x.metadata.in_reply_to];
    const title=r.kind==="tool_call"?"→ "+(x.name||"tool call"):r.kind==="tool_result"?"← result"+(reply!=null?" of #"+reply:""):r.kind;
    const box=$("div",{class:"rec "+(r.kind==="tool_result"?"result":"")},
      $("div",{class:"top"},$("b",{},title),$("span",{class:"k"},"#"+r.seq+" · "+new Date(r.signed_at).toLocaleTimeString()),
        badge(x),typeof x.ms==="number"?$("span",{class:"k"},x.ms+" ms"):null,x.isError?$("span",{class:"pill bad"},"error"):null));
    box.append(r.values?$("pre",{},pretty(r.values)):$("div",{class:"k"},"values not kept in this file"));
    box.append($("details",{},$("summary",{},"signed record"),$("pre",{},"wire_sha256 "+r.wire_sha256+"\\nsigned content "+(x.content||"")+"\\nsigned metadata "+pretty(x.metadata||{}))));
    box.append($("div",{style:"margin-top:8px"},$("button",{onclick:async()=>{const t=await j("/api/tamper/"+encodeURIComponent(current)+"?seq="+r.seq);
      out.replaceChildren($("span",{class:t.report.ok?"pill ok":"pill bad"},t.report.ok?"still verifies":"caught"),document.createTextNode(" We "+t.what+" in a copy. The verifier says: "+(t.report.problems[0]||"ok")))}},"What if someone edits this record?"),out));
    v.append(box);
  }
}
loadList();setInterval(()=>{if(current)show().catch(()=>{})},2000);
</script></body></html>`;
