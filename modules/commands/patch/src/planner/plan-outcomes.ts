import {failureKey} from '../evidence/failure-identity';
import type {ResolutionDecision} from '../attention-selection';
import type {ResolutionPlan} from './resolution-planner';

export type PlanAdvice={kind:'resolve';number?:number}|{kind:'inspect';session:string}|{kind:'retry'|'wait'|'none'|'unspecified'};
/** Select semantic results before rendering, including the same handover as execution. */
export function projectPlan(plan:ResolutionPlan,decision?:ResolutionDecision){
    const recommended=new Set(plan.recommended.filter(a=>a.action==='investigate').map(a=>a.reference));
    const actionable=plan.failures.filter(f=>f.actionability==='investigate'&&recommended.has(failureKey(f.failure)));
    const commissioned=plan.failures.filter(f=>f.actionability==='investigate'&&!recommended.has(failureKey(f.failure))).length;
    const insufficient=plan.failures.filter(f=>f.actionability==='insufficient-evidence').length;
    const historical=plan.failures.filter(f=>f.actionability==='historical').length;
    const ignored=plan.failures.filter(f=>f.actionability==='ignored').length;
    const currentUnattributed=plan.failures.filter(f=>f.actionability==='insufficient-evidence'&&f.failure.stable&&
        plan.headSession!==undefined&&f.observedSessions.includes(plan.headSession));
    const legacy=decision?.queue.slice(decision.scoped.length)??[];
    const queue=plan.investigationQueue;
    const next=decision?decision.queue[0]?.[0]?.number:queue[0]?.members[0]?.delivery.number;
    const advice:PlanAdvice=next!==undefined?{kind:'resolve',number:next}:
        !decision&&plan.rebases.length?{kind:'resolve'}:
        plan.recommended.some(a=>a.action==='retry')?{kind:'retry'}:
        plan.recommended.some(a=>a.action==='wait')?{kind:'wait'}:
        plan.headVerification==='failed'&&plan.headSession?{kind:'inspect',session:plan.headSession}:
        !plan.recommended.length?{kind:'none'}:{kind:'unspecified'};
    return {plan,actionable,commissioned,insufficient,historical,ignored,currentUnattributed,legacy,queue,advice,operational:!!decision};
}
