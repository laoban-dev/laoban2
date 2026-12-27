import {batchLabel} from './delivery/verification-batch';
import type {AttentionItem} from './index';
import type {ResolutionLink,TaskPatch} from './task-activity';

export const canResolve=(i:AttentionItem)=>i.correctionNumber===undefined&&!!i.session&&i.number!==undefined&&['rebase required','check failed','check inconclusive'].includes(i.state);
export const nextAction=(i:AttentionItem)=>i.correctionNumber!==undefined?'laoban check --all --build':i.responses?.some(l=>l.state==='received — new')?'patch receive':
    i.responses?.some(l=>['received — integrating','received — check queued','received — check running','received — check offered'].includes(l.state))?'Wait / check status':i.inspectSession?'laoban log --failure --session '+i.inspectSession+' --clip':canResolve(i)?'task resolve '+i.number:i.state==='ready'||i.state==='rebase required'?'patch receive':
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
const sameTarget=(i:AttentionItem,l:ResolutionLink)=>i.session===l.target.session&&i.key===l.target.key&&i.number===l.target.number;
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
    for(const i of items){
        const ignored=!!i.resolution?.ignored;
        if(!ignored&&covered.has(i))continue;
        const resolves=[...new Set(linked.filter(x=>x.response===i).map(x=>x.link.target.number))];
        const stage:AttentionStage=ignored?'ignored':active(i)?'inProgress':canResolve(i)?
            i.resolution?.copied?'resolutionRequested':i.inspectSession?'needsAttention':'needsResolution':
            resolves.length||i.correctionNumber!==undefined?'resolutionReceived':i.state==='ready'?'incoming':'needsAttention';
        actions[stage].push({filename:i.filename,number:i.number,task:itemTask(i),taskId:i.inspectSession&&i.filename==='laoban check'?undefined:i.thread,session:i.session,deliverySession:i.deliverySession,subject:i.subject,message:i.message,status:(i.correctionNumber!==undefined?'correction #'+i.correctionNumber+' integrated — verify scope':i.state+(i.checkedRevision?' — candidate':''))+(i.batch?' ('+batchLabel(i.batch,i.session??'',numbers)+')':''),resolves,
            nextAction:ignored?'—':stage==='resolutionRequested'?'Return to conversation':nextAction({...i,responses:undefined})});
    }
    return actions;
}
