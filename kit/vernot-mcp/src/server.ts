#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * VERNOT MCP server (stdio). Four tools: check, sign, encrypt, verify.
 * With a subcommand (run, trail, export, verify, demo, key) it is the CLI instead: see cli/main.ts.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { check, sign, encrypt, verify, loadKeys, publicKeys, pinnedSender, wireFrom } from "./vernot.js";
import { cli, isCliCommand } from "./cli/main.js";
// Namespace import: the reference code is loaded as CommonJS by tsx.
import * as policyNs from "../../../src/vernot/receipts/witnessPolicy";
const { handOffCheckpoint } = ((policyNs as unknown as { default?: typeof policyNs }).default ?? policyNs) as typeof policyNs;

const message = {
  type: z.string().describe("Message type, e.g. agent_message, agent_output, tool_call, tool_result, task_request, task_result, handoff, approval_request"),
  content: z.string().describe("The message text"),
  confidence: z.number().min(0).max(1).nullable().optional().describe("0 to 1, or null"),
  metadata: z.record(z.unknown()).optional().describe("Flat or nested JSON object; no arrays"),
  id: z.string().optional().describe("Leave empty to generate one"),
  timestamp: z.string().optional().describe("Leave empty for now (YYYY-MM-DDTHH:MM:SS.sssZ)"),
};

// Tool hints for MCP clients. None of the tools touch the network or delete anything.
// sign, encrypt and verify write local state (first-use key file, replay log), so they are not read-only.
const hints = (readOnly: boolean) => ({ readOnlyHint: readOnly, destructiveHint: false, idempotentHint: readOnly, openWorldHint: false });

const out = (v: unknown, isError = false) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }], isError });

declare const __VERNOT_MCP_VERSION__: string | undefined;
const version = typeof __VERNOT_MCP_VERSION__ === "string" ? __VERNOT_MCP_VERSION__ : "dev";
const server = new McpServer({ name: "vernot", version });

server.registerTool("vernot_check", {
  title: "Check a message before signing",
  description: "Checks an agent message against the VERNOT rules (non-empty content, known type, confidence 0-1, valid timestamp, JSON-safe metadata). Run before vernot_sign.",
  inputSchema: message,
  annotations: hints(true),
}, async (m) => {
  const r = check(m);
  return out(r, !r.ok);
});

server.registerTool("vernot_sign", {
  title: "Sign a message (post-quantum)",
  description: "Signs an agent message for one recipient with this agent's ML-DSA-44 key (NIST FIPS 204) as VERNOT-NQ version 2. Returns `envelope` (the spec 6.3 JSON envelope the VERNOT SDKs send and accept) and the same bytes as `wire_b64`, plus the public key the receiver needs. The secret key never leaves this machine.",
  inputSchema: { ...message, recipient_key_id: z.string().regex(/^[0-9a-f]{64}$/).describe("Recipient's signing_key_id (64 hex). Only that agent will accept the message.") },
  annotations: hints(false),
}, async ({ recipient_key_id, ...m }) => {
  try { return out(await sign(m, recipient_key_id, await loadKeys())); } catch (e) { return out({ error: (e as Error).message }, true); }
});

server.registerTool("vernot_encrypt", {
  title: "Sign and encrypt a message (post-quantum)",
  description: "Signs with ML-DSA-44 and encrypts to one recipient with X-Wing (X25519 + ML-KEM-768) and AES-256-GCM, as VERNOT-BQE. Needs the recipient's encryption_public_key_b64. Returns `envelope` (spec 6.3) and `wire_b64`.",
  inputSchema: { ...message, recipient_public_key_b64: z.string().describe("Recipient's encryption_public_key_b64") },
  annotations: hints(false),
}, async ({ recipient_public_key_b64, ...m }) => {
  try { return out(await encrypt(m, recipient_public_key_b64, await loadKeys())); } catch (e) { return out({ error: (e as Error).message }, true); }
});

