// SPDX-License-Identifier: Apache-2.0
import { ActionTrail, type ActionTrailOptions, type ActionOptions } from "./trail";
import { REDACTED, redactUrl, looksSecretValue, cut, MAX_TEXT } from "./redact";

/** A computer-use action as Anthropic's computer tool (and similar tools) send it. */
export interface ComputerAction {
  action: string;
  coordinate?: [number, number];
  text?: string;
  [k: string]: unknown;
}

export interface ComputerUseOptions extends ActionTrailOptions {
  /** Runs one action on your machine or VM and returns what the tool returns. */
  execute: (a: ComputerAction) => Promise<unknown>;
  /**
   * Typed text and key presses are sensitive in a screen-driven agent: the agent cannot say which field has focus.
   * "digest" (default): sign a salted digest, keep the text beside the record. "omit": sign only that text was typed.
   */
  typed?: "digest" | "omit";
  /** Decides per action that typed text is a secret (for example when your harness knows a password field has focus). */
  isSecret?: (a: ComputerAction) => boolean;
}

/**
 * Signs the actions of a computer-use loop. Call `run(action)` in place of your executor: it signs the action and the
 * screenshot hash before and after, executes it, and returns the executor's result. Image data in a result is not
 * signed or kept; the screenshot hash covers it.
 */
export class SignedComputer {
  readonly actions: ActionTrail;
  constructor(private readonly o: ComputerUseOptions) { this.actions = new ActionTrail(o); }

  async run(a: ComputerAction, opts: ActionOptions = {}): Promise<unknown> {
    if (!a || typeof a !== "object" || Array.isArray(a) || typeof a.action !== "string" || a.action.length < 1 || a.action.length > 64) throw new TypeError("action_invalid: need an object with a string `action` of 1-64 characters");
    const details: Record<string, unknown> = { action: a.action };
    const c = a.coordinate;
    if (Array.isArray(c) && c.length === 2 && c.every((n) => typeof n === "number" && Number.isFinite(n))) details.coordinate = c;
    else if (c !== undefined) details.coordinate_invalid = true;
    let n = 0;
    for (const [k, v] of Object.entries(a)) {
      if (["action", "coordinate", "text"].includes(k) || k === "__proto__" || ++n > 32) continue;
      if (typeof v === "string") details[k] = /url|href|uri/i.test(k) ? this.actions.url(v) : this.actions.scrub(cut(v, MAX_TEXT), MAX_TEXT);
      else if (typeof v === "number" || typeof v === "boolean") details[k] = v;
    }
    if (typeof a.text === "string") {
      if (this.o.isSecret?.(a) || looksSecretValue(a.text)) { this.actions.addSecret(a.text); details.text = REDACTED; }
      else if (this.o.typed === "omit") details.typed = true;
      else details.text = a.text;
    }
    return this.actions.perform(a.action, details, () => this.o.execute(a), opts);
  }
  finish(answer?: unknown) { return (async () => { if (answer !== undefined) await this.actions.output(answer); return this.actions.seal(); })(); }
}
