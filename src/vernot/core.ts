/**
 * VERNOT-J Core — v1/v2/v3 schema types and parser
 * Patent Pending — Cipher & Row, December 2025
 */
import { bytesToHex } from "../lib/hex";
import { TYPE_MAP } from "./codebook";

// ─── VERNOT-J schema ─────────────────────────────────────────────────────────

export interface VernotJ {
  id: string;
  type: string;
  content: string;
  confidence: number | null;
  metadata: Record<string, unknown>;
  timestamp: string;
  signature: string;
  // v3 optional
  attachments?: VernotAttachment[];
}

export interface VernotAttachment {
  ref_id: number;
  mime_type: string;
  filename: string;
  size_bytes: number;
  sha256: string;
  storage_uri: string;
  uploaded_at: string;
}

// Internal working format used by pipeline
export interface VernotRequest {
  ver: "1.0" | "2.0" | "3.0";
  task: string;
  context: string;
  input: string;
  output: string | null;
  confidence: number | null;
  deal_state?: Record<string, unknown> | null;
  agent_config?: Record<string, unknown> | null;
}

export type ParsedVernotResult =
  | { ok: true; message: VernotJ }
  | { ok: false; error: string };

// ─── ID generation ────────────────────────────────────────────────────────────

/** A message id with 128 random bits (spec 4), so ids cannot collide into a false replay refusal. */
export function generateId(prefix: "req" | "resp" | "deal" | "fb" | "evt" | "doc"): string {
  return `${prefix}_${bytesToHex(crypto.getRandomValues(new Uint8Array(16)))}`;
}

// ─── Signature ────────────────────────────────────────────────────────────────

export async function signMessage(
  id: string,
  type: string,
  content: string,
  timestamp: string
): Promise<string> {
  const payload = `${id}|${type}|${content}|${timestamp}`;
  const encoder = new TextEncoder();
  const data = encoder.encode(payload);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(hashBuffer));
}

// ─── Build outbound VERNOT-J ──────────────────────────────────────────────────

export async function buildVernotResponse(opts: {
  type: VernotJ["type"];
  content: string;
  confidence: number;
  metadata?: Record<string, unknown>;
  attachments?: VernotAttachment[];
}): Promise<VernotJ> {
  const id = generateId("resp");
  const timestamp = new Date().toISOString();
  const signature = await signMessage(id, opts.type, opts.content, timestamp);

  return {
    id,
    type: opts.type,
    content: opts.content,
    confidence: opts.confidence,
    metadata: opts.metadata ?? {},
    timestamp,
    signature,
    ...(opts.attachments ? { attachments: opts.attachments } : {}),
  };
}

/**
 * Smart fallback — user-facing content varies by failure reason.
 * The reason code is always in metadata.fallback_reason for logging/dashboards.
 * Content is professional and doesn't leak internal details.
 */
const FALLBACK_MESSAGES: Record<string, string> = {
  // Safety layer (from safety.ts runSafetyCheck)
  kill_switch_active:
    "This agent is currently paused by its administrator. A human representative will follow up shortly.",
  safe_mode_active:
    "This agent is operating in safe mode and cannot negotiate autonomously. A human representative will review and respond.",
  danger_terms_detected:
    "Your message contains terms that require human review before we can proceed. A representative will follow up.",
  safety_check_failed:
    "Your message contains terms that require human review before we can proceed. A representative will follow up.",
  safety:
    "Your message requires human review before we can proceed. A representative will follow up.",

  // LLM layer
  llm_error:
    "We're experiencing a temporary issue processing your request. Please try again in a moment, or a human representative will follow up.",
  invalid_llm_output:
    "We need a moment to formulate a proper response. A human representative will follow up shortly.",

  // Confidence layer
  confidence_below_threshold:
    "This request involves considerations that need human expertise. A representative with the right experience will follow up.",
  low_confidence_or_invalid_output:
    "This request involves considerations that need human expertise. A representative with the right experience will follow up.",

  // Output safety
  output_danger_terms:
    "The terms in this negotiation require human oversight before we can respond. A representative will review and follow up.",

  // Hallucination guard
  hallucination_detected:
    "We identified an inconsistency in our response and caught it before sending. A human representative will follow up with an accurate reply.",
};

const DEFAULT_FALLBACK = "I'm unable to process this request right now. A human representative will follow up.";

export async function buildFallbackResponse(reason: string): Promise<VernotJ> {
  return buildVernotResponse({
    type: "fallback_response",
    content: FALLBACK_MESSAGES[reason] ?? DEFAULT_FALLBACK,
    confidence: 1.0, // fallback is always deterministic = 1.0
    metadata: { fallback_reason: reason },
  });
}

// ─── Parse LLM → VERNOT-J ────────────────────────────────────────────────────

