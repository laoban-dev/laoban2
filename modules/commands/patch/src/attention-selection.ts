import {isIgnored,isUnrequested} from './attention-receipts';
import {deliveryArrival,investigationGroupKey,commissionQueue} from './planner/investigation-order';
import type {ResolutionPlan} from './planner/resolution-planner';
import type {InvestigationGroup} from './planner/investigation-order';
import type {AttentionItem} from './index';
import {identifyResponseLinks} from './attention-identification';
import type {TaskPatch,ResolutionResult,ResolutionLink} from './task-activity';

export const canResolve=(i:AttentionItem)=>!i.correction&&!(i.batch&&i.inspectSession)&&!!i.session&&i.number!==undefined&&['rebase required','check failed','check inconclusive'].includes(i.state);
const unrequested=isUnrequested;
const requestSession=(i:AttentionItem)=>i.investigationResult?.noChange?.noChange?.requestSession??i.investigationResult?.request?.session;
// Selection uses the already acquired attention view; it does not inspect Git.
interface FailureSelection {
    plan?:ResolutionPlan|undefined;
    decision?:ResolutionDecision|undefined;
    items:readonly AttentionItem[];
    links?:readonly ResolutionLink[];
    history:readonly (Pick<TaskPatch,'session'>&Partial<Pick<TaskPatch,'started'|'completed'>>)[];
}
function orderedFailures(view:FailureSelection,forIgnore=false):AttentionItem[]{
    const index=new Map(view.history.map((r,i)=>[r.session,i] as const));
    return view.items.filter(i=>(canResolve(i)||forIgnore&&!!i.batch&&!!i.inspectSession&&!!i.session&&i.number!==undefined&&i.state==='check failed')&&!isIgnored(i)).sort((x,y)=>(index.get(x.deliverySession??x.session!)??Number.MAX_SAFE_INTEGER)-(index.get(y.deliverySession??y.session!)??Number.MAX_SAFE_INTEGER));
}
/** Prepared handovers and completed investigations are not new requests.
 * Explicit selectors still permit a deliberate replay; neither clears failure. */
function requestOrder(view:FailureSelection,outstanding:readonly AttentionItem[]):AttentionItem[]{
    const history=new Map(view.history.map(r=>[r.session,r]));
    const arrival=(i:AttentionItem)=>{
        const session=i.deliverySession??i.session!,receipt=history.get(session);
        return {session,number:i.number!,started:receipt?.started??null,completed:receipt?.completed??null};
    };
    const scoped=outstanding.filter(i=>investigationKey(i)).sort((a,b)=>deliveryArrival(arrival(a),arrival(b)));
    return [...scoped,...outstanding.filter(i=>!investigationKey(i))];
}
export interface ResolutionDecision {
    readonly queue:readonly (readonly AttentionItem[])[];
    readonly scoped:readonly InvestigationGroup[];
    readonly selectable:readonly AttentionItem[];
    readonly ordered:readonly AttentionItem[];
    readonly responses:ReturnType<typeof identifyResponseLinks>;
    readonly handovers:ReadonlyMap<AttentionItem,number>;
}

/** Join the planner's ordered scoped work to exact identified delivery rows.
 * Live replies may remove members, but must not invent an investigation. Legacy rows without a planner scope retain their old rules. */
export function decideResolution(view:FailureSelection):ResolutionDecision{
    const responses=identifyResponseLinks(view.items,view.links??[]);
    const selectable=orderedFailures(view),ordered=requestOrder(view,selectable);
    const available=ordered.filter(i=>unrequested(i)&&!i.inspectSession&&!responses.covered.has(i));
    const projected=(view.plan?.investigationQueue??[]).flatMap(group=>{
        const members=group.members.flatMap(m=>{
            const row=available.find(i=>i.session===group.session&&i.deliverySession===m.delivery.session&&
                i.key===m.delivery.key&&i.number===m.delivery.number&&i.checkedRevision===group.checkedRevision&&
                i.failureIds?.length===m.failures.length&&m.failures.every(f=>i.failureIds!.includes(f.failure.id)));
            return row?[{row,member:m}]:[];
        });
        return members.length?[{group,members}]:[];
    });
    // If a group's first delivery is answered, its next surviving delivery
    // determines its place. Use the same arrival rule as the planner.
    projected.sort((a,b)=>deliveryArrival(a.members[0]!.member.delivery,b.members[0]!.member.delivery)||
        a.group.session.localeCompare(b.group.session));
    const scoped=projected.map(({group,members})=>({...group,members:members.map(m=>m.member)}));
    const queue=projected.map(({members})=>members.map(m=>m.row));
    const legacy=view.plan?available.filter(i=>!investigationKey(i)):available;
    const rank=new Map(ordered.map((row,i)=>[row,i]));
    queue.push(...commissionQueue<AttentionItem>({unrequested:()=>true,conversation:investigationKey,
        compare:(a,b)=>rank.get(a)!-rank.get(b)!})(legacy));
    const handovers=new Map(queue.flatMap(group=>group.map(i=>[i,group[0]!.number!] as const)));
    return {queue,scoped,selectable,ordered,responses,handovers};
}
export const resolutionDecision=(view:FailureSelection)=>view.decision??decideResolution(view);
export function attentionQueue(view:FailureSelection){
    return resolutionDecision(view).queue;
}
/** JSON and diagnostic rendering get the same group identities as execution. */
export const resolutionQueue=(decision:ResolutionDecision)=>decision.queue.map(group=>group.map(i=>({
    session:i.session,deliverySession:i.deliverySession,key:i.key,number:i.number,task:i.title??i.thread,
    state:i.state,checkedRevision:i.checkedRevision,failureIds:i.failureIds
})));

