// SPDX-License-Identifier: Apache-2.0
export { EmailTrail, type EmailTrailOptions, type DraftMeta, type ReviewInput, type ProviderResult, type EmailRecord } from "./trail";
export { verifyEmail, type VerifyEmailOptions, type EmailReport, type EmailFindings } from "./verify";
export { gmailSender, smtpSender, type GmailLike, type SmtpLike } from "./adapters";
export { composeMessage, draftHash, diffHash, lineDiff, recipientsHash, recipientsOf, bareAddress, safeAddress, LIMITS, messageIdOf, plainTextOf, sha256, type Draft, type ComposeOptions } from "./message";
export { chatTrail, chatDraft, chatPayload, slackSender, teamsSender, verifyChat, type ChatChannel, type SlackLike, type TeamsLike } from "./chat";
export type { ApprovalParams } from "./trail";
export { verifySlackSignature, ReplayGuard, slackEventKey, activityKey, verifyBotToken } from "./webhook";
export { verifyAssertion, parseCoseKey, ChallengeStore, passkeyApprovalSigner, type Assertion, type PasskeyOptions } from "./passkey";