export function parseVernotFromLLM(rawText: string): ParsedVernotResult {
  let cleaned = rawText.trim();

  // Strip markdown code fences
  if (cleaned.includes("```")) {
    const match = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
    cleaned = match?.[1]?.trim() ?? cleaned.replace(/```/g, "").trim();
  }

  let obj: any;
  try {
    obj = JSON.parse(cleaned);
  } catch {
    // Recovery: trailing commas → strip them
    let recovered = cleaned.replace(/,\s*([\]}])/g, "$1");
    // Recovery: single-quoted keys/values → double quotes
    if (recovered.startsWith("{") && recovered.includes("'")) {
      recovered = recovered.replace(/'/g, '"');
    }
    // Recovery: missing closing braces (count unmatched opens)
    if (recovered.startsWith("{")) {
      const opens = (recovered.match(/{/g) || []).length;
      const closes = (recovered.match(/}/g) || []).length;
      for (let i = 0; i < opens - closes; i++) recovered += "}";
    }
    try {
      obj = JSON.parse(recovered);
    } catch {
      return { ok: false, error: "not_json" };
    }
  }

  if (!obj || typeof obj !== "object") {
    return { ok: false, error: "not_object" };
  }

  // Required fields
  if (typeof obj.content !== "string" || !obj.content.trim()) {
    return { ok: false, error: "missing_content" };
  }
  if (typeof obj.type !== "string" || !obj.type.trim()) {
    return { ok: false, error: "missing_type" };
  }

  // Validate type against known VERNOT types
  if (!Object.prototype.hasOwnProperty.call(TYPE_MAP, obj.type)) {
    return { ok: false, error: "invalid_type" };
  }

  // Confidence: required field — must be present, null or number in [0.0, 1.0]
  if (!("confidence" in obj)) {
    return { ok: false, error: "missing_confidence" };
  }
  const rawConf = obj.confidence;
  let confidence: number | null = null;
  if (rawConf === null) {
    confidence = null;
  } else if (typeof rawConf !== "number" || isNaN(rawConf)) {
    return { ok: false, error: "invalid_confidence_type" };
  } else if (rawConf < 0 || rawConf > 1) {
    return { ok: false, error: "confidence_out_of_range" };
  } else {
    confidence = rawConf;
  }

  return {
    ok: true,
    message: {
      id: typeof obj.id === "string" ? obj.id : generateId("resp"),
      type: obj.type,
      content: obj.content.trim(),
      confidence,
      metadata: typeof obj.metadata === "object" && obj.metadata ? obj.metadata : {},
      timestamp: typeof obj.timestamp === "string" ? obj.timestamp : new Date().toISOString(),
      signature: typeof obj.signature === "string" ? obj.signature : "",
      ...(Array.isArray(obj.attachments) ? { attachments: obj.attachments } : {}),
    },
  };
}

// ─── Build LLM prompt ────────────────────────────────────────────────────────

export interface DealPromptParts {
  /** Static VERNOT instructions — cacheable via Anthropic system param */
  systemPrompt: string;
  /** Dynamic deal-specific content — changes every turn */
  userPrompt: string;
  /** Full prompt (system + user combined) — for non-Anthropic providers */
  combined: string;
}

/**
 * Static VERNOT instructions block. This never changes between deals or turns,
 * making it ideal for Anthropic prompt caching (~163 tokens, 90% discount).
 */
const VERNOT_SYSTEM_BLOCK = `You are a deal negotiation agent operating under the VERNOT protocol.

VERNOT INSTRUCTIONS:
- You MUST respond with valid JSON only. No prose outside the JSON object.
- Required fields: type, content, confidence (0.0-1.0).
- You MUST include a "reasoning" string in metadata explaining your strategy — why you chose this response, what you're willing to flex on, what you're holding firm on, and what the counterparty's likely priorities are. This reasoning is internal and will not be shared with the counterparty.
- type must be one of: deal_proposal, deal_counter, deal_accept, deal_reject, fallback_response.`;

export function buildDealPrompt(opts: {
  system_prompt: string;
  deal_state_summary: string;
  recent_messages: Array<{ role: string; content: string }>;
  input: string;
  danger_terms: string[];
  confidence_threshold: number;
  enriched_context?: string;
}): DealPromptParts {
  const historyText = opts.recent_messages
    .map(m => `${m.role === "agent_a" ? "Party A" : "Party B"}: ${m.content}`)
    .join("\n");

  const systemPrompt = `${VERNOT_SYSTEM_BLOCK}

${opts.system_prompt}`;

  const userPrompt = `CURRENT DEAL STATE:
${opts.deal_state_summary}

MARKET CONTEXT:
${opts.enriched_context ?? "(no external data)"}

RECENT EXCHANGE:
${historyText || "(no prior exchange)"}

DEAL-SPECIFIC RULES:
- Set confidence below ${opts.confidence_threshold} if you are uncertain or cannot proceed.
- If confidence is below ${opts.confidence_threshold}, you MUST include a "low_confidence_reason" string in metadata explaining specifically why — what is ambiguous, missing, legally sensitive, or outside your scope.
- Avoid these terms: ${opts.danger_terms.join(", ") || "none"}.

NEW INPUT FROM COUNTERPARTY:
${opts.input}

Respond with a single VERNOT-J JSON object. If confident:
{
  "type": "deal_counter",
  "content": "your response here",
  "confidence": 0.85,
  "metadata": {
    "reasoning": "Counterparty moved 10% on rate but held on payment terms. Flexing on delivery window to close the rate gap."
  }
}

If not confident (confidence below ${opts.confidence_threshold}), explain why in metadata:
{
  "type": "fallback_response",
  "content": "your response here",
  "confidence": 0.58,
  "metadata": {
    "reasoning": "Unable to evaluate enforceability of penalty clauses.",
    "low_confidence_reason": "Input references jurisdiction-specific penalty clauses that require legal review."
  }
}`;

  return {
    systemPrompt,
    userPrompt,
    combined: `${systemPrompt}\n\n${userPrompt}`,
  };
}
