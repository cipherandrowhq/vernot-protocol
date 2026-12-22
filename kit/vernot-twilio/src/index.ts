// SPDX-License-Identifier: Apache-2.0
export { VernotLine, VernotCall, cloudStamper, type LineOptions, type ToolOptions, type Outcome, type Closed } from "./line";
export { isRelaySetup, callerNumber, type RelaySetup } from "./relay";
export { withCall, vernotTool, vernotConfirmTool, protectTac, type TacToolLike, type TacLike, type ProtectOptions } from "./tac";
export { recordRoute, recordPage, MemoryRecordStore, type RecordStore, type FinishedCall, type HttpReply } from "./records";
export { recordingCallback, type RecordingCallbackOptions } from "./callback";
export { twilioSignature, verifyTwilioSignature, TwilioSignatureError, type TwilioParams } from "./signature";
export { CallRecorder, stampRecording, requireTwilioSignature, hashBody, privateHost, MAX_TURNS, MAX_RECORDING_BYTES, type CallStampOptions, type CallRecord, type RecordingStatus, type RecordingStampOptions, type Speaker } from "./stamp";
export {
  OneTimeCode, PasskeyProof, MemoryPasskeyStore, twilioSms, spokenDigits, verifyAssertion, passkeyChallenge, passkeyEvidenceSha256, verifyPasskeyEvidence,
  type ApprovalProof, type ProofContext, type ProofResult, type Challenge, type PasskeyStore, type PasskeyCredential, type PasskeyEvidence, type Assertion,
  type PasskeyOptions, type OneTimeCodeOptions, type HttpIn, type HttpOut,
} from "./proof";
