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
export { vernotCallbacks, TOOL_CALL_ID_META_KEY, LC_RUN_ID_META_KEY, LC_PARENT_RUN_ID_META_KEY, LC_TRACE_ID_META_KEY } from "./wrap/langchain";
export type { VernotLangChainHandler, LangChainVernotOptions } from "./wrap/langchain";
export { withVernotAgents, flushAgentsReceiptSpans, OPENAI_TRACE_ID_META_KEY, OPENAI_SPAN_ID_META_KEY, type AgentsTracingLike } from "./wrap/openaiAgents";
export { vernotGeminiTool, runGeminiFunctionCalls, flushGeminiReceiptSpans, GEMINI_CALL_ID_META_KEY } from "./wrap/gemini";
export type { GeminiFunctionCallLike, GeminiFunctionResponsePart, GeminiCallableToolLike, GeminiFunction, GeminiFunctionsTool, GeminiTraceOptions } from "./wrap/gemini";
export { vernotMastraTools, flushMastraReceiptSpans, MASTRA_AGENT_META_KEY, MASTRA_RUN_META_KEY } from "./wrap/mastra";
export type { MastraToolLike, MastraSpanLike, MastraTraceOptions } from "./wrap/mastra";
export { vernotKaibanTools } from "./wrap/kaiban";
export type { KaibanToolLike } from "./wrap/kaiban";
export { vernotTools } from "./wrap/vercelAi";
export { vernotModel, type VernotModelOptions } from "./wrap/vercelAiModel";
export { vernotClaudeTools, runClaudeToolUse, claudeSessionRecorder, flushClaudeReceiptSpans, TOOL_USE_ID_META_KEY, CLAUDE_SESSION_META_KEY, REPORTED_BY_META_KEY, REPORTED_BY_CLAUDE } from "./wrap/anthropic";
export type { ClaudeToolUseLike, ClaudeRunnableToolLike, ClaudeTraceOptions, ClaudeToolResult, ClaudeToolResultFor, ClaudeSessionEventLike } from "./wrap/anthropic";
export { stampRecord, verifyRecord, inferRecordKind, resolveScope, stampScopeAllows, SCOPE_PRESETS, SCOPE_ITEMS, DEFAULT_SCOPE, RECORD_MAX_ITEMS } from "./record";
export type { RecordItem, RecordKind, RecordFile, RecordBundle, RecordManifest, StampScope, ScopeItem, ScopePreset, ResolvedScope, StampRecordOptions, StampRecordResult, VerifyRecordOptions, RecordReport } from "./record";
export { Trail, verifyTrail, parseTrail, redactTrail, valueDigest, checkValueDigest, SALTED_DIGEST, StampFailedError } from "./trail";
export type { TrailRecord, TrailReport, TrailOptions, TrailStep, StampMode, VerifyTrailOptions, ValueDigestVerdict } from "./trail";
/** A limit on what an agent spends, per call, day and month, on one machine. */
export { spendLimit, SpendLimit, SpendLimitError } from "./spendLimit";
export { AgentStoppedError, StopUnknownError, ToolRefusedError } from "./toolRefused";
export type { SpendLimitOptions, SpendAmount, SpendReason, SpendStatus } from "./spendLimit";
export { canonicalJ, isCanonicalJ, parseJ } from "./canonicalJ";
export { signJ, verifySignedJ, parseSignedJ } from "./signedJ";
export { ReplayGuard } from "./replayGuard";
export type { AheadLog } from "./replayGuard";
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
export { fileStampStore } from "./stampFiles";
export { ephemeralStamper } from "./ephemeralStamper";
// OpenTelemetry link (optional): trace ids in signed metadata, receipt ids on the active span.
export { readTraceContext, traceMetadata, parseTraceparent, stampTraced, recordStampOnSpan, receiptFacts, emitApprovalHoldSpan, setOtelApi, loadOtelApi, TRACE_ID_META_KEY, SPAN_ID_META_KEY } from "./otel";
export type { TraceContext, PolicyDecision, StampTracedOptions, OtelApiLike, OtelSpanLike } from "./otel";
export type { Ephemeral, EphemeralOptions } from "./ephemeralStamper";
export { blindStampRequest, parseBlindRequest, isBlindRequest, checkBlindRequest, BLIND_RULE_SET } from "./receipts/blind";
// Receipt links: share a stamped record with anyone; they check it and acknowledge it for free on vernot.dev/r/.
export {
  createReceiptLink, readReceiptLink, acknowledgeReceiptLink, listReceiptLinks, deleteReceiptLink, receiptLinkUrl, parseLinkFragment,
  verifyAckWebhook, readAckWebhook, RECEIPT_LINK_PAGE, RECEIPT_LINK_DEFAULT_DAYS, RECEIPT_LINK_MAX_DAYS, ACK_WEBHOOK_TYPE,
  type CreateReceiptLinkOptions, type CreatedReceiptLink, type ReceiptLinkPayload, type ReadAck, type ListedReceiptLink, type AckWebhookBody,
} from "./receipts/link";
export { receiptLinkFooter, type ReceiptLinkFooter } from "./receipts/linkFooter";
export { formatReceiptHeader, parseReceiptHeader, pointerFor, RECEIPT_HEADER, type ReceiptPointer } from "./receipts/receiptHeader";
// Receipt and log proof checks (spec 10.4): what the docs and the Python kit call verifyReceipt and friends.
export {
  verifyReceipt, inspectWire, ATTEST_MMD_MS,
  type Receipt, type ReceiptVerifyOptions, type ReceiptVerdict, type TrustedLog, type PinnedCheckpoint, type WireFacts,
} from "./receipts/attestation";
export { verifyCheckpoint, type Checkpoint } from "./receipts/checkpoint";
export { verifyInclusion, verifyConsistency } from "./receipts/merkle";
export type { StamperConfig, StamperStats, ConnectionState, StampOutcome, StampManyOutcome, QueuedStamp, StampQueueStore } from "./stampQueue";
export { SessionStamper, verifySession, sessionHead, SESSION_KEY } from "./session";
export type { SessionProof, SessionReport, SessionMessage, SessionStamp, SessionStamperOptions, VerifySessionOptions } from "./session";
export { kmsIdentity } from "./sdk";
export { TrailFile, loadTrail } from "./trailFile";
export { loadOrCreateIdentity, defaultIdentityPath } from "./identityFile";
export { hashFile } from "./recordFile";
/** An agent under the rules its owner sets in VERNOT Cloud: ask me first, daily limits, never, Stop. */
export { connect, Connection, NotDoneError } from "./connect";
export type { ApprovedCall, CheckResult, ConnectOptions, NotDoneCode, ToolOptions } from "./connect";
export { formatSecret as agentSecret } from "./askWire";
export { proveRegistration } from "./registrationProof";
export { SelfRegistry, SelfRegistryError, SELF_MAX_LIFETIME_DAYS, SELF_MAX_OVERLAP_DAYS } from "./selfRegistry";
export type { SelfRegistryState, SelfRegistryKeys, AddKeyInput } from "./selfRegistry";
export { SignedRegistryResolver, RevocationFeedClient, verifySignedRecord, REGISTRY_SIG_CONTEXT } from "./registryAuthority";
export { checkKeyCustody, type KeyCustody } from "./custody";
export { checkCustodyLog, checkCustodyInFeed, custodyLogHash, CUSTODY_LOG_REASONS, type CustodyLogCheck, type CustodyLogProof, type CustodyLogReason } from "./custodyLog";
export { lookupCustody, describeCustody, type CustodyLookup, type CustodyLookupTrust } from "./custodyLookup";
export { custodyChallenge, CustodyEvidenceError, type CustodyBinding } from "./custodyEvidence";
export { verifyAndroidCustody, androidRevocations } from "./custodyAndroid";
export { verifyAppleCustody } from "./custodyApple";
export { verifyTpmCustody, type TpmEvidence } from "./custodyTpm";
export type { SignedRecord, FeedResponse, RevocationEntry } from "./registryAuthority";
export { registerAgentKey } from "./cloudRegister";
export type { RegisterAgentKeyOptions, RegisterAgentKeyResult, CustodyClaim, CustodyEvidence, CustodyRequest } from "./cloudRegister";
export { localKeySigner, externalMu, KeySignerError } from "./kms/mlDsaSigner";
export type { MlDsa44KeySigner } from "./kms/mlDsaSigner";
export { awsKmsSigner, AwsKmsMlDsa44Signer } from "./kms/awsKms";
export type { AwsKmsSignerOptions, AwsCredentials } from "./kms/awsKms";
export { MockKms } from "./kms/mockKms";
export { createGateway } from "./gateway/gateway";
export type { GatewayConfig, GatewayRoute, AuditEvent } from "./gateway/gateway";
export { signAgentCard, verifyAgentCard, cardPayload } from "./a2aCard";
export type { SignedAgentCard, AgentCardSignature, AgentCardCheck } from "./a2aCard";
export { issueGrant, verifyDelegation, checkMessageDelegation, encodeChain, parseChain, grantHash, scopeAllows, signWithContext, verifyWithContext, DELEGATION_META_KEY, MemoryGrantLedger, ARCHIVE_LEDGER, ledgerKey } from "./delegation";
export { revokeGrant, verifyGrantRevocation, signGrantStatus, readGrantStatus, registryGrantStatus, staticGrantStatus, GRANT_REVOCATION_CONTEXT, GRANT_STATUS_CONTEXT } from "./grantRevocation";
export type { GrantRevocation, GrantStatusAnswer, GrantStatusBody, RegistryGrantStatusOptions } from "./grantRevocation";
export { cloudGrantStatus, DEFAULT_GRANT_STATUS } from "./grantStatusDefault";
export type { GrantStatusMode, CloudGrantStatusOptions } from "./grantStatusDefault";
export { signGrantUsage, verifyGrantUsage, reportingLedger, GRANT_USAGE_CONTEXT } from "./grantUsage";
export type { GrantUsageReport, CaveatUse } from "./grantUsage";
export { acceptanceMessage, checkAcceptance, parseAcceptance, ACCEPT_META_KEY } from "./acceptance";
export type { Acceptance, AcceptanceResult } from "./acceptance";
export * from "./agreementsKit";
export { signApproval, verifyApproval, parseApproval, approvalHash, actionTarget, noteHash, APPROVAL_CONTEXT, APPROVE_SCOPE_PREFIX } from "./approval";
export { checkApprovalQuorum, MAX_QUORUM_RECORDS } from "./approvalQuorum";
export type { QuorumRule, QuorumResult } from "./approvalQuorum";
/** Proof packages, audit packs and exports, and self-run file anchors: what the `vernot` command does, as functions. */
export { buildProofPackage, verifyProofPackage, ProofPackageError, PROOF_PACKAGE_FORMAT } from "./pack/proofPackage";
export type { ProofPackage, ProofPackageInput, ProofVerdict, VerifyProofOptions } from "./pack/proofPackage";
export { verifyAuditPack, verifyAuditExports } from "./pack/auditCheck";
export type { AuditCheckOptions, AuditVerdict, ExportVerdict } from "./pack/auditCheck";
export { zipStore, unzip } from "./pack/zipStore";
export type { PackFile } from "./pack/manifest";
export type { TrustFileJson } from "./receipts/offlineVerify";
export { anchorFile, checkFileAnchor, finishFileAnchor, FileAnchorError } from "./selfAnchor";
export type { FileAnchor, FileAnchorCheck, FileAnchorOptions, FileFingerprint } from "./selfAnchor";
export type { HumanApproval, ApprovalDecision, ApprovalResult, ApprovalReason, ApprovalCheckOptions } from "./approval";
export type { DelegationGrant, Caveat, DelegatedAction, DelegationPolicy, DelegationResult, DelegationReason, GrantStatus, GrantStatusCheck, GrantLedger, LedgerEntry } from "./delegation";
export { modelProvenance, encodeProvenance, parseProvenance, checkProvenance, promptHash, MODEL_META_KEY } from "./provenance";
export type { ModelProvenance, ModelInput, ProvenanceExpect, ProvenanceResult, ProvenanceReason } from "./provenance";
export { normalizePayload, commitPayload, encodeNorm, parseNorm, checkNorm, argumentsHash, NORM_META_KEY } from "./normalize";
export type { NormalizedRecord, NormCommitment, NormProvider, NormToolCall, NormResult, NormReason } from "./normalize";
/** Signed webhooks (Standard Webhooks layout with an ML-DSA-44 `vn1` token) and RFC 9421 signed HTTP requests. */
export * from "./webhooks";
export { withVernotGrok, runGrokToolCalls, grokToolCalls, VernotGrokVoice, XAI_BASE_URL, GROK_CALL_ID_META_KEY } from "./wrap/xai";
export type { GrokOptions, GrokClientLike, GrokHandlers, GrokToolCall, GrokToolOutput } from "./wrap/xai";
