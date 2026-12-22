// SPDX-License-Identifier: Apache-2.0
import type { VernotLine } from "./line";
import type { RecordingStatus } from "./stamp";
import { verifyTwilioSignature, type TwilioParams } from "./signature";

export interface RecordingCallbackOptions {
  accountSid: string;
  /** Signs the callback check and downloads the media. */
  authToken: string;
  /** Required: the exact public URL you gave Twilio as recordingStatusCallback (the signature covers it). */
  url?: string;
  /** Dev only: accept every request unchecked. Without `url` or this, construction throws. */
  unsafeSkipVerify?: boolean;
  format?: "wav" | "mp3";
  fetch?: typeof fetch;
  maxBytes?: number;
}

/**
 * Handler for Twilio's recording status callback. Pass the parsed form body and the `X-Twilio-Signature` header.
 * A missing or wrong signature gets 401 and nothing is downloaded or stamped.
 */
export function recordingCallback(line: VernotLine, o: RecordingCallbackOptions) {
  if (!o.url && o.unsafeSkipVerify !== true) throw new TypeError("recordingCallback: url is required, so the X-Twilio-Signature can be checked. Pass { url }, or { unsafeSkipVerify: true } for local development only.");
  if (o.unsafeSkipVerify === true && !o.url) console.warn("[vernot-twilio] recordingCallback: unsafeSkipVerify is on, so every request is accepted unchecked. Local development only.");
  return async (params: TwilioParams, signature?: string): Promise<{ status: number; body: unknown }> => {
    if (o.url && !verifyTwilioSignature({ authToken: o.authToken, url: o.url, params, signature })) return { status: 401, body: { error: "unauthorized" } };
    const { url: _u, unsafeSkipVerify: _s, ...creds } = o;
    try {
      const r = await line.recording(params as unknown as RecordingStatus, { ...creds, unsafeSkipVerify: true });
      return { status: 200, body: { stamped: r !== null } };
    } catch (e) {
      return e instanceof TypeError ? { status: 400, body: { error: "bad_request" } } : { status: 502, body: { error: "download_failed" } };
    }
  };
}
