// SPDX-License-Identifier: Apache-2.0
import { exact, json, newTrail, readBody, sameSecret, text, type SignOptions } from "./common";

/** Chatbase refuses a longer answer ("Response is too large"). */
const MAX_ANSWER = 20 * 1024;

export interface ChatbaseOptions extends SignOptions {
  /** What Chatbase sends in the action's Authorization header, after "Bearer ". Make one up; at least 16 characters. */
  secret: string;
  /** Your actions by name. The last part of the URL picks one: `https://you.example/actions/issue_refund`. */
  actions: Record<string, (args: Record<string, unknown>) => unknown>;
}

/**
 * A handler for Chatbase custom actions. The call is signed before your function runs, and its answer before Chatbase
 * gets it, as one trail per call. Your API credentials stay in your function, not in Chatbase.
 *
 *   const handle = chatbaseActions({ identity, secret, onRecord, actions: { issue_refund: (a) => refund(a) } });
 *   export default { fetch: handle };                    // Workers, Deno, Bun, Next.js route handlers
 */
export function chatbaseActions(o: ChatbaseOptions): (req: Request) => Promise<Response> {
  if (typeof o.secret !== "string" || o.secret.length < 16) throw new TypeError("secret needs at least 16 characters");
  return async (req) => {
    const auth = /^Bearer (.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
    if (!await sameSecret(auth, o.secret)) return json(401, { error: "unauthorized" });
    const url = new URL(req.url);
    let name = "";
    try { name = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() ?? ""); } catch { /* no action has such a name */ }
    if (!Object.hasOwn(o.actions, name)) return json(404, { error: "unknown_action" });

    let args: unknown = Object.fromEntries(url.searchParams);
    if (req.method !== "GET" && req.method !== "DELETE") {
      const body = await readBody(req, o.maxBodyBytes);
      if (body === undefined) return json(413, { error: "too_large" });
      try { args = body ? JSON.parse(body) : {}; } catch { return json(400, { error: "not_json" }); }
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) return json(400, { error: "not_an_object" });
    // The conversation is signed as metadata, and is not passed to your function as an argument.
    const { conversationId, ...input } = args as Record<string, unknown>;

    const { trail, saved } = newTrail(o);
    try {
      await trail.call("action", name, input, { "vernot.platform": "chatbase", ...(conversationId ? { "vernot.conversation_id": String(conversationId) } : {}) });
      await saved();
    } catch (e) {
      return json(503, { error: "not_signed", detail: text(e) });
    }
    let answer: unknown, status = 200;
    try { answer = (await o.actions[name](input)) ?? {}; } catch (e) { answer = { error: text(e) }; status = 500; }
    // The action has run by now, so an answer that can't be sent is not reported as a failure: the bot might try again.
    let sent: string | undefined;
    try { sent = JSON.stringify(answer); } catch { /* a BigInt or a loop */ }
    if (sent === undefined) answer = { note: "The action ran. Its answer is not JSON, so it is not shown." };
    const reply = new TextEncoder().encode(sent).length > MAX_ANSWER ? { note: "The action ran. Its answer is over 20 KB, so it is not shown." } : answer;
    try {
      await trail.result("action", exact(answer) ? answer : sent, status !== 200);
      await saved();
    } catch (e) {
      return json(503, { error: "The action ran, but its answer could not be signed. Do not run it again.", detail: text(e) });
    }
    return json(status, reply);
  };
}
