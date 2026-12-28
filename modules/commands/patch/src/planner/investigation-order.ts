import {compareSessionHistory} from '@laoban/session';
import type {DeliveryIdentity,InvestigationFact} from '../evidence/contract';
import type {FailureAttention} from './resolution-planner';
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

type Member={delivery:DeliveryIdentity;failures:FailureAttention[]};
export type InvestigationGroup={session:string;checkedRevision?:string;members:Member[]};
type Candidate=Member&{session:string;revision:string|undefined;receipts:InvestigationFact[]};
export const investigationGroupKey=(thread:string,session:string,revision:string|undefined)=>JSON.stringify([thread,session,revision]);
const groupKey=(c:Candidate)=>investigationGroupKey(c.delivery.task?.id??c.delivery.key.split('/')[0]!,c.session,c.revision);

/** Identification collects the complete scope of each candidate before
 * considering receipts. A partial request cannot retire an expanded scope. */
function identifyCandidates(failures:readonly FailureAttention[]):Candidate[]{
    const candidates=new Map<string,Candidate>();
    for(const f of failures.filter(f=>f.actionability==='investigate')){
        const session=f.investigationObservation?.session??f.observedSessions[0]!;
        const revision=f.investigationObservation?.revision;
        for(const delivery of f.candidates){
            const key=JSON.stringify([session,revision,delivery.session,delivery.key,delivery.number]);
            const row=candidates.get(key)??{delivery,session,revision,failures:[],receipts:[]};
            row.failures.push(f);
            row.receipts.push(...f.investigations);
            candidates.set(key,row);
        }
    }
    return [...candidates.values()];
}
const unrequested=(c:Candidate)=>{
    const scope={targetSession:c.session,key:c.delivery.key,number:c.delivery.number,checkedRevision:c.revision,failureIds:c.failures.map(f=>f.failure.id)};
    const ordered=[...new Set(c.receipts)].sort((a,b)=>compareSessionHistory(
        {session:a.session,started:null,completed:a.completed??null},{session:b.session,started:null,completed:b.completed??null}));
    const state=factReceipts.identify(ordered)(scope);
    return state.state==='unrequested';
};
export function investigationQueue(failures:readonly FailureAttention[]):InvestigationGroup[]{
    return commissionQueue<Candidate>({unrequested,conversation:groupKey,
        compare:(a,b)=>deliveryArrival(a.delivery,b.delivery)||compare(a.session,b.session)})(identifyCandidates(failures))
        .map(group=>({session:group[0]!.session,...(group[0]!.revision?{checkedRevision:group[0]!.revision}:{}),members:group.map(({delivery,failures})=>({delivery,failures}))}));
}
