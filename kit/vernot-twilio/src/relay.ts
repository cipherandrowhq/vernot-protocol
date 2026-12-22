// SPDX-License-Identifier: Apache-2.0
/** The one ConversationRelay message this package reads: the first one on the WebSocket. */
export interface RelaySetup {
  type: "setup";
  callSid: string;
  direction?: string;
  from?: string;
  to?: string;
  customParameters?: Record<string, string>;
}

export function isRelaySetup(m: unknown): m is RelaySetup {
  return !!m && typeof m === "object" && (m as { type?: unknown }).type === "setup" && typeof (m as { callSid?: unknown }).callSid === "string";
}

/** The caller's number for this call: `from` on inbound, `to` on outbound. Used only to derive a one-way label. */
export function callerNumber(s: RelaySetup): string {
  return String((s.direction === "outbound" ? s.to : s.from) ?? "");
}
