import {isIgnored,isRequested,isInvestigated,isUnrequested} from './attention-receipts';
import {canResolve,canCommissionShared,canIgnorePresent,decideResolution,handoverFor,selectFailure} from './attention-selection';
import type {ResolutionDecision} from './attention-selection';
import {attemptSelector} from './inbox/present-acceptance';
import {attentionKey} from './attention-identity';
import {currentFailureScope} from './planner/current-failure';
import type {AttentionItem} from './index';
import type {ResolutionLink,TaskPatch} from './task-activity';

export type AttentionStage='needsResolution'|'resolutionRequested'|'resolutionReceived'|'incoming'|'inProgress'|'needsAttention'|'ignored';
export type NextAction=
    | {kind:'verify';full:boolean}
    | {kind:'inspect-failure';session:string|undefined}
    | {kind:'resolve';number:number|undefined}
    | {kind:'ignore-present';selector:string}
    | {kind:'receive'|'wait'|'none'|'return-to-conversation'}
    | {kind:'reopen';thread:string|undefined}
    | {kind:'clean-workspace';changes:readonly string[]}
    | {kind:'recover-delivery'|'replace-invalid'|'inspect-delivery'}
    | {kind:'review-match';revision:string|undefined};

export const active=(i:AttentionItem)=>['integrating','rebase handover','check queued','check running','check offered','check failed — handover'].includes(i.state);
export const unattributed=(i:AttentionItem)=>!!i.inspectSession&&i.filename==='laoban check';
export function nextActionDecision(i:AttentionItem,decision?:ResolutionDecision,includeResponses=true):NextAction{
    if(i.blocker?.kind==='dirty-workspace')return {kind:'clean-workspace',changes:i.blocker.changes};
    if(i.blocker?.kind==='pending-delivery'||i.state.startsWith('interrupted'))return {kind:'recover-delivery'};
    if(i.state==='invalid')return {kind:'replace-invalid'};
    if(i.state==='likely-applied'||i.state==='present'&&!i.manifest)return {kind:'review-match',revision:i.matchedRevision};
    if(canIgnorePresent(i))return {kind:'ignore-present',selector:i.number===undefined||decision&&decision.ignorable.filter(row=>row.number===i.number).length>1?attemptSelector(i.manifest!):String(i.number)};
    if(i.correction)return {kind:'verify',full:true};
    if(includeResponses&&i.responses?.some(l=>l.state==='received — new'))return {kind:'receive'};
    if(includeResponses&&i.responses?.some(l=>['received — integrating','received — check queued','received — check running','received — check offered'].includes(l.state)))return {kind:'wait'};
    if(i.inspectSession&&!canCommissionShared(i)||isInvestigated(i))return {kind:'inspect-failure',session:i.inspectSession??i.session};
    if(canResolve(i))return decision&&isUnrequested(i)&&!handoverFor(decision,i)?
        {kind:'inspect-failure',session:i.session}:{kind:'resolve',number:(decision?handoverFor(decision,i)?.number:undefined)??i.number};
    if(i.state==='ready'||i.state==='rebase required')return {kind:'receive'};
    if(['check required','check inconclusive','check pending','check deferred'].includes(i.state))return {kind:'verify',full:false};
    if(i.state.startsWith('check ')||i.state==='integrating'||i.state==='rebase handover')return {kind:'wait'};
    if(i.state==='closed-thread')return {kind:'reopen',thread:i.thread};
    return {kind:'inspect-delivery'};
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
            isRequested(item)?'resolutionRequested':item.inspectSession&&!canCommissionShared(item)||isInvestigated(item)||!handoverFor(decision,item)?'needsAttention':'needsResolution':
            resolves.length||!!item.correction?'resolutionReceived':item.state==='ready'?'incoming':'needsAttention';
        const action:NextAction=ignored?{kind:'none'}:stage==='resolutionRequested'?{kind:'return-to-conversation'}:nextActionDecision(item,decision,false);
        groups[stage].push({item,stage,action,resolves});
    }
    return groups;
}

