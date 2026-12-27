import {deliveryArrival,investigationGroupKey} from './planner/investigation-order';
import {batchLabel} from './delivery/verification-batch';
import type {AttentionItem} from './index';
import {pendingCorrections} from './planner/corrections';
import type {ResolutionPlan} from './planner/resolution-planner';
import type {ResolutionLink,TaskPatch,ResolutionResult,ResolutionActivity} from './task-activity';

export const canResolve=(i:AttentionItem)=>i.correctionNumber===undefined&&!(i.batch&&i.inspectSession)&&!!i.session&&i.number!==undefined&&['rebase required','check failed','check inconclusive'].includes(i.state);
const unrequested=(i:AttentionItem)=>!i.resolution?.copied&&!i.investigation;
const requestSession=(i:AttentionItem)=>i.investigation?.noChange?.requestSession??(i.resolution?.copied?i.resolution.session:undefined);
export const nextAction=(i:AttentionItem)=>i.correctionNumber!==undefined?'laoban check --all --build':i.responses?.some(l=>l.state==='received — new')?'patch receive':
    i.responses?.some(l=>['received — integrating','received — check queued','received — check running','received — check offered'].includes(l.state))?'Wait / check status':i.inspectSession?'laoban log --failure --session '+i.inspectSession+' --clip':i.investigation?'laoban log --failure --session '+i.session+' --clip':canResolve(i)?'task resolve '+i.number:i.state==='ready'||i.state==='rebase required'?'patch receive':
    ['check required','check inconclusive','check pending'].includes(i.state)?'laoban check --all':
    i.state.startsWith('check ')||i.state==='integrating'||i.state==='rebase handover'?'Wait / check status':
    i.state==='closed-thread'?'Reopen task':i.state.startsWith('interrupted')?'patch receive':i.reason??'Inspect';
export const itemTask=(i:AttentionItem)=>i.inspectSession&&i.filename==='laoban check'?'Unattributed':i.title??i.thread??'—';

const active=(i:AttentionItem)=>['integrating','rebase handover','check queued','check running','check offered','check failed — handover'].includes(i.state);
const sameResponse=(i:AttentionItem,l:ResolutionLink)=>{
    const r=l.response,m=r.manifest;
    return i.thread===m.thread.id&&i.change===m.change.id&&i.attempt===m.change.attempt&&
        (r.session?i.session===r.session||!!r.revision&&i.revision===r.revision:!i.session&&i.filename===r.filename);
};
const sameTarget=(i:AttentionItem,l:ResolutionLink)=>i.session===l.target.session&&i.key===l.target.key&&i.number===l.target.number&&(!i.responses||i.responses.includes(l));
export type AttentionStage='needsResolution'|'resolutionRequested'|'resolutionReceived'|'incoming'|'inProgress'|'needsAttention'|'ignored';
export interface AttentionAction {
    filename:string;number?:number|undefined;task:string;taskId?:string|undefined;session?:string|undefined;deliverySession?:string|undefined;status:string;subject?:string|undefined;message?:string|undefined;nextAction:string;resolves:number[];
}
export const actionHeadings:Readonly<Record<AttentionStage,string>>={
    needsResolution:'Needs resolution',resolutionRequested:'Resolution requested (clipboard prepared)',resolutionReceived:'Resolution received',
    incoming:'Incoming',inProgress:'In progress',needsAttention:'Needs attention',ignored:'Ignored'
};
/** Presentation only. Keep original failures in the evidence until actually
 * verified. Fold them into the actionable response, not a separate duplicate. */
