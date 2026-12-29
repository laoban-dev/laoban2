import {batchLabel} from './delivery/verification-batch';
import type {AttentionItem} from './index';
import type {ResolutionLink,TaskPatch} from './task-activity';

import {decideResolution} from './attention-selection';
import type {ResolutionDecision} from './attention-selection';
import {attentionOutcomes,nextActionDecision,unattributed} from './attention-outcomes';
import type {AttentionStage,AttentionOutcomes,NextAction} from './attention-outcomes';
export type {AttentionStage} from './attention-outcomes';
export {canResolve,attentionQueue,nextUnrequestedFailure,investigationMembers,selectFailure,ignoredFailures} from './attention-selection';
export function formatNextAction(action:NextAction):string{
    switch(action.kind){
        case 'verify':return 'laoban check --all'+(action.full?' --build':'');
        case 'inspect-failure':return action.session?'laoban admin log --failure --session '+action.session+' --clip':'laoban patch plan --full';
        case 'ignore-present':return 'task ignore '+action.selector;
        case 'resolve':return 'task resolve'+(action.number===undefined?'':' '+action.number);
        case 'receive':return 'patch receive';
        case 'wait':return 'patch status --full';
        case 'reopen':return action.thread?'task reopen '+action.thread:'task status --all';
        case 'none':return '—';
        case 'return-to-conversation':return 'Return to conversation';
        case 'clean-workspace':return 'git status --short';
        case 'recover-delivery':return 'patch receive';
        case 'replace-invalid':return 'Replace invalid ZIP; patch receive';
        case 'review-match':return action.revision?'git show '+action.revision.slice(0,12):'laoban patch inbox --all';
        case 'inspect-delivery':return 'laoban patch inbox --all';
    }
}
export const nextAction=(i:AttentionItem,decision?:ResolutionDecision,includeResponses=true)=>formatNextAction(nextActionDecision(i,decision,includeResponses));
export const itemTask=(i:AttentionItem)=>unattributed(i)?'Unattributed':i.title??i.thread??'—';
export const statusLabel=(i:AttentionItem)=>i.correction?'correction #'+i.correction.response.number+' integrated — verify scope':
    i.state+(i.investigationResult?.noChange?' — investigated, no change':i.checkedRevision?' — candidate':'');

/** State the receipt blocker using the already acquired admission evidence. */
export function receiptStatus(item:AttentionItem,other:string):string{
    switch(item.state){
        case 'ready':return 'Not received — ready';
        case 'blocked':
            if(item.blocker?.kind==='dirty-workspace')return 'Not received — working tree or index dirty';
            if(item.blocker?.kind==='pending-delivery')return 'Not received — interrupted delivery pending';
            return 'Not received — '+(item.reason??'blocked');
        case 'rebase required':return 'Not received — rebase required';
        case 'closed-thread':return 'Not received — thread closed';
        case 'invalid':return 'Not received — invalid delivery';
        default:return other;
    }
}

export interface AttentionAction {
    filename:string;number?:number|undefined;task:string;taskId?:string|undefined;session?:string|undefined;deliverySession?:string|undefined;status:string;subject?:string|undefined;message?:string|undefined;nextAction:string;resolves:number[];
}
export const actionHeadings:Readonly<Record<AttentionStage,string>>={
    needsResolution:'Needs resolution',resolutionRequested:'Resolution requested (clipboard prepared)',resolutionReceived:'Resolution received',
    incoming:'Incoming',inProgress:'In progress',needsAttention:'Needs attention',ignored:'Ignored'
};
/** Compatibility projection: retain the existing JSON/table fields. */
export function formatAttentionActions(outcomes:AttentionOutcomes,history:readonly TaskPatch[]=[],label:(item:AttentionItem)=>string=statusLabel):Record<AttentionStage,AttentionAction[]>{
    const numbers=new Map(history.map(p=>[p.session,p.number] as const));
    const groups:Record<AttentionStage,AttentionAction[]>={needsResolution:[],resolutionRequested:[],resolutionReceived:[],incoming:[],inProgress:[],needsAttention:[],ignored:[]};
    for(const stage of Object.keys(outcomes) as AttentionStage[])for(const {item:i,action,resolves} of outcomes[stage]){
        groups[stage].push({filename:i.filename,number:i.number,task:itemTask(i),taskId:unattributed(i)?undefined:i.thread,session:i.session,deliverySession:i.deliverySession,subject:i.subject,message:i.message,
            status:label(i)+(i.batch?' ('+batchLabel(i.batch,i.session??'',numbers)+')':''),resolves:[...resolves],nextAction:formatNextAction(action)});
    }
    return groups;
}
export const attentionActions=(items:readonly AttentionItem[],links:readonly ResolutionLink[],history:readonly TaskPatch[]=[],decision=decideResolution({items,links,history}))=>
    formatAttentionActions(attentionOutcomes(items,links,history,decision),history);

export {identifyAttention,resolveAttention} from './attention-identification';