export type ResolutionAction={kind:'handover';item:AttentionItem}|{kind:'guide';outcome:AttentionOutcome}|{kind:'none'};
type ResolutionView=Parameters<typeof selectFailure>[0]&{check?:string;session?:string|undefined};
const guide=(outcome:AttentionOutcome):ResolutionAction=>({kind:'guide',outcome});
const handover=(item:AttentionItem):ResolutionAction=>({kind:'handover',item});

/** Prioritise corrections for the current failed scope, not merely the most
 * recent receipt. Preserve the planner's ordering within each priority. */
function automaticAction(view:ResolutionView,decision:ResolutionDecision,outcomes:AttentionOutcomes,guidance:readonly AttentionOutcome[]):ResolutionAction{
    const {item:current,reference}=currentFailureScope(view.plan,view.check==='failed'?view.session:undefined);
    const responses=new Set(decision.responses.linked.filter(l=>l.target?current(l.target):reference(l.link.target)).map(l=>attentionKey(l.response)));
    const ready=guidance.find(o=>responses.has(attentionKey(o.item))&&o.action.kind==='receive');
    if(ready)return guide(ready);
    const queued=decision.queue.map(group=>group[0]!);
    const correction=guidance.find(o=>responses.has(attentionKey(o.item))&&o.action.kind!=='verify');
    if(correction)return guide(correction);
    const candidate=decision.queue.find(group=>group.some(i=>current(i)||responses.has(attentionKey(i))))?.[0];
    if(candidate)return handover(candidate);
    const rebase=queued.find(i=>i.state==='rebase required');
    if(rebase)return handover(rebase);
    const investigation=guidance.find(o=>current(o.item)&&o.action.kind==='inspect-failure');
    if(investigation)return guide(investigation);
    if(queued[0])return handover(queued[0]);
    const next=guidance.find(o=>o.action.kind==='ignore-present'||o.action.kind==='clean-workspace'||o.action.kind==='recover-delivery')??
        outcomes.resolutionReceived.find(o=>o.action.kind==='receive')??
        guidance.find(o=>o.action.kind==='verify')??guidance.find(o=>o.action.kind!=='wait')??guidance[0];
    // A known failing HEAD is not made green by re-running an older pending
    // check. If the current investigation is commissioned, show its state.
    if(next?.action.kind==='verify'){
        const awaiting=[...outcomes.resolutionRequested,...outcomes.needsAttention].find(o=>current(o.item));
        if(awaiting)return guide(awaiting);
        if(view.check==='failed'||view.plan?.headVerification==='failed')return {kind:'none'};
    }
    return next?guide(next):{kind:'none'};
}

/** Explicit selections still support deliberate replay; automatic resolution
 * and status consume exactly the same recommendation. */
export function resolutionAction(view:ResolutionView,decision:ResolutionDecision,selector?:string):ResolutionAction{
    const outcomes=attentionOutcomes(view.items,view.links??[],[],decision);
    const guidance=[...outcomes.needsAttention,...outcomes.resolutionReceived,...outcomes.incoming,...outcomes.inProgress]
        .filter(o=>!isInvestigated(o.item));
    if(selector!==undefined){
        const matches=guidance.filter(({item:i})=>String(i.number)===selector||i.session===selector||
            !!i.manifest&&attemptSelector(i.manifest)===selector);
        if(matches.length>1)throw Error('Several outstanding deliveries match '+selector+'; select an exact attempt or session');
        // Explicit replay of an actual failed check/rebase remains available.
        if(decision.selectable.some(i=>String(i.number)===selector||i.session===selector)||/^-[1-9]\d*$/.test(selector))
            return {kind:'handover',item:selectFailure(view,selector)};
        if(matches[0])return {kind:'guide',outcome:matches[0]};
        return {kind:'handover',item:selectFailure(view,selector)};
    }
    return automaticAction(view,decision,outcomes,guidance);
}