export function attentionActions(items:readonly AttentionItem[],links:readonly ResolutionLink[],history:readonly TaskPatch[]=[]):Record<AttentionStage,AttentionAction[]>{
    const actions:Record<AttentionStage,AttentionAction[]>={needsResolution:[],resolutionRequested:[],resolutionReceived:[],incoming:[],inProgress:[],needsAttention:[],ignored:[]};
    const numbers=new Map(history.map(p=>[p.session,p.number] as const));
    const linked=links.flatMap(l=>{
        if(!l.state.startsWith('received — '))return [];
        const response=items.find(i=>sameResponse(i,l)&&!i.resolution?.ignored);
        return response?[{link:l,response,target:items.find(i=>sameTarget(i,l))}]:[];
    });
    const covered=new Set(linked.flatMap(({response,target})=>target&&target!==response?[target]:[]));
    // Keep individual delivery rows, but give the candidates of a single
    // conversation/observation the same actionable handover command.
    const selectable={items:items.filter(i=>!covered.has(i)),history};
    const handovers=new Map<AttentionItem,number>(),anchors=new Map<string,number>();
    for(const i of requestOrder(selectable).filter(unrequested)){
        const group=investigationKey(i);
        if(!group)continue;
        const number=anchors.get(group)??i.number!;
        anchors.set(group,number);handovers.set(i,number);
    }
    for(const i of items){
        const ignored=!!i.resolution?.ignored;
        if(!ignored&&covered.has(i))continue;
        const resolves=[...new Set(linked.filter(x=>x.response===i).map(x=>x.link.target.number))];
        const stage:AttentionStage=ignored?'ignored':active(i)?'inProgress':canResolve(i)?
            i.resolution?.copied?'resolutionRequested':i.inspectSession||i.investigation?'needsAttention':'needsResolution':
            resolves.length||i.correctionNumber!==undefined?'resolutionReceived':i.state==='ready'?'incoming':'needsAttention';
        actions[stage].push({filename:i.filename,number:i.number,task:itemTask(i),taskId:i.inspectSession&&i.filename==='laoban check'?undefined:i.thread,session:i.session,deliverySession:i.deliverySession,subject:i.subject,message:i.message,status:(i.correctionNumber!==undefined?'correction #'+i.correctionNumber+' integrated — verify scope':i.state+(i.investigation?' — investigated, no change':i.checkedRevision?' — candidate':''))+(i.batch?' ('+batchLabel(i.batch,i.session??'',numbers)+')':''),resolves,
            nextAction:ignored?'—':stage==='resolutionRequested'?'Return to conversation':stage==='needsResolution'&&handovers.has(i)?'task resolve '+handovers.get(i):nextAction({...i,responses:undefined})});
    }
    return actions;
}


