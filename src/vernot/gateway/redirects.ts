/** Keeps a call on the address it was meant for. */
import { neverSent } from "../netErrors";
import { AnswerRefused } from "./answers";

const MAX_HOPS = 5;

/** The same origin, or the same host moving from http to https on the usual ports. */
export const staysHome = (from: URL, to: URL): boolean =>
  (to.protocol === "http:" || to.protocol === "https:") && (from.origin === to.origin
    || (from.protocol === "http:" && to.protocol === "https:" && from.hostname === to.hostname && !from.port && !to.port));

/**
 * A fetch that follows a redirect of a POST only on the same address. Anywhere else would get the message and the headers
 * it carries, and its answer would pass for the real one. A caller that handles redirects itself is left alone.
 */
export function keepHome(inner: typeof fetch): typeof fetch {
  return async (input, init) => {
    if (init?.method !== "POST" || init.redirect !== undefined || input instanceof Request) return inner(input, init);
    let at = new URL(String(input)), next: RequestInit = { ...init, redirect: "manual" };
    for (let hop = 0; ; hop++) {
      const res = await inner(hop ? at.href : input, next).catch((e: unknown) => { throw hop && neverSent(e) ? new AnswerRefused("redirect_failed") : e; });
      const where = [301, 302, 303, 307, 308].includes(res.status) ? res.headers.get("location") : null;
      if (where === null && (res.type as string) !== "opaqueredirect") return res;
      void res.body?.cancel().catch(() => {});
      const to = where !== null && URL.canParse(where, at.href) ? new URL(where, at) : null;
      if (!to || hop >= MAX_HOPS || !staysHome(at, to)) throw new AnswerRefused("redirect_refused");
      at = to;
      if (res.status < 307) {
        // As every fetch does: the next one is a GET without the body.
        const headers = new Headers(next.headers);
        for (const h of ["content-type", "content-length"]) headers.delete(h);
        next = { ...next, method: "GET", body: undefined, headers };
      }
    }
  };
}
