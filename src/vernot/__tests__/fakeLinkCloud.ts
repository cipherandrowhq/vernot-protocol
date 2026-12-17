// A stand-in for VERNOT Cloud's receipt link routes, as a fetch function. Records every request.
import { isLinkId } from "../receipts/link";

export interface Hit { method: string; path: string; auth: string | null; body: any }
const ID = (n: number) => `L${String(n).padStart(21, "0")}`;

export function fakeLinkCloud(o: { key?: string } = {}) {
  const want = `Bearer ${o.key ?? "vk_test_good"}`;
  const links = new Map<string, { ct: string; ack_hash: string; created_at: string; expires_at: string; acks: Array<{ at: string; name_ct?: string }>; notify_url?: string }>();
  const hits: Hit[] = [];
  let n = 0;
  const res = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  const fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    const auth = (init.headers as Record<string, string> | undefined)?.Authorization ?? null;
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    hits.push({ method, path: u.pathname, auth, body });
    const m = /^\/v1\/receipt-links(?:\/([^/]+))?(\/ack)?$/.exec(u.pathname);
    if (!m) return res({ error: "not_found" }, 404);
    const [, id, ack] = m;
    if (!id && method === "POST") {
      if (auth !== want) return res({ error: "unauthorized" }, 401);
      const lid = ID(++n);
      const created = new Date(Date.UTC(2026, 11, 17)).toISOString();
      const expires = new Date(Date.UTC(2026, 11, 17) + body.expires_days * 86400_000).toISOString();
      links.set(lid, { ct: body.ct, ack_hash: body.ack_hash, created_at: created, expires_at: expires, acks: [], ...(body.notify_url ? { notify_url: body.notify_url } : {}) });
      return res({ id: lid, expires_at: expires, ...(body.notify_url ? { webhook_secret: "whsec_" + "A".repeat(43) + "=" } : {}) }, 201);
    }
    if (!id && method === "GET") {
      if (auth !== want) return res({ error: "unauthorized" }, 401);
      return res({ links: [...links].map(([lid, l]) => ({ id: lid, created_at: l.created_at, expires_at: l.expires_at, acks: l.acks.length, last_ack_at: l.acks.at(-1)?.at ?? null })) });
    }
    if (!id || !isLinkId(id)) return res({ error: "not_found" }, 404);
    const l = links.get(id);
    if (!l) return res({ error: "not_found" }, 404);
    if (ack && method === "POST") {
      const a = { at: new Date(Date.UTC(2026, 11, 18, l.acks.length)).toISOString(), ...(body.name_ct ? { name_ct: body.name_ct } : {}) };
      l.acks.push(a);
      return res(a, 201);
    }
    if (method === "GET") return res({ id, ct: l.ct, created_at: l.created_at, expires_at: l.expires_at, acks: l.acks });
    if (method === "DELETE") {
      if (auth !== want) return res({ error: "unauthorized" }, 401);
      links.delete(id);
      return res({ deleted: true });
    }
    return res({ error: "method_not_allowed" }, 405);
  };
  return { fetch, hits, links };
}
