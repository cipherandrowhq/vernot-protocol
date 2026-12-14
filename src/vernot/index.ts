// SPDX-License-Identifier: Apache-2.0
/** VERNOT public API: what the npm package exports. Sign and verify agent messages, with one-line MCP, A2A, LangChain and OpenAI Agents wrappers. */
export { createIdentity, publicRecord, keyRecordToJson, keyRecordFromJson, vernot, freshId, newMessage, nowIso, MESSAGE_TYPES, NQ2_BROADCAST } from "./sdk";
export type { VernotIdentity, VernotConfig, WireFormat, NewMessageOptions, KeyRecordJson } from "./sdk";
export { withVernot } from "./wrap/mcp";
// The MCP binding under withVernot (spec 6.4), for gateways and custom transports.
export {
  MCP_META_KEY, MCP_SIGNED_META_PREFIX, isMetaObject, signedMcpMeta, unsignedMcpMeta, toEnvelope, fromEnvelope,
  toolCallMessage, attachToolCall, bindToolCall, toolResultMessage, attachToolResult, bindToolResultChecked,
  type ToolCallParams, type ToolResult, type BindingResult, type ToolResultBinding, type EnvelopeFormat, type VernotEnvelope,
} from "./mcpEnvelope";
export { vernotFetch, withVernotA2A, SIGNER_HEADERS as A2A_SIGNER_HEADERS } from "./wrap/a2a";
export { vernotCallbacks } from "./wrap/langchain";
export { withVernotAgents } from "./wrap/openaiAgents";
export { vernotTools } from "./wrap/vercelAi";
export { Trail, verifyTrail, parseTrail, redactTrail, valueDigest, checkValueDigest, SALTED_DIGEST, StampFailedError } from "./trail";
export type { TrailRecord, TrailReport, TrailOptions, StampMode, VerifyTrailOptions, ValueDigestVerdict } from "./trail";
export { canonicalJ, isCanonicalJ, parseJ } from "./canonicalJ";
export { signJ, verifySignedJ, parseSignedJ } from "./signedJ";
export { ReplayGuard } from "./replayGuard";
export { StaticKeyResolver } from "./verifier";
export type { KeyRecord, KeyResolver } from "./verifier";
export { keyRecordProblem, revokedKeyMessage } from "./verifier";
export { encodeVernotBQE, BQE_SUITE, generateBQERecipientKeyPair, verifyBQEDisclosure } from "./encoderBQE";
export { verifyVernot, sendSuiteFor } from "./verifier";
export { checkSpiffeCaller, parseSpiffeId } from "./spiffe";
export type { SpiffeBindings, SpiffeCheck } from "./spiffe";
export { checkWagCaller, wagTokenHash, WAG_ATH_KEY } from "./wag";
export type { WagBindings, WagCheck, WagClaims } from "./wag";
export { OwnerDomainChecker, ownerDocument, OWNER_DOC_PATH } from "./ownerDomain";
export type { OwnerCheck, OwnerDoc } from "./ownerDomain";
export { signBatch, verifyBatchMessage, StreamSigner, StreamReceiver, streamStampWires } from "./batchStream";
export type { BatchResult, StreamStep } from "./batchStream";
export { Stamper, memoryStampStore, STAMP_MANY_MAX } from "./stampQueue";
export { blindStampRequest, parseBlindRequest, isBlindRequest, checkBlindRequest, BLIND_RULE_SET } from "./receipts/blind";
export { formatReceiptHeader, parseReceiptHeader, pointerFor, RECEIPT_HEADER, type ReceiptPointer } from "./receipts/receiptHeader";
// Receipt and log proof checks (spec 10.4): what the docs and the Python kit call verifyReceipt and friends.
export {
  verifyReceipt, inspectWire, ATTEST_MMD_MS,
  type Receipt, type ReceiptVerifyOptions, type ReceiptVerdict, type TrustedLog, type PinnedCheckpoint, type WireFacts,
} from "./receipts/attestation";
export { verifyCheckpoint, type Checkpoint } from "./receipts/checkpoint";
export { verifyInclusion, verifyConsistency } from "./receipts/merkle";
export type { StamperConfig, StamperStats, StampOutcome, StampManyOutcome, QueuedStamp, StampQueueStore } from "./stampQueue";
export { SessionStamper, verifySession, sessionHead, SESSION_KEY } from "./session";
export type { SessionProof, SessionReport, SessionMessage, SessionStamp, SessionStamperOptions, VerifySessionOptions } from "./session";
export { kmsIdentity } from "./sdk";
export { loadOrCreateIdentity, defaultIdentityPath } from "./identityFile";
export { proveRegistration } from "./registrationProof";
export { registerAgentKey } from "./cloudRegister";
export type { RegisterAgentKeyOptions, RegisterAgentKeyResult } from "./cloudRegister";
export { localKeySigner, externalMu, KeySignerError } from "./kms/mlDsaSigner";
export type { MlDsa44KeySigner } from "./kms/mlDsaSigner";
export { awsKmsSigner, AwsKmsMlDsa44Signer } from "./kms/awsKms";
export type { AwsKmsSignerOptions, AwsCredentials } from "./kms/awsKms";
export { MockKms } from "./kms/mockKms";
export { createGateway } from "./gateway/gateway";
export type { GatewayConfig, GatewayRoute, AuditEvent } from "./gateway/gateway";
export { signAgentCard, verifyAgentCard, cardPayload } from "./a2aCard";
export type { SignedAgentCard, AgentCardSignature, AgentCardCheck } from "./a2aCard";
export { issueGrant, verifyDelegation, checkMessageDelegation, encodeChain, parseChain, grantHash, scopeAllows, signWithContext, verifyWithContext, DELEGATION_META_KEY } from "./delegation";
export { signApproval, verifyApproval, parseApproval, approvalHash, actionTarget, noteHash, APPROVAL_CONTEXT, APPROVE_SCOPE_PREFIX } from "./approval";
export type { HumanApproval, ApprovalDecision, ApprovalResult, ApprovalReason, ApprovalCheckOptions } from "./approval";
export type { DelegationGrant, Caveat, DelegatedAction, DelegationPolicy, DelegationResult, DelegationReason } from "./delegation";
export { modelProvenance, encodeProvenance, parseProvenance, checkProvenance, promptHash, MODEL_META_KEY } from "./provenance";
export type { ModelProvenance, ModelInput, ProvenanceExpect, ProvenanceResult, ProvenanceReason } from "./provenance";
export { normalizePayload, commitPayload, encodeNorm, parseNorm, checkNorm, argumentsHash, NORM_META_KEY } from "./normalize";
export type { NormalizedRecord, NormCommitment, NormProvider, NormToolCall, NormResult, NormReason } from "./normalize";
/** Signed webhooks (Standard Webhooks layout with an ML-DSA-44 `vn1` token) and RFC 9421 signed HTTP requests. */
export * from "./webhooks";