// Selection uses the already acquired attention view; it does not inspect Git.
interface FailureSelection {
    items:readonly AttentionItem[];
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
export function nextUnrequestedFailure(view:FailureSelection):AttentionItem|undefined{
    return requestOrder(view).find(unrequested);
}
/** Commission the same conversation once for a scoped observation. Rebase
 * attempts and unscoped legacy failures still need individual handovers. */
function investigationKey(i:AttentionItem):string|undefined{
    return i.state==='check failed'&&i.thread&&i.checkedRevision&&i.failureIds?.length?
        investigationGroupKey(i.thread,i.session!,i.checkedRevision):undefined;
}
export function investigationMembers(view:FailureSelection,selected:AttentionItem,replay:boolean):AttentionItem[]{
    const group=investigationKey(selected);
    if(!group)return [selected];
    return [selected,...requestOrder(view).filter(i=>i!==selected&&investigationKey(i)===group&&
        (unrequested(i)||replay&&!!requestSession(selected)&&requestSession(i)===requestSession(selected)))];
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


// Enrich freshly projected items from exact recorded identities. Never use
// acceptance of a prior attempt or check as acceptance of a new observation.
export function identifyAttention(items:readonly AttentionItem[],history:readonly TaskPatch[],resolutions:readonly ResolutionActivity[]){
    for(const i of items){
        const key=i.thread&&i.change?i.thread+'/'+i.change:undefined;
        const row=i.inspectSession&&!i.thread?undefined:history.find(r=>r.session===(i.deliverySession??i.session))??history.find(r=>key&&r.key===key)??history.find(r=>i.revision&&r.revision===i.revision);
        if(row){
            i.number=row.number;i.key=row.key;if(!i.checkedRevision)i.batch??=row.batch;
            const delivery=row.manifest?row:history.find(p=>p.manifest&&p.key===row.key&&p.revision===row.revision)??row;
            i.deliverySession??=delivery.session;
            if(i.filename==='laoban check'&&!i.inspectSession)i.filename=delivery.filename;
        }
        // A request is specific to a failed attempt/check session. A replacement
        // or a later failed check is new evidence and must demand attention again.
        const matches=resolutions.filter(r=>r.targetSession===i.session&&r.key===i.key&&r.number===i.number);
        const checkedRevision=i.checkedRevision??i.revision;
        const requests=matches.filter(r=>r.copied&&(!r.checkedRevision||r.checkedRevision===checkedRevision)&&
            (!i.failureIds?.length||!r.failureIds||i.failureIds.every(id=>r.failureIds!.includes(id))));
        const request=requests[0];
        // A duplicate handover of unchanged evidence cannot undo a completed
        // investigation. A different check, source or expanded scope can.
        i.investigation=request?.sourceRevision&&checkedRevision&&i.failureIds?.length?
            matches.find(r=>r.noChange&&r.checkedRevision===checkedRevision&&r.sourceRevision===request.sourceRevision&&
                !!r.failureIds&&i.failureIds!.every(id=>r.failureIds!.includes(id))&&requests.some(q=>q.session===r.noChange!.requestSession&&
                    q.checkedRevision===checkedRevision&&q.sourceRevision===r.sourceRevision&&!!q.failureIds)):undefined;
        i.resolution=matches.find(r=>r.ignored)??(i.investigation?undefined:request??matches.find(r=>!r.copied&&!r.noChange));
    }
}
/** Apply verified links without hiding failures merely because a response
 * exists. The planner owns proof; this is the shared attention projection. */
export function resolveAttention(items:readonly AttentionItem[],history:readonly TaskPatch[],rawLinks:readonly ResolutionLink[],plan:ResolutionPlan|undefined):{links:ResolutionLink[];outstanding:AttentionItem[]}{
    const links=rawLinks.map(l=>{
        const correction=plan?.corrections.find(c=>c.target.session===l.target.session&&c.target.key===l.target.key&&
            c.target.number===l.target.number&&c.response.session===l.response.session);
        return correction?.proof?{...l,state:'verified',proof:correction.proof}:correction&&l.state==='verified'?{...l,state:'received — verification inconclusive'}:l;
    });
    for(const i of items){
        const corrections=plan?.corrections.filter(c=>c.target.session===i.session&&c.target.key===i.key&&c.target.number===i.number)??[];
        // An integrated answer must not hide another open scope of the same
        // delivery/session. The planner has already removed answered identities.
        const openScope=!!i.failureIds?.length&&corrections.length>0;
        const pending=pendingCorrections(corrections)[0];
        i.responses=links.filter(l=>l.target.session===i.session&&l.target.key===i.key&&
            (!openScope||!corrections.some(c=>c.response.session===l.response.session))&&
            (!pending||l.state!=='verified'));
        if(!openScope&&(pending??corrections[0]))i.correctionNumber=(pending??corrections[0])!.response.number;
    }
    // Only explicit, verified corrective deliveries close historical failures.
    // A received or failed correction must never conceal an unresolved conflict.
    const order=new Map(history.map((p,index)=>[p.session,index] as const));
    const rank=(i:AttentionItem)=>order.get(i.deliverySession??i.session??'')??Number.MAX_SAFE_INTEGER;
    const outstanding=items.filter(i=>!i.responses?.some(l=>l.state==='verified')).sort((a,b)=>rank(a)-rank(b));
    return {links,outstanding};
}
