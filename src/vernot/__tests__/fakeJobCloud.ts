// A stand-in for VERNOT Cloud's job rooms, as a fetch function. `down` cuts the connection.
import { roomPostHash } from "../jobRoom";

export function fakeJobCloud() {
  const rooms = new Map<string, { post: string; /** The API key that made it. */ by?: string; items: { n: number; at: string; ct: string }[]; work_email?: string; readers?: string[]; ended?: boolean; until?: string; emails: { site: string; key_id: string; at: string }[]; code?: string }>(), hits: { method: string; path: string; auth: string | null }[] = [];
  const res = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  let made = 0; // an id is never used again, also after a delete
  const expires_at = new Date(Date.now() + 90 * 86_400_000).toISOString();
  const self = {
    /** The mailbox's own clock. */
    now: () => Date.now(),
    down: false, rooms, hits, mails: [] as string[], /** What agreements/limits answers. Left out: no rules. */ rules: undefined as undefined | { status?: number; body: unknown }, /** Signed answers, by the hash of what was asked; and every ask. */ answers: new Map<string, unknown[]>(), asks: [] as Record<string, unknown>[],
    fetch: async (url: string, init: RequestInit = {}): Promise<Response> => {
      if (self.down) throw new TypeError("fetch failed");
      const u = new URL(url), method = init.method ?? "GET", auth = new Headers(init.headers).get("authorization"), body = typeof init.body === "string" ? JSON.parse(init.body) : {};
      hits.push({ method, path: u.pathname, auth });
      const m = /\/jobs(?:\/([^/]+))?(?:\/(items|finished|ended|started|email))?$/.exec(u.pathname);
      if (u.pathname.endsWith("/owner-check")) return res({ owner_verified: false });
      if (u.pathname.endsWith("/agreements/limits")) return res(self.rules ? self.rules.body : {}, self.rules?.status);
      if (u.pathname.endsWith("/agreements/approvals")) {
        if (!auth) return res({ error: "unauthorized" }, 401);
        if (method === "POST") { self.asks.push(body); return res({ ok: true }); }
        return res({ records: self.answers.get(u.searchParams.get("target")!) ?? [] });
      }
      if (!m) return res({ error: "not_found" }, 404);
      if (!m[1]) {
        if (!auth) return res({ error: "unauthorized" }, 401);
        const id = `J${String(++made).padStart(21, "0")}`;
        rooms.set(id, { post: body.post_hash, by: auth, items: [], work_email: body.work_email, ...(body.reader ? { readers: [body.reader] } : {}), emails: [] });
        return res({ id, created_at: new Date().toISOString(), expires_at }, 201);
      }
      const r = rooms.get(m[1]);
      if (!r) return res({ error: "not_found" }, 404);
      if (!m[2] && method === "DELETE") { if (!auth) return res({ error: "unauthorized" }, 401); const n = u.searchParams.get("after"); if (n !== null && r.items.length > Number(n)) return res({ error: "news" }, 409); rooms.delete(m[1]); return res({ ok: true }); }
      const shut = !!r.readers && !(auth && auth === r.by) && !r.readers.includes(roomPostHash(new Headers(init.headers).get("x-vernot-reader") ?? ""));
      if (m[2] === "items") {
        if (roomPostHash(body.proof) !== r.post) return res({ error: "forbidden" }, 403);
        if (shut) return res({ error: "work_email_first", work_email: r.work_email }, 403);
        const at = new Date(self.now()).toISOString();
        if (body.after !== undefined && r.items.length > body.after) return res({ error: "news" }, 409);
        r.items.push({ n: r.items.length + 1, at, ct: body.ct });
        return res({ n: r.items.length, at }, 201);
      }
      if (m[2] === "email") {
        // The real rules are in jobRoomStore.ts and are tested there. The code is always 123456.
        if (body.address) { self.mails.push(body.address); r.code = body.key_id; return res({ sent: true }); }
        if (body.code !== "123456" || r.code !== body.key_id) return res({ error: "wrong_code", message: "That code is wrong. 4 tries left." }, 400);
        const e = { site: r.work_email!, key_id: body.key_id, at: new Date(self.now()).toISOString() };
        if (r.readers && body.reader) r.readers.push(body.reader);
        r.emails.push(e); return res(e);
      }
      if (m[2] === "ended") r.ended = true;
      if (m[2]) return res({ ok: true });
      if (shut) return res({ error: "work_email_first", work_email: r.work_email }, 403);
      return res({ items: r.items.filter((x) => x.n > Number(u.searchParams.get("after") ?? 0)), more: false, expires_at: r.until ?? expires_at, ...(r.emails.length ? { emails: r.emails } : {}), ...(auth ? { yours: auth === r.by } : {}) });
    },
  };
  return self;
}
