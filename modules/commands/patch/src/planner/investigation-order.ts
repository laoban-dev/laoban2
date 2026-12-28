import {failureKey} from '../evidence/failure-identity';
import {compareSessionHistory} from '@laoban/session';
import type {DeliveryIdentity,InvestigationFact} from '../evidence/contract';
import type {FailureAttention} from './resolution-planner';
import type {InvestigationScope} from './investigation-evidence';
import type {InvestigationAssessment} from './investigation-rules';
import {factReceipts} from './investigation-evidence';

type Arrival={readonly session:string;readonly number:number;readonly started?:string|null;readonly completed?:string|null};
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
/** Session identifiers encode receipt order. Patch identities do not. */
const sessionOrder=(a:Arrival)=>({session:a.session,started:a.started??null,completed:a.completed??null});
export const deliveryArrival=(a:Arrival,b:Arrival)=>compareSessionHistory(sessionOrder(b),sessionOrder(a))||a.number-b.number;

export interface QueueOps<T> {
    readonly unrequested:(row:T)=>boolean;
    readonly conversation:(row:T)=>string|undefined;
    readonly compare:(a:T,b:T)=>number;
}
/** One queue rule for planner facts and identified attention rows. An
 * unscoped/legacy action is intentionally a group of one. */
export function commissionQueue<T>(ops:QueueOps<T>){
    return (rows:readonly T[]):T[][]=>{
        const groups=new Map<string,T[]>(),result:T[][]=[];
        for(const row of rows.filter(ops.unrequested).sort(ops.compare)){
            const key=ops.conversation(row),group=key===undefined?undefined:groups.get(key);
            if(group){group.push(row);continue;}
            const first=[row];result.push(first);
            if(key!==undefined)groups.set(key,first);
        }
        return result;
    };
}

type Member={delivery:DeliveryIdentity&{readonly revision:string};failures:FailureAttention[]};
export type InvestigationGroupIdentity=readonly [thread:string,session:string,checkedRevision:string|undefined];
export type InvestigationGroup={identity:InvestigationGroupIdentity;session:string;checkedRevision?:string;members:Member[]};
type Candidate=Member&{session:string;revision:string|undefined};
export const investigationGroupIdentity=(thread:string,session:string,revision:string|undefined):InvestigationGroupIdentity=>[thread,session,revision];
const groupIdentity=(c:Candidate)=>investigationGroupIdentity(c.delivery.task?.id??c.delivery.key.split('/')[0]!,c.session,c.revision);
const groupKey=(c:Candidate)=>JSON.stringify(groupIdentity(c));

/** Identification collects the complete scope of each candidate before
 * considering receipts. A partial request cannot retire an expanded scope. */
function identifyCandidates(failures:readonly FailureAttention[]):Candidate[]{
    const candidates=new Map<string,Candidate>();
    for(const f of failures.filter(f=>f.actionability==='investigate')){
        const session=f.investigationObservation?.session??f.observedSessions[0]!;
        const revision=f.investigationObservation?.revision;
        for(const delivery of f.candidates){
            const key=JSON.stringify([session,revision,delivery.session,delivery.key,delivery.number]);
            const row=candidates.get(key)??{delivery,session,revision,failures:[]};
            row.failures.push(f);
            candidates.set(key,row);
        }
    }
    return [...candidates.values()];
}
export type AssessedInvestigation=Candidate&{scope:InvestigationScope;assessment:InvestigationAssessment<InvestigationFact>};
const compareSessionHistoryFact=(a:InvestigationFact,b:InvestigationFact)=>compareSessionHistory(
    {session:a.session,started:a.started??null,completed:a.completed??null},{session:b.session,started:b.started??null,completed:b.completed??null});
export function assessInvestigations(failures:readonly FailureAttention[],receipts:readonly InvestigationFact[]):AssessedInvestigation[]{
    const ordered=[...receipts].sort(compareSessionHistoryFact);
    const identify=factReceipts.identify(ordered);
    return identifyCandidates(failures).map(c=>{
        const scope={targetSession:c.session,key:c.delivery.key,number:c.delivery.number,checkedRevision:c.revision,failureIds:c.failures.map(f=>failureKey(f.failure))};
        return {...c,scope,assessment:identify(scope)};
    });
}
export function investigationQueue(assessments:readonly AssessedInvestigation[]):InvestigationGroup[]{
    return commissionQueue<AssessedInvestigation>({unrequested:c=>c.assessment.state==='unrequested',conversation:groupKey,
        compare:(a,b)=>deliveryArrival(a.delivery,b.delivery)||compare(a.session,b.session)})(assessments)
        .map(group=>({identity:groupIdentity(group[0]!),session:group[0]!.session,...(group[0]!.revision?{checkedRevision:group[0]!.revision}:{}),members:group.map(({delivery,failures})=>({delivery,failures}))}));
}
