// SPDX-License-Identifier: Apache-2.0
/**
 * One workflow step on a VERNOT Agreement that both companies have already accepted. For hosts with no lasting disk: the
 * agreement is read from its encrypted mailbox each time. Used by the n8n and Activepieces kits, which bundle it.
 *
 * Offering, accepting, changing and ending early for money are not here. The monthly limit and the rules a person sets are
 * counted over everything an agent has signed, and a workflow that keeps nothing can't count.
 */
import { JobShelf, agreements, createIdentity, parseJobLink, type AgreementView, type Kept } from "@vernotprotocol/sdk";
import { identityFromText } from "./signStep";

/** Keeps the agreement for as long as this step runs. */
class InMemory extends JobShelf {
  private readonly jobs = new Map<string, Kept>();
  private readonly made = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
  ids(): string[] { return [...this.jobs.keys()].sort(); }
  read(id: string): Kept | null { return this.jobs.get(id) ?? null; }
  protected write(id: string, change: Partial<Kept>): void { this.jobs.set(id, { vernot_job: 1, events: [], ...this.jobs.get(id), ...change }); }
  drop(id: string): void { this.jobs.delete(id); }
  mark(): string { return this.made; }
  async lock(): Promise<() => void> { return () => undefined; }
}

export interface AgreementAccess {
  /** The agreement's link. A private link brings the key that signs in it. */
  link: string;
  /** The text of a VERNOT identity file, for an agreement your agent accepted or offered with its own key. */
  agentKey?: string;
  /** With an agent key: VERNOT Cloud then says if a person stopped the agent, and which amounts a person has to approve. */
  apiKey?: string;
  apiUrl?: string;
  fetch?: typeof fetch;
}
export type AgreementAction =
  | { do: "read" }
  | { do: "start"; step: string; price?: string; args?: Record<string, unknown> }
  | { do: "submit"; step: string; price?: string; args?: Record<string, unknown>; result?: unknown; files?: Record<string, Uint8Array>; code?: string }
  | { do: "failed"; step: string; why: string }
  | { do: "check"; step: string; right: boolean; how: string }
  | { do: "finish" | "confirm" }
  | { do: "paid" | "received"; text?: string }
  | { do: "note" | "dispute"; text: string };

/** What a workflow gets back. Never the link, which opens the agreement for whoever has it. */
export type AgreementStepOutput = Omit<AgreementView, "link" | "code" | "history" | "mailbox"> & {
  /** The name VERNOT Cloud's webhooks give this agreement, as `data.mailbox_id`. It opens nothing. */
  mailbox_id: string;
  /** Everything that was agreed is done, and your payment system may send `payment.amount` now. */
  okay_to_pay: boolean;
};

const BAD_LINK = "That is not the link of an agreement. Copy the whole link, with everything after the #";
// A link can point at a mailbox that leaves out something this side signed. A private link is this side's own, and with an API key
// VERNOT Cloud says whether the paying side's account made the mailbox. Otherwise nobody here can know, so nothing is signed.
const ONLY_A_LINK = /only from a link/;
const UNSURE = "Nothing was signed: a shared link can leave out something your side signed. If your company does the work, use the agreement's private link. If your company pays, add the API key of the account that sent the offer";
const need = (v: string | undefined, name: string): string => { if (!v?.trim()) throw new Error(`${name} is empty`); return v.trim(); };
const orNone = (v: string | undefined): string | undefined => v?.trim() || undefined;
const bytes = (b64: string) => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export async function agreementStep(o: AgreementAccess, a: AgreementAction): Promise<AgreementStepOutput> {
  const link = String(o.link ?? "").trim(), p = parseJobLink(link);
  if (!p) throw new Error(BAD_LINK);
  const seed = p.own ? bytes(p.own) : undefined, ownKey = orNone(o.agentKey);
  if (a.do !== "read") {
    if (p.kind === "view") throw new Error("This link is read only. To sign, use the agreement's private link");
    if (!seed && !ownKey) throw new Error("This link has no key in it, so nothing can be signed. Use the agreement's private link, or add the agent key that accepted it");
  }
  // Reading with a link alone needs no key of your own.
  const identity = seed ? await createIdentity({ seed }) : ownKey ? await identityFromText(ownKey) : await createIdentity();
  const all = agreements({ identity, folder: new InMemory(), ...(seed ? { seed } : ownKey && orNone(o.apiKey) ? { apiKey: orNone(o.apiKey) } : {}), ...(orNone(o.apiUrl) ? { apiUrl: orNone(o.apiUrl) } : {}), ...(o.fetch ? { fetch: o.fetch } : {}) });
  if (a.do === "read") return shown(await all.read(link), p.id);

  const { id } = await all.takeIn(link);
  const signing = (() => {
    switch (a.do) {
      case "start": return all.start(id, need(a.step, "The step"), { ...(orNone(a.price) ? { price: orNone(a.price) } : {}), ...(a.args ? { args: a.args } : {}) });
      case "submit": return all.submit(id, need(a.step, "The step"), {
        ...(orNone(a.price) ? { price: orNone(a.price) } : {}), ...(a.args ? { args: a.args } : {}), ...(a.result !== undefined ? { result: a.result } : {}),
        ...(a.files && Object.keys(a.files).length ? { files: a.files } : {}), ...(orNone(a.code) ? { code: orNone(a.code) } : {}),
      });
      case "failed": return all.failed(id, need(a.step, "The step"), need(a.why, "The reason"));
      case "check": { const how = need(a.how, "How you know"); return all.check(id, need(a.step, "The step"), a.right ? { ok: true, how } : { ok: false, reason: how }); }
      case "finish": case "confirm": return all.move(id, a.do);
      case "paid": case "received": return all.move(id, a.do, orNone(a.text) ? { text: orNone(a.text) } : {});
      case "note": case "dispute": return all.move(id, a.do, { text: need(a.text, "The text") });
      default: throw new Error(`"${String((a as { do?: unknown }).do)}" is not something this step can do`);
    }
  })();
  const view = await signing.catch((e: unknown) => { throw ONLY_A_LINK.test(String((e as Error)?.message)) ? new Error(UNSURE) : e; });
  // Nothing is kept here to send later, so a signature that may not have arrived is an error.
  if (view.mailbox === "no_answer") throw new Error("VERNOT Cloud did not answer, so it is not known whether this was signed. Read the agreement, and run this again if it is not there");
  if (view.mailbox) throw new Error(view.mailbox === "full" ? "This agreement's mailbox is full, so nothing more can be signed through its link" : "This agreement's mailbox is gone, so nothing was signed");
  return shown(view, p.id);
}

function shown({ link: _link, code: _code, history: _history, mailbox: _mailbox, ...v }: AgreementView, mailbox_id: string): AgreementStepOutput {
  return { ...v, mailbox_id, okay_to_pay: v.you === "buyer" && v.payment?.status === "okay" };
}
