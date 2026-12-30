import type {ExecutionContext} from '@laoban/observability';
import type {AttentionView,PatchServices} from './index';
import type {Scope} from './project-scope';
import type {ThreadView} from './threads/registry';
import type {TaskIdentity} from './task-init';
import {loadTaskInit,taskHandover} from './task-init';
import {onboardingPrompt} from './onboard-prompt';
import {onboardTitle} from './onboard-model';
import {onboardingReference} from './onboard-access';
import {changeThread} from './threads/lifecycle';
import {attentionActions,actionHeadings} from './attention-actions';
import type {AttentionStage} from './attention-actions';
import {decideResolution} from './attention-selection';

export type TaskHandoverAction='start'|'restart';
export interface PreparedTaskHandover {readonly archive:string;readonly prompt:string}

/** IDs are exact; titles are literal and case-insensitive, never regexes. */
export function restartThread(threads:readonly ThreadView[],selector:string):ThreadView{
    const exact=threads.find(t=>t.id===selector);
    const matches=exact?[exact]:threads.filter(t=>t.title.toLowerCase()===selector.toLowerCase());
    if(matches.length>1)throw Error('Ambiguous task title: '+selector+'; use one of these thread IDs: '+matches.map(t=>t.id).join(', '));
    const thread=matches[0];
    if(!thread)throw Error('Unknown development thread: '+selector+'; use task start to create a new task');
    if(thread.state==='closed')throw Error('Development thread is closed: '+thread.id+'; use laoban patch thread reopen '+thread.id+' first');
    return thread;
}

export function duplicateTaskMessage(thread:ThreadView):string{
    return 'Thread already exists: '+thread.id+' ('+thread.title+')\n'+
        'To continue in a new AI conversation: laoban task restart '+thread.id+'\n'+
        'To create an unrelated task, choose a distinct --id.';
}

/** Reuse the current attention projection. Historical outcomes are evidence,
 * not decisions about whether a failure is still outstanding. */
export function restartContext(view:Pick<AttentionView,'history'|'items'|'links'|'resolutions'|'threadDeliveries'|'revision'|'check'|'dirty'> & Partial<Pick<AttentionView,'plan'>>,thread:ThreadView):string{
    const history=view.history.filter(p=>p.key.startsWith(thread.id+'/')).slice(0,10);
    const lines=['## Restart of an existing development task',
        'This is a new AI conversation for the same development thread. Preserve previous work and use the existing thread ID.',
        'The previous conversation is not available. Use the current source and recorded evidence; do not assume its unfinished intentions.',
        'Observed HEAD: '+view.revision+' — '+view.check+(view.dirty?' (working tree dirty)':''),
        '', '### Recent recorded delivery history (up to 10; historical outcomes)'];
    for(const p of history)lines.push('- #'+p.number+' '+p.key+' (attempt '+(p.manifest?.change.attempt??'unknown')+') — '+p.state+
        ' — '+p.filename+' — session '+p.session+(p.revision?' — revision '+p.revision:'')+(p.message||p.subject?'\n  '+(p.message??p.subject):''));
    if(!history.length){
        const last=view.threadDeliveries.get(thread.id);
        lines.push('No retained delivery sessions for this task.');
        if(thread.revision)lines.push('Last integrated thread revision: '+thread.revision+(thread.check?' — recorded check '+thread.check.state:''));
        if(last)lines.push('Last recorded delivery: '+last.filename+' — '+last.message);
    }
    lines.push('', '### Current outstanding work for this task');
    let count=0;
    // Project this task before folding response rows, so a response from a
    // different thread cannot hide this task's outstanding target.
    const items=view.items.filter(i=>i.thread===thread.id);
    const decision=decideResolution({items,links:view.links,history:view.history,plan:view.plan});
    const actions=attentionActions(items,view.links,view.history,decision);
    for(const [stage,rows] of Object.entries(actions) as [AttentionStage,typeof actions[AttentionStage]][]){
        if(stage==='ignored')continue;
        for(const row of rows.filter(r=>r.taskId===thread.id)){
            count++;
            const next=stage==='resolutionRequested'?'Prior handover prepared; obtain the exact failure handover with task resolve when needed.':row.nextAction;
            lines.push('- '+actionHeadings[stage]+': '+(row.number===undefined?'':'#'+row.number+' ')+row.filename+' — '+row.status+
                (row.session?' — session '+row.session:'')+(row.deliverySession&&row.deliverySession!==row.session?' — delivery session '+row.deliverySession:'')+
                (row.resolves.length?' — responds to '+row.resolves.map(n=>'#'+n).join(', '):'')+' — '+next);
        }
    }
    if(!count)lines.push('No outstanding actions identified for this task.');
    const resolutions=view.resolutions.filter(r=>r.task===thread.id).slice(0,10);
    if(resolutions.length){
        lines.push('', '### Recent resolution activity (historical)');
        for(const r of resolutions)lines.push('- #'+r.number+' — '+r.key+' — '+(r.noChange?'no change: '+r.noChange.reason:r.ignored?'ignored':r.copied?'handover prepared':'requested; clipboard not confirmed')+
            ' — session '+r.session+' — target '+r.targetSession);
    }
    lines.push('', 'For a specific failed delivery use the existing task resolve handover for exact resolution references; this restart is not itself a resolution request.');
    return lines.join('\n');
}

