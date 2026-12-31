/**
 * Ready made jobs: the steps, limits and proof for common work, so neither company starts from nothing.
 *
 *   // the store
 *   const desk = jobDesk({ vernot, steps: jobTemplates.delivery.tools({ dropoff: { verify: () => "Scanned at the desk" } }) });
 *   await desk.offer({ to, finishBy, ...jobTemplates.delivery({ order: "1042", from: "Unit 3", to: "Suite 4B", price: 4800, currency: "USD" }) });
 *   // the courier
 *   const desk = jobDesk({ vernot, steps: jobTemplates.delivery.tools({ pickup: () => ({ parcels: 1 }), dropoff: dropOff }) });
 *
 * A template only fills in terms. Change any step, add your own, or leave some out before you offer it.
 */
import { STANDARD_PAY } from "./jobLog";
import { defineStep, type JobLimit, type JobStep, type JobTerms, type StepKind } from "./job";
import { AGREEMENT_KIND } from "./jobLog";
import type { Caveat } from "./delegation";

export interface TemplateOffer { title: string; steps: JobStep[]; maxTotal: number; currency?: string; pay?: JobTerms["pay"]; limits?: JobLimit[] }
type Tool = StepKind["run"] | Omit<StepKind, "kind">;
export interface JobTemplate<I, K extends string> {
  (input: I): TemplateOffer;
  id: string; title: string; about: string;
  /** Step name to the kind both companies must know. */
  kinds: Record<K, string>;
  /** The kinds for your desk. Give the ones you do a function; for a step you check, give `verify`. The rest are known, but not done by you. */
  tools(t?: Partial<Record<K, Tool>>): StepKind[];
}
interface Common { /** In the smallest unit of the currency (cents). */ price: number; currency: string; title?: string; /** codeHash() of the one time code at the place. */ code?: string; /** After this many hours without an answer, the buyer has no complaint. */ silenceHours?: number; /** The buyer signs that its budget holds the price before any work starts. */ fundsFirst?: boolean; /** Separate keys that must sign what they saw. */ witness?: { key_id: string; name: string }[] }

function template<I extends Common, K extends string>(id: string, title: string, about: string, kinds: Record<K, string>, make: (i: I) => { title: string; steps: JobStep[] }): JobTemplate<I, K> {
  const f = (i: I): TemplateOffer => {
    if (!Number.isSafeInteger(i.price) || i.price < 0) throw new TypeError(`${id}: price must be a whole number, in the smallest unit (cents)`);
    const t = make(i);
    return { title: i.title ?? t.title, steps: t.steps, maxTotal: i.price, currency: i.currency, pay: { ...STANDARD_PAY, ...(i.silenceHours !== undefined ? { silence_hours: i.silenceHours } : {}), ...(i.fundsFirst ? { funds_first: true as const } : {}) } };
  };
  return Object.assign(f, {
    id, title, about, kinds,
    tools: (t: Partial<Record<K, Tool>> = {}): StepKind[] => {
      const extra = Object.keys(t).find((k) => !(k in kinds));
      if (extra) throw new TypeError(`${id}.tools: there is no step "${extra}", only ${Object.keys(kinds).join(", ")}`);
      return (Object.keys(kinds) as K[]).map((k) => { const x = t[k]; return defineStep({ kind: kinds[k], ...(typeof x === "function" ? { run: x } : x) }); });
    },
  });
}
const given = (x: Record<string, unknown>) => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined));
const place = (i: Common) => ({ ...(i.code ? { code: i.code } : {}), ...(i.witness ? { witness: i.witness } : {}) });

export interface DeliveryInput extends Common { order: string; from: string; to: string; maxWeightKg?: number }
export const delivery: JobTemplate<DeliveryInput, "pickup" | "dropoff"> = template("delivery", "Delivery", "Pick something up and bring it somewhere. The store checks that it came.",
  { pickup: "delivery.pickup@1", dropoff: "delivery.dropoff@1" }, (i: DeliveryInput) => {
    const same: Caveat[] = [{ type: "eq", field: "/args/order", value: i.order }];
    return { title: `Deliver order ${i.order}`, steps: [
      { id: "pickup", kind: "delivery.pickup@1", by: "worker", title: "Pick it up", input: { order: i.order, from: i.from }, rules: [...same, ...(i.maxWeightKg !== undefined ? [{ type: "max", field: "/args/weight_kg", value: i.maxWeightKg } as Caveat] : [])] },
      { id: "dropoff", kind: "delivery.dropoff@1", by: "worker", title: "Drop it off", after: ["pickup"], input: { order: i.order, to: i.to }, rules: same, max_amount: i.price, proof: { files: ["photo"], ...place(i), other_side: true } },
    ] };
  });

