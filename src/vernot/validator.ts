import { VernotJ, VernotAttachment } from "./core";
import { isBlankContent } from "./signable";

const VALID_TYPES = new Set([
  "deal_proposal",
  "deal_counter",
  "deal_accept",
  "deal_reject",
  "support_query",
  "support_response",
  "fallback_response",
  "error",
  "reasoning",
]);

export type ValidationResult =
  | { valid: true; message: VernotJ }
  | { valid: false; errors: string[] };

export function validateVernot(obj: unknown): ValidationResult {
  const errors: string[] = [];

  if (!obj || typeof obj !== "object") {
    return { valid: false, errors: ["Input must be a JSON object"] };
  }

  const msg = obj as Record<string, unknown>;

  if (typeof msg.id !== "string" || !msg.id) errors.push("Missing or invalid field: id");
  if (typeof msg.type !== "string" || !VALID_TYPES.has(msg.type as string)) {
    errors.push(`Missing or invalid field: type (must be one of: ${[...VALID_TYPES].join(", ")})`);
  }
  if (typeof msg.content !== "string" || isBlankContent(msg.content)) {
    errors.push("Missing or invalid field: content");
  }
  if (typeof msg.timestamp !== "string") errors.push("Missing or invalid field: timestamp");
  if (typeof msg.signature !== "string") errors.push("Missing or invalid field: signature");

  // confidence: required on responses, optional on requests
  if (msg.confidence !== null && msg.confidence !== undefined) {
    if (typeof msg.confidence !== "number" || isNaN(msg.confidence)) {
      errors.push("Invalid field: confidence must be a number between 0.0 and 1.0");
    } else if (msg.confidence < 0 || msg.confidence > 1) {
      errors.push("Invalid field: confidence must be a number between 0.0 and 1.0");
    }
  }

  // metadata: must be object if present
  if (msg.metadata !== undefined && (typeof msg.metadata !== "object" || Array.isArray(msg.metadata))) {
    errors.push("Invalid field: metadata must be an object");
  }

  // v3 attachments: validate structure if present
  if (msg.attachments !== undefined) {
    if (!Array.isArray(msg.attachments)) {
      errors.push("Invalid field: attachments must be an array");
    } else {
      (msg.attachments as unknown[]).forEach((a, i) => {
        if (typeof a !== "object" || !a) {
          errors.push(`attachments[${i}]: must be an object`);
          return;
        }
        const att = a as Record<string, unknown>;
        if (typeof att.ref_id !== "number") errors.push(`attachments[${i}]: missing ref_id`);
        if (typeof att.mime_type !== "string") errors.push(`attachments[${i}]: missing mime_type`);
        if (typeof att.filename !== "string") errors.push(`attachments[${i}]: missing filename`);
        if (typeof att.size_bytes !== "number") errors.push(`attachments[${i}]: missing size_bytes`);
        if (typeof att.sha256 !== "string") errors.push(`attachments[${i}]: missing sha256`);
        if (typeof att.storage_uri !== "string") errors.push(`attachments[${i}]: missing storage_uri`);
      });
    }
  }

  if (errors.length > 0) return { valid: false, errors };

  return {
    valid: true,
    message: {
      id: msg.id as string,
      type: msg.type as string,
      content: msg.content as string,
      confidence: (msg.confidence as number) ?? null,
      metadata: (msg.metadata as Record<string, unknown>) ?? {},
      timestamp: msg.timestamp as string,
      signature: msg.signature as string,
      ...(msg.attachments ? { attachments: msg.attachments as VernotAttachment[] } : {}),
    },
  };
}
