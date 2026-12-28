import type {InvestigationFact} from '../evidence/contract';
import type {ResolutionActivity} from '../task-activity';
import {investigationRules} from './investigation-rules';

/** Exact target, observation and symptom scope. Undefined is legacy evidence,
 * not a fabricated checked revision or an empty modern scope. */
export interface InvestigationScope {
    readonly targetSession:string|undefined;
    readonly key:string|undefined;
    readonly number:number|undefined;
    readonly checkedRevision:string|undefined;
    readonly failureIds:readonly string[]|undefined;
}
/** A scope has value identity; order of symptom IDs is immaterial. */
export const scopeKey=(s:InvestigationScope)=>JSON.stringify([s.targetSession,s.key,s.number,s.checkedRevision,
    s.failureIds===undefined?null:[...new Set(s.failureIds)].sort()]);
interface Receipt extends InvestigationScope {
    readonly session:string;
    readonly kind:'requested'|'ignored'|'no-change'|'unconfirmed';
    readonly sourceRevision:string|undefined;
    readonly requestSession:string|undefined;
}
const addresses=(r:Receipt,i:InvestigationScope)=>r.targetSession===i.targetSession&&r.key===i.key&&r.number===i.number;
const coversScope=(r:Receipt,i:InvestigationScope)=>!i.failureIds?.length||!r.failureIds||i.failureIds.every(id=>r.failureIds!.includes(id));
const exactScope=(r:Receipt,i:InvestigationScope)=>!!i.checkedRevision&&!!i.failureIds?.length&&
    r.checkedRevision===i.checkedRevision&&!!r.failureIds&&coversScope(r,i);

export function receiptRules<R>(receipt:(r:R)=>Receipt){
    return investigationRules<InvestigationScope,R>({
        addresses:(r,i)=>addresses(receipt(r),i),
        requested:(r,i)=>{const q=receipt(r);return q.kind==='requested'&&
            (!q.checkedRevision||q.checkedRevision===i.checkedRevision)&&coversScope(q,i);},
        ignored:r=>receipt(r).kind==='ignored',
        unconfirmed:r=>receipt(r).kind==='unconfirmed',
        noChange:(r,q,latest,i)=>{
            const answer=receipt(r),request=receipt(q),current=receipt(latest);
            return answer.kind==='no-change'&&!!current.sourceRevision&&
                exactScope(answer,i)&&answer.sourceRevision===current.sourceRevision&&
                request.session===answer.requestSession&&request.checkedRevision===i.checkedRevision&&
                request.sourceRevision===answer.sourceRevision&&!!request.failureIds;
        }
    });
}
export const factReceipts=receiptRules((r:InvestigationFact)=>({...r,checkedRevision:r.checkedRevision,
    failureIds:r.failureIds,sourceRevision:r.sourceRevision,requestSession:r.requestSession}));
export const activityReceipts=receiptRules((r:ResolutionActivity)=>({...r,
    kind:r.ignored?'ignored':r.noChange?'no-change':r.copied?'requested':'unconfirmed',
    checkedRevision:r.checkedRevision,failureIds:r.failureIds,
    sourceRevision:r.sourceRevision,requestSession:r.noChange?.requestSession}));
