import {isIgnored,isRequested,isInvestigated} from './attention-receipts';
import {batchLabel} from './delivery/verification-batch';
import type {AttentionItem} from './index';
import type {ResolutionLink,TaskPatch} from './task-activity';

import {identifyResponseLinks} from './attention-identification';
import {canResolve,attentionQueue,investigationKey} from './attention-selection';
export {canResolve,attentionQueue,nextUnrequestedFailure,investigationMembers,selectFailure,ignoredFailures} from './attention-selection';
export const nextAction=(i:AttentionItem)=>!!i.correction?'laoban check --all --build':i.responses?.some(l=>l.state==='received — new')?'patch receive':
    i.responses?.some(l=>['received — integrating','received — check queued','received — check running','received — check offered'].includes(l.state))?'Wait / check status':i.inspectSession?'laoban log --failure --session '+i.inspectSession+' --clip':isInvestigated(i)?'laoban log --failure --session '+i.session+' --clip':canResolve(i)?'task resolve '+i.number:i.state==='ready'||i.state==='rebase required'?'patch receive':
    ['check required','check inconclusive','check pending'].includes(i.state)?'laoban check --all':
    i.state.startsWith('check ')||i.state==='integrating'||i.state==='rebase handover'?'Wait / check status':
    i.state==='closed-thread'?'Reopen task':i.state.startsWith('interrupted')?'patch receive':i.reason??'Inspect';
export const itemTask=(i:AttentionItem)=>i.inspectSession&&i.filename==='laoban check'?'Unattributed':i.title??i.thread??'—';

const active=(i:AttentionItem)=>['integrating','rebase handover','check queued','check running','check offered','check failed — handover'].includes(i.state);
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
    const {linked,covered}=identifyResponseLinks(items,links);
    // Keep individual delivery rows, but give the candidates of a single
    // conversation/observation the same actionable handover command.
    const selectable={items,links,history};
    const handovers=new Map<AttentionItem,number>();
    for(const group of attentionQueue(selectable))for(const i of group)
        if(investigationKey(i))handovers.set(i,group[0]!.number!);
    for(const i of items){
        const ignored=isIgnored(i);
        if(!ignored&&covered.has(i))continue;
        const resolves=[...new Set(linked.filter(x=>x.response===i).map(x=>x.link.target.number))];
        const stage:AttentionStage=ignored?'ignored':active(i)?'inProgress':canResolve(i)?
            isRequested(i)?'resolutionRequested':i.inspectSession||isInvestigated(i)?'needsAttention':'needsResolution':
            resolves.length||!!i.correction?'resolutionReceived':i.state==='ready'?'incoming':'needsAttention';
        actions[stage].push({filename:i.filename,number:i.number,task:itemTask(i),taskId:i.inspectSession&&i.filename==='laoban check'?undefined:i.thread,session:i.session,deliverySession:i.deliverySession,subject:i.subject,message:i.message,status:(i.correction?'correction #'+i.correction.response.number+' integrated — verify scope':i.state+(i.investigationResult?.noChange?' — investigated, no change':i.checkedRevision?' — candidate':''))+(i.batch?' ('+batchLabel(i.batch,i.session??'',numbers)+')':''),resolves,
            nextAction:ignored?'—':stage==='resolutionRequested'?'Return to conversation':stage==='needsResolution'&&handovers.has(i)?'task resolve '+handovers.get(i):nextAction({...i,responses:undefined})});
    }
    return actions;
}


export {identifyAttention,resolveAttention} from './attention-identification';