export interface PurchaseInput extends Common { item: string; quantity: number; deliverTo?: string }
export const purchase: JobTemplate<PurchaseInput, "supply"> = template("purchase", "Purchase", "Buy something at an agreed price. The buyer checks what arrived before it is owed.",
  { supply: "purchase.supply@1" }, (i: PurchaseInput) => ({ title: `Buy ${i.quantity} × ${i.item}`.slice(0, 200), steps: [
    { id: "supply", kind: "purchase.supply@1", by: "worker", title: "Supply the goods", input: given({ item: i.item, quantity: i.quantity, deliver_to: i.deliverTo }), rules: [{ type: "eq", field: "/args/item", value: i.item }, { type: "eq", field: "/args/quantity", value: i.quantity }], max_amount: i.price, proof: { files: ["invoice"], ...place(i), other_side: true } },
  ] }));

export interface DataPurchaseInput extends Common { dataset: string; request: Record<string, string | number | boolean>; maxRows?: number }
export const dataPurchase: JobTemplate<DataPurchaseInput, "deliver"> = template("data_purchase", "Data or API purchase", "Buy a dataset, a report or the answer of an API. The buyer checks the file that came before it is owed.",
  { deliver: "data.deliver@1" }, (i: DataPurchaseInput) => ({ title: `Buy data: ${i.dataset}`.slice(0, 200), steps: [
    { id: "deliver", kind: "data.deliver@1", by: "worker", title: "Deliver the data", input: { dataset: i.dataset, request: i.request }, rules: [{ type: "eq", field: "/args/dataset", value: i.dataset }, ...(i.maxRows !== undefined ? [{ type: "max", field: "/out/rows", value: i.maxRows } as Caveat] : [])], max_amount: i.price, proof: { files: ["data"], ...place(i), other_side: true } },
  ] }));

export interface InspectionInput extends Common { site: string; checklist: string[] }
export const inspection: JobTemplate<InspectionInput, "arrive" | "report"> = template("inspection", "Inspection", "Go to a site, work through a list and hand in a signed report.",
  { arrive: "inspection.arrive@1", report: "inspection.report@1" }, (i: InspectionInput) => ({ title: `Inspect ${i.site}`.slice(0, 200), steps: [
    { id: "arrive", kind: "inspection.arrive@1", by: "worker", title: "Arrive at the site", input: { site: i.site }, ...(i.code || i.witness ? { proof: place(i) } : {}) },
    { id: "report", kind: "inspection.report@1", by: "worker", title: "Hand in the report", after: ["arrive"], input: { checklist: i.checklist }, rules: [{ type: "in", field: "/out/result", values: ["pass", "fail"] }], max_amount: i.price, proof: { files: ["report"], other_side: true } },
  ] }));

export interface ServiceVisitInput extends Common { site: string; work: string }
export const serviceVisit: JobTemplate<ServiceVisitInput, "arrive" | "work"> = template("service_visit", "Service visit", "A repair, cleaning or installation: agree what is to be done, come, do it, show before and after.",
  { arrive: "visit.arrive@1", work: "visit.work@1" }, (i: ServiceVisitInput) => ({ title: `Visit ${i.site}`.slice(0, 200), steps: [
    { id: "scope", kind: AGREEMENT_KIND, by: "worker", title: "Agree what will be done", input: { text: i.work } },
    { id: "arrive", kind: "visit.arrive@1", by: "worker", title: "Arrive", after: ["scope"], input: { site: i.site }, ...(i.code || i.witness ? { proof: place(i) } : {}) },
    { id: "work", kind: "visit.work@1", by: "worker", title: "Do the work", after: ["arrive"], max_amount: i.price, proof: { files: ["before", "after"], other_side: true } },
  ] }));

export const JOB_TEMPLATES = [delivery, dataPurchase, purchase, inspection, serviceVisit] as const;
