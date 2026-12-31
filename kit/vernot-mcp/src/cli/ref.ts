// SPDX-License-Identifier: Apache-2.0
/** The reference code the CLI uses, through one door (tsx loads it as CommonJS). */
import * as sdkNs from "../../../../src/vernot/sdk";
import * as trailNs from "../../../../src/vernot/trail";
import * as idFileNs from "../../../../src/vernot/identityFile";
import * as envNs from "../../../../src/vernot/mcpEnvelope";
import * as ijsonNs from "../../../../src/vernot/ijson";
import * as kmsNs from "../../../../src/vernot/kms/awsKms";
import * as signerNs from "../../../../src/vernot/signer";
import * as verifierNs from "../../../../src/vernot/verifier";
import * as signedJNs from "../../../../src/vernot/signedJ";
import * as proofNs from "../../../../src/vernot/registrationProof";
import * as blindNs from "../../../../src/vernot/receipts/blind";
import * as offlineNs from "../../../../src/vernot/receipts/offlineVerify";
import * as registerNs from "../../../../src/vernot/cloudRegister";
import * as custodyNs from "../../../../src/vernot/custodyEvidence";
import * as lookupNs from "../../../../src/vernot/custodyLookup";
import * as recordNs from "../../../../src/vernot/record";
import * as recordFileNs from "../../../../src/vernot/recordFile";

const cjs = <T>(ns: T): T => ((ns as { default?: T }).default ?? ns);
export const sdk = cjs(sdkNs), trail = cjs(trailNs), idFile = cjs(idFileNs), env = cjs(envNs), ijson = cjs(ijsonNs), kms = cjs(kmsNs), signer = cjs(signerNs), verifier = cjs(verifierNs), signedJ = cjs(signedJNs), register = cjs(registerNs), custody = cjs(custodyNs), lookup = cjs(lookupNs), proof = cjs(proofNs), blind = cjs(blindNs), offline = cjs(offlineNs), record = cjs(recordNs), recordFile = cjs(recordFileNs);

export type { VernotIdentity, Vernot } from "../../../../src/vernot/sdk";
export type { CustodyClaim, CustodyEvidence } from "../../../../src/vernot/cloudRegister";
export type { TrailRecord, TrailReport } from "../../../../src/vernot/trail";
export type { KeyRecord } from "../../../../src/vernot/verifier";
export type { ToolCallParams, ToolResult } from "../../../../src/vernot/mcpEnvelope";
