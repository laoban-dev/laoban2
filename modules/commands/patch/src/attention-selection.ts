import {deliveryArrival,investigationGroupKey,commissionQueue} from './planner/investigation-order';
import type {AttentionItem} from './index';
import {identifyResponseLinks} from './attention-identification';
import type {TaskPatch,ResolutionResult,ResolutionLink} from './task-activity';

export const canResolve=(i:AttentionItem)=>i.correctionNumber===undefined&&!(i.batch&&i.inspectSession)&&!!i.session&&i.number!==undefined&&['rebase required','check failed','check inconclusive'].includes(i.state);
const unrequested=(i:AttentionItem)=>!i.resolution?.copied&&!i.investigation;
const requestSession=(i:AttentionItem)=>i.investigation?.noChange?.requestSession??(i.resolution?.copied?i.resolution.session:undefined);
// Selection uses the already acquired attention view; it does not inspect Git.
interface FailureSelection {
    items:readonly AttentionItem[];
    links?:readonly ResolutionLink[];
    history:readonly (Pick<TaskPatch,'session'>&Partial<Pick<TaskPatch,'started'|'completed'>>)[];
}
function orderedFailures(view:FailureSelection,forIgnore=false):AttentionItem[]{
    const index=new Map(view.history.map((r,i)=>[r.session,i] as const));
    return view.items.filter(i=>(canResolve(i)||forIgnore&&!!i.batch&&!!i.inspectSession&&!!i.session&&i.number!==undefined&&i.state==='check failed')&&!i.resolution?.ignored).sort((x,y)=>(index.get(x.deliverySession??x.session!)??Number.MAX_SAFE_INTEGER)-(index.get(y.deliverySession??y.session!)??Number.MAX_SAFE_INTEGER));
}
/** Prepared handovers and completed investigations are not new requests.
 * Explicit selectors still permit a deliberate replay; neither clears failure. */
function requestOrder(view:FailureSelection):AttentionItem[]{
    const outstanding=orderedFailures(view);
    const history=new Map(view.history.map(r=>[r.session,r]));
    const arrival=(i:AttentionItem)=>{
        const session=i.deliverySession??i.session!,receipt=history.get(session);
        return {session,number:i.number!,started:receipt?.started??null,completed:receipt?.completed??null};
    };
    const scoped=outstanding.filter(i=>investigationKey(i)).sort((a,b)=>deliveryArrival(arrival(a),arrival(b)));
    return [...scoped,...outstanding.filter(i=>!investigationKey(i))];
}
/** Already identified rows are the compatibility projection for rebase and
 * legacy actions too. Selection and display use the same grouped queue. */
export function attentionQueue(view:FailureSelection):AttentionItem[][]{
    const {covered}=identifyResponseLinks(view.items,view.links??[]);
    const ordered=requestOrder(view).filter(i=>!covered.has(i)),rank=new Map(ordered.map((row,i)=>[row,i]));
    return commissionQueue<AttentionItem>({unrequested,conversation:investigationKey,
        compare:(a,b)=>rank.get(a)!-rank.get(b)!})(ordered);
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
    const pending=attentionQueue(view).find(g=>investigationKey(g[0]!)===group)??[];
    const replayed=replay&&requestSession(selected)?requestOrder(view).filter(i=>investigationKey(i)===group&&
        requestSession(i)===requestSession(selected)):[];
    const members=new Set([...pending,...replayed]);
    return [selected,...requestOrder(view).filter(i=>i!==selected&&members.has(i))];
}
export function selectFailure(view:FailureSelection,selector:string|undefined,forIgnore=false){
    const outstanding=orderedFailures(view,forIgnore);
    let selected:AttentionItem|undefined;
    if(selector===undefined)selected=forIgnore?outstanding[0]:nextUnrequestedFailure(view);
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
