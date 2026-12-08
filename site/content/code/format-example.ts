import { encodeVernotN, decodeVernotN } from "../src/vernot/encoderN";
import { signMessage } from "../src/vernot/core";
(async () => {
  const m: any = { id: "resp_3f9a0c12be44", type: "approval_granted", content: "Approved. Book the load at $2.41/mile.", confidence: 0.95, metadata: { rate_per_mile: 2.41, payment_terms: "NET-30" }, timestamp: "2026-12-04T06:00:00.000Z", signature: "" };
  m.signature = await signMessage(m);
  const json = JSON.stringify(m, null, 2);
  const min = JSON.stringify(m);
  const w = await encodeVernotN(m);
  console.log(json); console.log("pretty", Buffer.byteLength(json), "minified", Buffer.byteLength(min), "N", w.length);
  const h = (a: number, b: number) => Buffer.from(w.slice(a, b)).toString("hex").match(/../g)!.join(" ");
  let o = 0; const seg = (n: number, label: string) => { console.log(`${String(o).padStart(3)} +${n}\t${h(o, o + n)}\t${label}`); o += n; };
  seg(1, "version"); seg(1, "type"); seg(2, "confidence"); seg(7, "id"); seg(8, "timestamp");
  const C = (w[o] << 8) | w[o + 1]; seg(2, "content len"); seg(C, "content");
  seg(2, "meta count"); seg(1, "key1"); seg(1, "tag1"); seg(8, "val1"); seg(1, "key2"); seg(1, "tag2"); seg(1, "val2"); seg(32, "digest");
  console.log("end", o, w.length);
  const d:any=decodeVernotN(w); const srt=(o:any)=>JSON.stringify(Object.fromEntries(Object.entries(o).sort()));console.log("decodes equal:", srt({...d,metadata:srt(d.metadata)})===srt({...m,metadata:srt(m.metadata)}));
})();