export async function prepareTaskHandover(s:PatchServices,context:ExecutionContext,q:Scope,task:TaskIdentity,action:TaskHandoverAction,extra?:string):Promise<PreparedTaskHandover>{
    const a=s.patchAccess;
    return s.recordTaskHandover(q.root,task,action,context.clock.currentTime,async()=>{
        const init=await loadTaskInit(s.configFiles,q.root,s.formats);
        const onboarding=task.title===onboardTitle&&/^onboarding-[a-f0-9]{12}$/.test(task.id);
        const guidance=onboarding?[onboardingPrompt,extra].filter(Boolean).join('\n\n'):extra;
        const {prompt,handover}=await taskHandover(s.configFiles,q.root,init,task,guidance);
        // Source capture stays outside the registry transaction lock.
        if(action==='restart'&&await a.head(q.root)!==q.head)throw Error('HEAD changed while preparing the handover; retry task restart');
        const reference=onboarding&&s.onboard?await onboardingReference(s.onboard):[];
        const archive=await s.rebaseArchive(context,q.root,{...handover,members:[...handover.members,...reference]});
        if(action==='start')await a.lock(q.root,()=>changeThread(a,q.root,s.output,task.id,'start',task.title,q.gitDirectory),q.gitDirectory);
        else if(await a.head(q.root)!==q.head)throw Error('HEAD changed while preparing the handover; retry task restart');
        return {archive,prompt};
    });
}

/** The archive and clipboard carry the same AI instructions; stdout guides the developer. */
export async function presentTaskHandover(s:PatchServices,prepared:PreparedTaskHandover,action:TaskHandoverAction,title:string,id:string):Promise<void>{
    const restarting=action==='restart';
    s.output((restarting?'Restarted task: ':'Task: ')+title+' ('+id+')\n'+
        (restarting?'Restart ZIP: ':'Starter ZIP: ')+prepared.archive+'\n\n');
    try{
        if(!s.copyToClipboard)throw Error('Clipboard unavailable');
        await s.copyToClipboard(prepared.prompt);
        s.output('AI prompt copied to clipboard.\n');
    }catch(error){
        s.output('Could not copy the AI prompt: '+(error instanceof Error?error.message:String(error))+
            '\nCopy the prompt below manually (also in .laoban/handover/FOR_AI.md inside the ZIP).\n');
        s.output('\n'+prepared.prompt+'\n');
    }
    s.output('1. Open a new AI conversation and paste the prompt.\n'+
        '2. Attach the ZIP above without extracting it.\n'+
        '3. '+(restarting?'Describe what you want to do next.':'Describe the change you want to make.')+'\n');
}
