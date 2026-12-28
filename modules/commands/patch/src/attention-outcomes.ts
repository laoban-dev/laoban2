import {isIgnored,isRequested,isInvestigated,isUnrequested} from './attention-receipts';
import {canResolve,decideResolution,handoverFor} from './attention-selection';
import type {ResolutionDecision} from './attention-selection';
import {attentionKey} from './attention-identity';
import type {AttentionItem} from './index';
import type {ResolutionLink,TaskPatch} from './task-activity';

export type AttentionStage='needsResolution'|'resolutionRequested'|'resolutionReceived'|'incoming'|'inProgress'|'needsAttention'|'ignored';
export type NextAction=
    | {kind:'verify';full:boolean}
    | {kind:'inspect-failure';session:string|undefined}
    | {kind:'resolve';number:number|undefined}
    | {kind:'receive'|'wait'|'reopen'|'none'|'return-to-conversation'}
    | {kind:'inspect';reason:string|undefined};

export const active=(i:AttentionItem)=>['integrating','rebase handover','check queued','check running','check offered','check failed — handover'].includes(i.state);
export const unattributed=(i:AttentionItem)=>!!i.inspectSession&&i.filename==='laoban check';
export function nextActionDecision(i:AttentionItem,decision?:ResolutionDecision,includeResponses=true):NextAction{
    if(i.correction)return {kind:'verify',full:true};
    if(includeResponses&&i.responses?.some(l=>l.state==='received — new'))return {kind:'receive'};
    if(includeResponses&&i.responses?.some(l=>['received — integrating','received — check queued','received — check running','received — check offered'].includes(l.state)))return {kind:'wait'};
    if(i.inspectSession||isInvestigated(i))return {kind:'inspect-failure',session:i.inspectSession??i.session};
    if(canResolve(i))return decision&&isUnrequested(i)&&!handoverFor(decision,i)?
        {kind:'inspect-failure',session:i.session}:{kind:'resolve',number:(decision?handoverFor(decision,i)?.number:undefined)??i.number};
    if(i.state==='ready'||i.state==='rebase required')return {kind:'receive'};
    if(['check required','check inconclusive','check pending'].includes(i.state))return {kind:'verify',full:false};
    if(i.state.startsWith('check ')||i.state==='integrating'||i.state==='rebase handover')return {kind:'wait'};
    if(i.state==='closed-thread')return {kind:'reopen'};
    if(i.state.startsWith('interrupted'))return {kind:'receive'};
    return {kind:'inspect',reason:i.reason};
}

export interface AttentionOutcome {
    readonly item:AttentionItem;
    readonly stage:AttentionStage;
    readonly action:NextAction;
    readonly resolves:readonly number[];
}
export type AttentionOutcomes=Record<AttentionStage,AttentionOutcome[]>;

/** Decide once from the identified rows and authoritative resolution decision.
 * Neither status labels nor formatted commands are inputs to these rules. */
export function attentionOutcomes(items:readonly AttentionItem[],links:readonly ResolutionLink[],history:readonly TaskPatch[]=[],decision=decideResolution({items,links,history})):AttentionOutcomes{
    const groups:AttentionOutcomes={needsResolution:[],resolutionRequested:[],resolutionReceived:[],incoming:[],inProgress:[],needsAttention:[],ignored:[]};
    const {linked,coveredKeys}=decision.responses;
    for(const item of items){
        const ignored=isIgnored(item);
        if(!ignored&&coveredKeys.has(attentionKey(item)))continue;
        const resolves=[...new Set(linked.filter(x=>attentionKey(x.response)===attentionKey(item)).map(x=>x.link.target.number))];
        const stage:AttentionStage=ignored?'ignored':active(item)?'inProgress':canResolve(item)?
            isRequested(item)?'resolutionRequested':item.inspectSession||isInvestigated(item)||!handoverFor(decision,item)?'needsAttention':'needsResolution':
            resolves.length||!!item.correction?'resolutionReceived':item.state==='ready'?'incoming':'needsAttention';
        const action:NextAction=ignored?{kind:'none'}:stage==='resolutionRequested'?{kind:'return-to-conversation'}:nextActionDecision(item,decision,false);
        groups[stage].push({item,stage,action,resolves});
    }
    return groups;
}