/** Keep the historical evidence, but publish only currently available handovers. */
export function operationalPlan(plan:ResolutionPlan,decision:ResolutionDecision):ResolutionPlan{
    const ids=new Set(decision.scoped.flatMap(g=>g.members.flatMap(m=>m.failures.map(f=>f.failure.id))));
    const rebases=new Set(decision.queue.flatMap(g=>g.filter(i=>i.state==='rebase required').map(i=>i.session)));
    return {...plan,investigationQueue:decision.scoped.slice(),recommended:plan.recommended.filter(a=>
        a.action==='investigate'?ids.has(a.reference):a.action==='rebase'?rebases.has(a.reference):true)};
}
export function nextUnrequestedFailure(view:FailureSelection):AttentionItem|undefined{
    return attentionQueue(view)[0]?.[0];
}
/** Commission the same conversation once for a scoped observation. Rebase
 * attempts and unscoped legacy failures still need individual handovers. */
export function investigationKey(i:AttentionItem):string|undefined{
    return i.state==='check failed'&&i.thread&&i.checkedRevision&&i.failureIds?.length?
        investigationGroupKey(i.thread,i.session!,i.checkedRevision):undefined;
}
export function investigationMembers(view:FailureSelection,selected:AttentionItem,replay:boolean):AttentionItem[]{
    const group=investigationKey(selected);
    if(!group)return [selected];
    const decision=resolutionDecision(view);
    const pending=decision.queue.find(g=>investigationKey(g[0]!)===group)??[];
    if(!replay)return [selected,...pending.filter(i=>i!==selected)];
    const replayed=requestSession(selected)?decision.ordered.filter(i=>investigationKey(i)===group&&
        requestSession(i)===requestSession(selected)):[];
    const members=new Set([...pending,...replayed]);
    return [selected,...decision.ordered.filter(i=>i!==selected&&members.has(i))];
}
export function selectFailure(view:FailureSelection,selector:string|undefined,forIgnore=false){
    const decision=forIgnore?undefined:resolutionDecision(view);
    const outstanding=decision?.selectable??orderedFailures(view,true);
    let selected:AttentionItem|undefined;
    if(selector===undefined)selected=forIgnore?outstanding[0]:decision?.queue[0]?.[0];
    else if(/^-[1-9]\d*$/.test(selector))selected=outstanding[Number(selector.slice(1))];
    else if(/^[1-9]\d*$/.test(selector)){
        const matches=outstanding.filter(i=>i.number===Number(selector));
        if(matches.length>1)throw Error('Several outstanding sessions share patch #'+selector+'; use a newer attempt or explicit session ID');
        selected=matches[0];
    }else{
        const matches=outstanding.filter(i=>i.session===selector);
        if(matches.length>1)throw Error('Several candidate deliveries share this check session; select a patch number');
        selected=matches[0];
    }
    if(!selected)throw Error('No matching outstanding failed delivery'+(selector?' for '+selector:'')+'; use patch status to see actions');
    return selected;
}
/** Validate the entire selection before the caller records any acceptance. */
export function ignoredFailures(view:FailureSelection,selector:string):ResolutionResult[]{
    const values=selector.split(',').map(v=>v.trim());
    if(values.length>1&&values.some(v=>!/^[1-9]\d*$/.test(v)))throw Error('Supply comma-separated positive patch numbers');
    const selected=values.map(v=>selectFailure(view,v,true));
    const sessions=new Set<string>();
    for(const i of selected){
        const identity=JSON.stringify([i.session,i.key,i.number]);
        if(sessions.has(identity))throw Error('Duplicate patch #'+i.number);
        sessions.add(identity);
    }
    return selected.map(i=>({targetSession:i.session!,key:i.key!,number:i.number!,task:i.thread,title:i.title,filename:i.filename,attempt:i.attempt,revision:i.revision,copied:false,ignored:true}));
}
