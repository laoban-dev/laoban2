import {compareSessionHistory} from '@laoban/session';
import type {DeliveryIdentity} from '../evidence/contract';
import type {FailureAttention} from './resolution-planner';

type Arrival={readonly session:string;readonly number:number;readonly started?:string|null;readonly completed?:string|null};
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
/** Session identifiers encode receipt order. Patch identities do not. */
const sessionOrder=(a:Arrival)=>({session:a.session,started:a.started??null,completed:a.completed??null});
export const deliveryArrival=(a:Arrival,b:Arrival)=>compareSessionHistory(sessionOrder(b),sessionOrder(a))||a.number-b.number;

type Member={delivery:DeliveryIdentity;failures:FailureAttention[]};
type InvestigationGroup={session:string;members:Member[]};
export const investigationGroupKey=(thread:string,session:string,revision:string|undefined)=>JSON.stringify([thread,session,revision]);
/** A conversation is commissioned once for an observation. Preserve the
 * earliest still-unrequested delivery as the group's anchor. */
export function investigationQueue(failures:readonly FailureAttention[]):InvestigationGroup[]{
    const groups=new Map<string,InvestigationGroup>();
    for(const f of failures){
        if(f.actionability!=='investigate')continue;
        const session=f.investigationObservation?.session??f.observedSessions[0]!;
        for(const delivery of f.candidates){
            if(f.investigations.some(i=>(i.kind==='requested'||i.kind==='ignored')&&i.targetSession===session&&
                i.key===delivery.key&&i.number===delivery.number&&(!i.failureIds||i.failureIds.includes(f.failure.id))&&
                (!i.checkedRevision||f.investigationObservation?.revision===i.checkedRevision)))continue;
            const key=investigationGroupKey(delivery.task?.id??delivery.key.split('/')[0]!,session,f.investigationObservation?.revision);
            const group=groups.get(key)??{session,members:[]};
            const member=group.members.find(m=>m.delivery.session===delivery.session&&m.delivery.key===delivery.key);
            if(member)member.failures.push(f);else group.members.push({delivery,failures:[f]});
            groups.set(key,group);
        }
    }
    return [...groups.values()].map(g=>({...g,members:g.members.sort((a,b)=>deliveryArrival(a.delivery,b.delivery))}))
        .sort((a,b)=>deliveryArrival(a.members[0]!.delivery,b.members[0]!.delivery)||compare(a.session,b.session));
}
