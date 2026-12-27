import type {Evidence,SnapshotGraph} from '@laoban/module-discovery';

/** Normalised facts for the read-only planner. Unknown scope is never a pass
 * for a larger scope. The session remains the authority. */
export interface IntegrationFact {
    readonly session:string;
    readonly key:string;
    readonly number:number;
    readonly attempt:number|null;
    readonly revision:string;
    readonly parent:string|null;
    readonly beforeGraph:Evidence<SnapshotGraph>;
    readonly afterGraph:Evidence<SnapshotGraph>;
    readonly paths:Evidence<readonly string[]>;
    readonly affected:Evidence<readonly string[]>;
}
export interface AdmissionFact {
    readonly session:string;readonly key:string;readonly number:number;readonly attempt:number;
    readonly outcome:'rebase'|'integrated';readonly revision:string|null;
    readonly supersedes:readonly string[];
}
export interface FailureIdentity {
    readonly id:string;readonly check:string;readonly module:string|null;readonly label?:string;
    /** Stable means comparable symptom, not established common root cause. */
    readonly stable:boolean;
}
export interface CheckFact {
    readonly check:string;readonly module:string|null;
    readonly outcome:'passed'|'failed'|'blocked'|'unknown';
    readonly failures:Evidence<readonly FailureIdentity[]>;
}
export interface VerificationFact {
    readonly session:string;readonly revision:string;readonly completed:string|null;
    readonly outcome:'passed'|'failed'|'inconclusive'|'pending'|'unverified';
    readonly wholeProject:boolean;
    readonly checks:Evidence<readonly CheckFact[]>;
}
export interface InvestigationFact {
    readonly session:string;readonly targetSession:string;readonly key:string;readonly number:number;
    readonly kind:'requested'|'ignored'|'no-change';
    readonly evidence?:string;
}
export interface PlannerEvidence {
    readonly integrations:readonly IntegrationFact[];
    readonly admissions:readonly AdmissionFact[];
    readonly verification:readonly VerificationFact[];
    readonly investigations:readonly InvestigationFact[];
}
