import type {DeliveryResult} from '../index';
import type {AfterTransaction} from './batch-intake';

/** Retain each completed operation and its existing verification evidence.
 * A skipped delivery has no outcome to report. A thrown error is distinct
 * from successful inspection that found work needing human attention. */
export interface DeliveryAttempt {
    readonly result:Pick<DeliveryResult,'check'|'headMoved'>;
    job?:AfterTransaction;
    failure?:{readonly error:unknown};
}
export type DeliveryOutcome='skip'|'success'|'attention'|'failure';
export const integrated=(attempt:DeliveryAttempt)=>attempt.job?.kind==='verify';
export const verified=(attempt:DeliveryAttempt)=>!attempt.failure&&integrated(attempt)&&attempt.result.check===true&&attempt.result.headMoved===false;
export function deliveryOutcome(attempt:DeliveryAttempt):DeliveryOutcome{
    if(attempt.failure)return 'failure';
    if(!attempt.job)return 'skip';
    return verified(attempt)?'success':'attention';
}
export function batchOutcome(attempts:readonly DeliveryAttempt[],invalidCount:number){
    const outcomes=attempts.map(deliveryOutcome);
    return {
        integrated:attempts.filter(integrated).length,
        verified:outcomes.filter(o=>o==='success').length,
        attention:outcomes.filter(o=>o==='attention').length+invalidCount,
        failures:attempts.flatMap(a=>a.failure?[a.failure]:[]),
        rebases:attempts.filter(a=>a.failure&&a.job?.kind==='rebase').length,
        count:outcomes.filter(o=>o!=='skip').length+invalidCount
    };
}
export type BatchOutcome=ReturnType<typeof batchOutcome>;
