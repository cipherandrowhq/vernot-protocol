// SPDX-License-Identifier: Apache-2.0
/** Steps of a VERNOT Agreement that both companies have accepted (kit/shared/agreementStep.ts). */
import { createAction, Property } from "@activepieces/pieces-framework";
import { agreementStep, type AgreementAction } from "../../shared/agreementStep";
import { readJson } from "../../shared/signStep";
import { vernotAuth } from "./auth";

const link = Property.ShortText({
  displayName: "Agreement Link", required: true,
  description: "The agreement's private link, which signs for your company in this agreement only. Keep it secret: Activepieces saves it with the flow and its runs. If your company pays, the usual link works too, when the connection has the agent key that sent the offer and its account's API key.",
});
const step = Property.ShortText({ displayName: "Step", description: "The step's ID, as Read Agreement shows it under steps", required: true });
const price = Property.ShortText({ displayName: "Price", description: "What the step costs, such as 48.00 USD. Needed when the step may cost something.", required: false });
const details = Property.Json({ displayName: "Details", description: "Values the agreed limits are checked against, such as {\"weight_kg\": 14}", required: false });

const act = (auth: unknown, to: string, a: AgreementAction) => {
  const cred = ((auth as { props?: unknown }).props ?? auth) as { agentKey?: string; apiKey?: string; apiUrl?: string };
  return agreementStep({ link: to, agentKey: cred.agentKey, apiKey: cred.apiKey, apiUrl: cred.apiUrl }, a);
};
const args = (v: unknown) => {
  const d = readJson(v, "Details", undefined);
  if (d !== undefined && (typeof d !== "object" || d === null || Array.isArray(d))) throw new Error("Details is an object, such as {\"weight_kg\": 14}");
  return d && Object.keys(d).length ? { args: d as Record<string, unknown> } : {};
};

const readAgreement = createAction({
  name: "read_agreement", auth: vernotAuth, displayName: "Read Agreement",
  description: "Get an agreement's status, its steps and whether it is okay to pay. Signs nothing.",
  props: { link },
  run: ({ auth, propsValue: p }) => act(auth, p.link, { do: "read" }),
});
const startStep = createAction({
  name: "start_agreement_step", auth: vernotAuth, displayName: "Start Agreement Step",
  description: "Check a step against the agreed limits and sign that it started. Do the work after this.",
  props: { link, step, price, details },
  run: async ({ auth, propsValue: p }) => act(auth, p.link, { do: "start", step: p.step, price: p.price, ...args(p.details) }),
});
const handIn = createAction({
  name: "hand_in_agreement_step", auth: vernotAuth, displayName: "Hand In Agreement Step",
  description: "Sign the result of a step, with its files",
  props: {
    link, step, price, details,
    result: Property.Json({ displayName: "Result", description: "A small value the other company will read", required: false }),
    files: Property.Array({
      displayName: "Files", description: "Files the step has to come with. Only their fingerprints are shared.", required: false,
      properties: {
        label: Property.ShortText({ displayName: "Name in the Agreement", description: "Such as photo", required: true }),
        file: Property.File({ displayName: "File", required: true }),
      },
    }),
    code: Property.ShortText({ displayName: "Code From the Place", description: "The one-time code, when the step needs one", required: false }),
  },
  run: async ({ auth, propsValue: p }) => {
    const files: Record<string, Uint8Array> = {};
    for (const { label, file } of (p.files ?? []) as { label?: string; file?: { data?: Uint8Array } }[]) {
      if (!label || !file?.data) throw new Error("Each file needs its name in the agreement and the file itself");
      files[label] = new Uint8Array(file.data);
    }
    const result = readJson(p.result, "Result", undefined);
    return act(auth, p.link, { do: "submit", step: p.step, price: p.price, ...args(p.details), result, files, code: p.code });
  },
});
const checkResult = createAction({
  name: "check_agreement_result", auth: vernotAuth, displayName: "Check Agreement Result",
  description: "Sign that the other company's result is right, or not",
  props: {
    link, step,
    right: Property.Checkbox({ displayName: "Result Is Right", description: "Yes can make the money owed, so check in your own system, not from what the result says.", required: false, defaultValue: false }),
    how: Property.LongText({ displayName: "How You Know", description: "How you checked it, or what is wrong with it. The other company reads this.", required: true }),
  },
  run: ({ auth, propsValue: p }) => act(auth, p.link, { do: "check", step: p.step, right: p.right === true, how: p.how }),
});
const MOVES = [
  ["Finish: all of our work is done", "finish"], ["Confirm: all the work we asked for is done", "confirm"], ["Payment sent (this never moves money)", "paid"],
  ["Payment received", "received"], ["Add a note", "note"], ["A step we started did not work", "failed"], ["Open a dispute", "dispute"],
] as const;
const record = createAction({
  name: "update_agreement", auth: vernotAuth, displayName: "Update Agreement",
  description: "Sign that the work is finished or confirmed, that money was sent or arrived, a note or a dispute",
  props: {
    link,
    what: Property.StaticDropdown({ displayName: "What Happened", required: true, options: { options: MOVES.map(([label, value]) => ({ label, value })) } }),
    text: Property.LongText({ displayName: "Text", description: "The note, the reason, or the reference of the payment. The other company reads this.", required: false }),
    failedStep: Property.ShortText({ displayName: "Step", description: "Only for a step that did not work: its ID", required: false }),
  },
  run: async ({ auth, propsValue: p }) => {
    const text = p.text ?? "";
    switch (p.what) {
      case "finish": case "confirm": return act(auth, p.link, { do: p.what });
      case "paid": case "received": return act(auth, p.link, { do: p.what, text });
      case "failed": return act(auth, p.link, { do: "failed", step: p.failedStep ?? "", why: text });
      default: return act(auth, p.link, { do: p.what as "note" | "dispute", text });
    }
  },
});

export const AGREEMENT_ACTIONS = [readAgreement, startStep, handIn, checkResult, record];
