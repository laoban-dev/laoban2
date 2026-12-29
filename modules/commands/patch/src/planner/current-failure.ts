import type {AttentionItem} from '../index';
import type {ResolutionPlan} from './resolution-planner';
import {failureKey} from '../evidence/failure-identity';
import type {ResolutionReference} from '../delivery/manifest';

/** Match the current failed observation or its inherited, still-failing scope.
 * The latest delivering thread is not necessarily the cause. */
export function currentFailureScope(plan:ResolutionPlan|undefined,session?:string){
    const headSession=plan?.headVerification==='failed'?plan.headSession:session;
    const scopes=plan?.failures.filter(f=>headSession!==undefined&&f.observedSessions.includes(headSession)&&
        f.actionability!=='historical'&&f.actionability!=='ignored')??[];
    const ids=new Set(scopes.map(f=>failureKey(f.failure)));
    const origins=new Set(scopes.map(f=>f.investigationObservation?.session??f.observedSessions[0]));
    const item=(item:AttentionItem)=>headSession!==undefined&&item.state==='check failed'&&(
        item.session===headSession||item.inspectSession===headSession||item.batch?.session===headSession||
        (item.failureIds?.length?item.failureIds.some(id=>ids.has(id)):origins.has(item.session)));
    // A linked response can remain visible when its exact target row is not
    // projected. Use the planner's assessed candidate, never the number alone.
    const reference=(ref:ResolutionReference)=>headSession!==undefined&&(ref.session===headSession||
        !!plan?.investigationAssessments.some(c=>c.session===ref.session&&c.delivery.key===ref.key&&
            c.delivery.number===ref.number&&c.failures.some(f=>ids.has(failureKey(f.failure)))));
    return {item,reference};
}
export const currentFailure=(plan:ResolutionPlan|undefined,session?:string)=>currentFailureScope(plan,session).item;