server.registerTool("vernot_verify", {
  title: "Verify (and decrypt) a message",
  description: "Verifies a VERNOT-NQ, VERNOT-BQE or (with allow_batch) VERNOT-NB message from a pinned sender, refuses stale or replayed messages, and decrypts BQE with this agent's key. Pass the `envelope` (spec 6.3, as vernot_sign or a VERNOT SDK returns it) or `wire_b64`. Only senders the user pinned with `vernot-mcp peer add` (and this machine's own key) are trusted; the sender is read from the message, and a key passed here only picks among the pinned ones. Returns the message only if every check passes. Reject reasons use the spec codes (key_unknown, replay, stale, bad_signature...).",
  inputSchema: {
    envelope: z.union([z.record(z.unknown()), z.string()]).optional().describe("The spec 6.3 envelope {vernot:1, format, key_id, wire}, as an object or JSON text"),
    wire_b64: z.string().optional().describe("Or the message bytes, base64 or base64url"),
    sender_key_id: z.string().regex(/^[0-9a-f]{64}$/).optional().describe("Optional: the pinned sender's signing_key_id (64 hex). Default: the key_id in the message"),
    sender_public_key_b64: z.string().optional().describe("Optional: the sender's signing public key; it must match a pinned peer"),
    allow_batch: z.boolean().optional().describe("Accept batch-signed log messages (VERNOT-NB). Default false."),
  },
  annotations: hints(false),
}, async ({ envelope, wire_b64, sender_key_id, sender_public_key_b64, allow_batch }) => {
  try {
    const keys = await loadKeys();
    let wire: Uint8Array;
    try { wire = wireFrom({ envelope, wire_b64 }); } catch (e) {
      const m = (e as Error).message;
      return out({ verified: false, reject_reason: m.startsWith("key_mismatch") ? "key_mismatch" : m === "unknown_version" ? "unknown_version" : "invalid_message", error: m }, true);
    }
    const p = await pinnedSender(keys, { key_id: sender_key_id, public_key_b64: sender_public_key_b64 }, wire);
    if ("error" in p) {
      return out({ verified: false, reject_reason: p.error, hint: "Ask the user to pin this sender: npx @vernotprotocol/mcp peer add <key_id> <public_key>" }, true);
    }
    const r = await verify(wire, Buffer.from(p.public_key).toString("base64"), keys, { allowBatch: allow_batch });
    return out(r, !r.verified);
  } catch (e) { return out({ verified: false, error: (e as Error).message }, true); }
});

// Optional: only listed when the user sets VERNOT_MONITOR_URL (an https checkpoint monitor, spec 15.14).
// It sends one signed checkpoint note (and, only if VERNOT_MONITOR_API_KEY is set, that Cloud key, over https), no message, so it is the only tool that reaches the network.
const monitorUrl = process.env.VERNOT_MONITOR_URL;
if (monitorUrl) {
  server.registerTool("vernot_report_checkpoint", {
    title: "Report a log checkpoint to the monitor",
    description: "Sends a signed receipt-log checkpoint (the `checkpoint` text inside a VERNOT receipt) to the monitor at VERNOT_MONITOR_URL, which compares it with what other clients were shown. Only the checkpoint note is sent: no message or receipt body. With VERNOT_MONITOR_API_KEY set (a VERNOT Cloud key) it is sent as the account's key so a conflict alerts the account. Returns status new, known, unchecked or equivocation (two signed views of the same size disagree: tell the user).",
    inputSchema: { checkpoint: z.string().min(1).max(65536).describe("The signed checkpoint note, exactly as in the receipt") },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async ({ checkpoint }) => {
    try {
      const u = new URL(monitorUrl);
      if (u.protocol !== "https:" && !(u.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname))) return out({ error: "VERNOT_MONITOR_URL must be https" }, true);
      const r = await handOffCheckpoint(checkpoint, monitorUrl, "vernot-mcp", undefined, process.env.VERNOT_MONITOR_API_KEY);
      return out(r, !r.ok || r.status === "equivocation");
    } catch (e) { return out({ error: (e as Error).message }, true); }
  });
}

server.registerResource("my-public-keys", "vernot://keys/public", {
  title: "This agent's public keys",
  description: "Share these so others can verify your messages and encrypt to you.",
  mimeType: "application/json",
}, async (uri) => ({ contents: [{ uri: uri.href, text: JSON.stringify(await publicKeys(await loadKeys()), null, 2) }] }));

if (isCliCommand(process.argv[2])) process.exit(await cli(process.argv.slice(2)));
else await server.connect(new StdioServerTransport());
