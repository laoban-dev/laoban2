import type {Evidence} from '@laoban/module-discovery';
import type {ResolutionReference} from '../delivery/manifest';
import type {DeliveryAssessment} from '../delivery/assessment';
import type {VerificationBatch} from '../delivery/verification-batch';

export interface TaskIdentity {readonly id:string;readonly title:string}
export interface DeliveryIdentity {readonly session:string;readonly key:string;readonly number:number;readonly task?:TaskIdentity;readonly started?:string;readonly completed?:string}

/** Normalised facts for the read-only planner. Unknown scope is never a pass
 * for a larger scope. The session remains the authority. */
export interface IntegrationFact extends DeliveryIdentity {
    readonly attempt:number|null;
    readonly revision:string;
    readonly parent:string|null;
    readonly paths:Evidence<readonly string[]>;
    readonly affected:Evidence<readonly string[]>;
    /** Recorded alongside affected: a workspace-wide validation scope is
     * not by itself evidence of a particular module dependency. */
    readonly changed?:readonly string[]|null;
    readonly fullValidation?:boolean;
    readonly resolves?:readonly ResolutionReference[];
}
export interface AdmissionFact extends DeliveryIdentity {
    readonly attempt:number;
    readonly outcome:'rebase'|'integrated'|'ignored-present';readonly revision:string|null;
    readonly supersedes:readonly string[];
}
export interface FailureIdentity {
    readonly id:string;readonly check:string;readonly module:string|null;readonly label?:string;
    readonly definition?:string;
    /** Actual module report identity, also available in older recorded observations. */
    readonly reportScope?:string;
    /** Stable means comparable symptom, not established common root cause. */
    readonly stable:boolean;
}
export interface CheckFact {
    readonly check:string;readonly module:string|null;
    readonly definition?:string;
    /** Actual module report identity, also available in older recorded observations. */
    readonly reportScope?:string;
    readonly outcome:'passed'|'failed'|'blocked'|'unknown';
    readonly failures:Evidence<readonly FailureIdentity[]>;
}
export interface VerificationFact {
    readonly assessment?:DeliveryAssessment;
    readonly session:string;readonly revision:string;readonly completed:string|null;
    readonly outcome:'passed'|'failed'|'inconclusive'|'pending'|'unverified';
    readonly wholeProject:boolean;
    readonly batch?:VerificationBatch;
    readonly delivery?:DeliveryIdentity;
    readonly checks:Evidence<readonly CheckFact[]>;
}
export interface InvestigationFact {
    readonly session:string;readonly targetSession:string;readonly key:string;readonly number:number;
    readonly kind:'requested'|'ignored'|'no-change'|'unconfirmed';
    readonly evidence?:string;
    readonly failureIds?:readonly string[];
    readonly sourceRevision?:string;
    readonly checkedRevision?:string;
    readonly requestSession?:string;
    readonly started?:string;
    readonly completed?:string;
}
export interface PlannerEvidence {
    readonly integrations:readonly IntegrationFact[];
    readonly admissions:readonly AdmissionFact[];
    readonly verification:readonly VerificationFact[];
    readonly investigations:readonly InvestigationFact[];
}
