/**
 * Everything of VERNOT Agreements a program can use. Not in the public packages yet: release/vernot-open/manifest.json
 * (heldBack, deny) takes it out of every export. The day it is released, those lines go.
 */
/** Signed jobs between two companies: offer, accept, steps that plug in and out, confirm. */
export { jobDesk, JobDesk, Job, JobRefusedError, defineStep, outcome, verifyJob, checkSubjob, codeHash, newStepCode, fileProof, witnessStep, approveMove } from "./job";
export type { JobDeskOptions, OfferOptions, StepKind, StepContext, StepOutcome, ReceiveReport, VerifyJobOptions, JobReport, JobState, JobStatus, JobStep, JobTerms, JobLimit, JobParty, JobEventKind, StepState, StepProof, SubjobArgs, ConfirmedBy, ProofFile, ProofNeeds, WitnessProof, ApprovalAsk, Approved, JobApproval, JobPersonRule, JobPay, OkayToPay } from "./job";
/** A job as a file that checks itself, and what it shows an auditor. */
export { jobFile, checkJobFile, jobEvidence } from "./jobFile";
export type { JobFile, EvidenceRow } from "./jobFile";
/** Ready made jobs: `...jobTemplates.delivery({ ... })` fills in an offer. */
export * as jobTemplates from "./jobTemplates";
export type { JobTemplate, TemplateOffer, DeliveryInput, DataPurchaseInput, PurchaseInput, InspectionInput, ServiceVisitInput } from "./jobTemplates";
export { payWebhook, OKAY_TO_PAY } from "./jobPay";
export type { PayWebhookOptions } from "./jobPay";
export { fetchTrackRecord } from "./jobTrack";
export type { TrackRecord } from "./jobTrack";
/** Keeps jobs and their links on disk (Node.js). */
export { agreements, HiddenAgreementError, templateFields } from "./agreements";
export type { Agreements, AgreementsOptions, AgreementView } from "./agreements";
/** Trading offers before anyone is bound: agreements({ negotiate }).talks. */
export type { CounterInput, Deal, NegotiateMode, NegotiationView, OpenInput, PrivateLimits, Talks } from "./agreementTalks";
export { readCards } from "./jobCard";
export type { CardFacts, CardShow, JobCard } from "./jobCard";
export { openJobFolder, JobFolder, JobShelf } from "./jobFolder";
export type { Kept } from "./jobFolder";
/** An encrypted mailbox both companies share for one job, and the link that opens it. */
export { createJobRoom, joinJobRoom, deleteJobRoom, parseJobLink, JobRoom, JobRoomError } from "./jobRoom";
export type { JobRoomOptions, JobPerson, SyncReport, JobSummary } from "./jobRoom";
