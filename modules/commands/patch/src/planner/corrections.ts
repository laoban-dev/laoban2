import {failureKey,occurrenceKey} from '../evidence/failure-identity';
import type {DeliveryIdentity,IntegrationFact,InvestigationFact,VerificationFact,FailureIdentity} from '../evidence/contract';
import type {ResolutionReference} from '../delivery/manifest';
import type {revisionAncestry} from './history';
import type {VerificationAssessment} from './failures';
import {absenceProof,wholeProjectPass} from './failures';
import type {FailureOccurrence} from './failures';
import {associateCorrections,correctionDeclarations,matches} from './correction-evidence';
import type {CorrectionDeclaration} from './correction-evidence';
import {correctionRules} from './correction-rules';

export interface CorrectionAssessment {
    readonly target:ResolutionReference;
    readonly response:DeliveryIdentity&{readonly revision:string};
    readonly failureSession:string;
    readonly failureRevision?:string;
    readonly failureIds:readonly string[];
    readonly proof?:{readonly session:string;readonly revision:string};
}


/** An integrated answer and a verified answer are different facts. Only
 * exact references to a reachable failed observation can retire its request.
 * A failure at or after the corrective revision is new evidence. */
export function assessCorrections(integrations:readonly IntegrationFact[],verification:VerificationAssessment,
    investigations:readonly InvestigationFact[],ancestry:ReturnType<typeof revisionAncestry>):CorrectionAssessment[]{
    const declarations=correctionDeclarations(integrations);
    const associated=associateCorrections(declarations,integrations,verification,investigations,ancestry);
    // Keep all declarations in the proof window, including ambiguous ones.
    const rules=correctionRules<CorrectionDeclaration&{failures?:readonly FailureIdentity[]},string,FailureIdentity,VerificationFact>(
        ancestry,{revision:c=>c.response.revision,sameTarget:(a,b)=>matches(a.target,b.target),failures:c=>c.failures??[]},
        {revision:v=>v.revision,completed:v=>v.completed!==null,provesAbsent:absenceProof(verification),
            wholeProjectPass,
            compareCompletion:(a,b)=>(a.completed??'').localeCompare(b.completed??'')||a.session.localeCompare(b.session)});
    const prove=rules.proof(declarations,verification.observations);
    const result=associated.map(({target,response,original,failures})=>{
        const proof=prove({target,response,failures});
        const {session,key,number,task,revision}=response;
        return {target,response:{session,key,number,revision,...(task?{task}:{})},failureSession:original.session,failureRevision:original.revision,failureIds:failures.map(failureKey),
            ...(proof?{proof:{session:proof.session,revision:proof.revision}}:{})};
    });
    return result.sort((a,b)=>a.target.session.localeCompare(b.target.session)||a.response.session.localeCompare(b.response.session));
}

/** A proof for a different candidate or scope cannot retire this response. */
export function pendingCorrections(corrections:readonly CorrectionAssessment[]):CorrectionAssessment[]{
    return corrections.filter(c=>!c.proof&&!corrections.some(other=>other.proof&&matches(other.target,c.target)&&other.response.session>c.response.session&&
        c.failureIds.every(id=>other.failureIds.includes(id))));
}

/** A response retires investigation of its original open symptom and its
 * inherited pre-response observations, not the failure evidence itself.
 * A recurrence after a compatible pass or at/after the response is new. */
export const unansweredOccurrences=(corrections:readonly CorrectionAssessment[],ancestry:ReturnType<typeof revisionAncestry>)=>
    (open:readonly FailureOccurrence[]):FailureOccurrence[]=>{
        const answered=new Set(corrections.flatMap(c=>c.failureIds.flatMap(id=>{
            const original=open.find(f=>f.observation.session===c.failureSession&&(!c.failureRevision||f.observation.revision===c.failureRevision)&&failureKey(f.failure)===id);
            return original?open.filter(f=>failureKey(f.failure)===id&&f.observation.revision!==c.response.revision&&
                ancestry.contains(original.observation.revision,f.observation.revision)&&
                ancestry.contains(f.observation.revision,c.response.revision)).map(occurrenceKey):[];
        })));
        return open.filter(f=>!answered.has(occurrenceKey(f)));
    };
