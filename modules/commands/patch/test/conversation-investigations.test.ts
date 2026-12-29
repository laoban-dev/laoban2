import {projectPlan} from '../src/planner/plan-outcomes';
import {attentionOutcomes} from '../src/attention-outcomes';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defaultExecutionContext} from '@laoban/observability';
import type {Evidence} from '@laoban/module-discovery';
import type {AttentionItem,DeliveryHistoryRecord,PatchServices} from '../src';
import type {TaskPatch,ResolutionResult,ResolutionActivity} from '../src/task-activity';
import {resolutionActivities} from '../src/task-activity';
import {identifyAttention,investigationMembers,attentionActions,nextUnrequestedFailure} from '../src/attention-actions';
import {decideResolution,operationalPlan,resolutionQueue} from '../src/attention-selection';
import {formatResolutionPlan} from '../src/planner/format-plan';
import {resolveTask} from '../src/task-resolution';
import {noChangeResult} from '../src/planner/resolution-handover';
import {normalisePlannerEvidence} from '../src/evidence/adapter';
import {planResolution} from '../src/planner/resolution-planner';
import {checkAttention} from '../src/planner/check-attention';
import {parseManifest,commitMessage} from '../src';
import type {CheckFact,IntegrationFact,PlannerEvidence,VerificationFact} from '../src/evidence/contract';
import type {RevisionHistory} from '../src/planner/history';
import type {Scope} from '../src/project-scope';

const sha=(n:number)=>n.toString(16).padStart(40,'0');
const known=<T>(value:T):Evidence<T>=>({kind:'known',value});
const session=(n:number)=>'2026-12-27-'+n+'-patch-receive';
const checkSession=session(55);
const task={id:'tasks-and-patchs',title:'Tasks and Patchs'},other={id:'speeding-up-test',title:'Speeding up test'};
const integration=(number:number,revision:number,affected:string[],thread=task):IntegrationFact=>({
    key:thread.id+'/change-'+number,task:thread,number,session:session(number),attempt:1,revision:sha(revision),parent:sha(revision-1),
    paths:known([]),affected:known(affected)
});
const integrations=[integration(196,12,['A']),integration(197,13,['A','C'],other),integration(198,14,['B'])];
const report=(module:string,failed:boolean):CheckFact=>({check:'test:2',module,outcome:failed?'failed':'passed',
    failures:known(failed?[{id:module,check:'test:2',module,stable:true,label:module+'.test.ts'}]:[])});
const check=(revision:number,failed:boolean):VerificationFact=>({revision:sha(revision),session:failed?checkSession:session(54),
    completed:failed?'2026-12-27T10:01:00Z':'2026-12-27T10:00:00Z',outcome:failed?'failed':'passed',
    wholeProject:true,checks:known(['A','B','C'].map(m=>report(m,failed)))});
const evidence:PlannerEvidence={integrations,admissions:[],investigations:[],verification:[check(11,false),check(14,true)]};
const ancestry:RevisionHistory={head:sha(14),complete:true,revisions:[11,12,13,14].map(n=>({revision:sha(n),parents:n===11?[]:[sha(n-1)]}))};
const project='@laoban/laoban2';
const history:TaskPatch[]=[...integrations].reverse().map(i=>({key:i.key,number:i.number,session:i.session,filename:'patch-'+i.number+'.zip',
    manifest:{version:1,project,baseRevision:i.parent,thread:i.task!,change:{id:'change-'+i.number,attempt:1}},
    revision:i.revision,state:'check failed',subject:'fix: '+i.number,started:null,completed:null}));
const plan=planResolution(evidence,ancestry);
const items=()=>checkAttention({revision:sha(14),session:checkSession,state:'failed',archive:'source.zip',failureReport:'report.md'},plan,history);
const record=(request:string,result:ResolutionResult,succeeded=true):DeliveryHistoryRecord=>({
    session:request,started:null,completed:'2026-12-27T10:02:00Z',succeeded,commandsSucceeded:succeeded,evidenceSucceeded:true,
    invocation:{},completionMetadata:{resolution:result}
});

test('group only scoped, outstanding candidates of the same thread, check and revision',()=>{
    const all=items(),anchor=all.find(i=>i.number===198)!;
    assert.deepEqual(investigationMembers({items:all,history},anchor,false).map(i=>i.number),[198,196]);
    const actions=attentionActions(all,[],history).needsResolution;
    assert.equal(actions.find(a=>a.number===198)?.nextAction,'task resolve 196');
    assert.equal(actions.find(a=>a.number===196)?.nextAction,'task resolve 196');
    assert.equal(actions.find(a=>a.number===197)?.nextAction,'task resolve 197');
    const withReceipt=(i:AttentionItem,receipt:ResolutionActivity)=>{const row={...i};identifyAttention([row],[],[receipt]);return row;};
    const variants:AttentionItem[]=[
        {...anchor,number:201,session:'later'}, {...anchor,number:202,checkedRevision:sha(15)},
        {...anchor,number:203,state:'rebase required'}, {...anchor,number:204,failureIds:undefined},
        {...anchor,number:205,thread:other.id}, {...anchor,number:206,correction:{target:{number:206,key:anchor.key!,session:checkSession},response:{number:210,session:'fix',key:'review/fix',revision:sha(15)},failureSession:checkSession,failureIds:[]}},
        withReceipt({...anchor,number:207},{session:'ignored',started:null,completed:null,targetSession:checkSession,key:anchor.key!,number:207,filename:'ignored.zip',ignored:true,copied:false}),
    ];
    assert.deepEqual(investigationMembers({items:[...all,...variants],history},anchor,false).map(i=>i.number),[198,196]);
    assert.deepEqual(investigationMembers({items:all,history},variants[2]!,false),[variants[2]]);
    const sibling=all.find(i=>i.number===196)!;
    const prepared=withReceipt(sibling,{session:'prior-request',started:null,completed:null,targetSession:checkSession,
        key:sibling.key!,number:sibling.number!,filename:sibling.filename,copied:true});
    for(const replay of [false,true])assert.deepEqual(investigationMembers({items:[anchor,prepared],history},anchor,replay),[anchor]);
});

test('one clipboard handover per conversation, exact scopes survive sessions and a grouped no-change',async()=>{
    const records:DeliveryHistoryRecord[]=[],prompts:string[]=[],output:string[]=[];
    let failCopy=true;
    const print=(line:string)=>{output.push(line);};
    // Native binding construction only; all effects used by this handover are injected.
    const {nativeCommandServices}=require('../test-support/commands.cjs') as {
        nativeCommandServices:(output:PatchServices['output'],error:PatchServices['error'])=>Omit<PatchServices,'recordResolution'>
    };
    const base=nativeCommandServices(print,print);
    const services:PatchServices={...base,patchAccess:{...base.patchAccess,head:async()=>sha(14),status:async()=>''},
        configFiles:{...base.configFiles,inspect:async()=>'file',readBytes:async()=>new TextEncoder().encode('shared report')},
        rebaseArchive:async()=>{throw Error('Must reuse the existing archive');},
        copyToClipboard:async text=>{if(failCopy)throw Error('clipboard unavailable');prompts.push(text);},
        recordResolution:async(_root,result,work)=>{
            const id='request-'+(records.length+1);
            let succeeded=false;
            try{await work(id);succeeded=true;}finally{records.push(record(id,result,succeeded));}
        }};
    const q:Scope={project,root:'/repo',incoming:'/downloads',head:sha(14),depth:1,scanLimit:20,dispatch:false};
    const context=defaultExecutionContext(print);
    const view=()=>{
        const rows=items();
        identifyAttention(rows,history,resolutionActivities(records));
        return {items:rows,history,plan,commits:new Map<string,string>(),normalised:evidence};
    };
    const resolve=(selector?:string)=>resolveTask(services,context,q,selector,view());
    await assert.rejects(resolve(),/clipboard unavailable/);
    assert.equal(view().items.filter(i=>i.investigationResult?.state==='requested').length,0);
    failCopy=false;
    await resolve();
    assert.match(output.join(''),/Selected investigation — Tasks and Patchs — #196, #198/);
    assert.match(prompts[0]!,/Patch #198: patch-198.zip/);
    assert.match(prompts[0]!,/Patch #196: patch-196.zip/);
    assert.doesNotMatch(prompts[0]!,/Patch #197:/);
    assert.match(prompts[0]!,/Other outstanding failures[^\n]*\n- test:2 C C\.test\.ts/);
    assert.equal(prompts[0]!.split('Failure report:').length,2);
    const requested=resolutionActivities(records).filter(r=>r.copied);
    assert.deepEqual(requested.map(r=>[r.number,r.failureIds,r.targetSession,r.session]),[
        [196,['A'],checkSession,'request-2'],[198,['B'],checkSession,'request-2']
    ]);
    assert.deepEqual(attentionActions(view().items,[],history).resolutionRequested.map(i=>i.number).sort(),[196,198]);
    const refs=requested.map(r=>({number:r.number,session:r.targetSession,key:r.key}));
    const manifest=parseManifest({...history[0]!.manifest,change:{id:'correction',attempt:1},resolves:refs});
    assert.deepEqual(manifest.resolves,refs);
    assert.equal(commitMessage({manifest,message:'fix: correction'}).match(/^Resolves:/gm)?.length,2);
    assert.throws(()=>parseManifest({...manifest,resolves:[refs[0],refs[0]]}),/resolves/);
    assert.throws(()=>parseManifest({...manifest,resolves:[refs[0],{...refs[0],number:99}]}),/resolves/);
    records.push(record('receipt-2',noChangeResult(resolutionActivities(records),'request-2','Reviewed both changes')));
    await resolve();
    assert.match(prompts[1]!,/Laoban task: Speeding up test/);
    assert.match(prompts[1]!,/Patch #197:/);
    await resolve();
    assert.equal(prompts.length,2);
    assert.match(output.at(-1)!,/No new resolution requests/);
    // Explicit replay retains the group rather than commissioning the other conversation.
    await resolve('196');assert.match(prompts[2]!,/Patch #198:/);
    const noChange=noChangeResult(resolutionActivities(records),'request-5','Reviewed both changes; no defect attributable');
    records.push(record('no-change',noChange));
    const facts=normalisePlannerEvidence(records,[],project).investigations;
    assert.deepEqual(facts.filter(f=>f.kind==='no-change'&&f.requestSession==='request-5').map(f=>[f.number,f.failureIds]).sort((a,b)=>Number(a[0])-Number(b[0])),[[196,['A']],[198,['B']]]);
    assert.equal(planResolution({...evidence,investigations:facts},ancestry).failures.length,3);
    assert.throws(()=>noChangeResult(resolutionActivities(records),'request-5','again'),/already recorded/);
    await resolve();
    assert.equal(prompts.length,3);
    assert.match(output.at(-1)!,/Investigation completed \(no change\) for #196, #198/);
    assert.deepEqual(attentionActions(view().items,[],history).needsAttention.map(a=>a.number).sort(),[196,198]);
    // A response referencing both candidates is still assessed against each
    // original failure's coverage, not the group or whole-check outcome.
    const corrected:IntegrationFact={...integration(199,15,['A','B']),resolves:refs,started:'2026-12-27T10:03:00Z'};
    const partial:VerificationFact={...check(15,true),session:session(60),completed:'2026-12-27T10:04:00Z',
        checks:known([report('A',false),report('B',true),report('C',true)])};
    const after=planResolution({...evidence,integrations:[...integrations,corrected],verification:[...evidence.verification,partial],investigations:facts},
        {head:sha(15),complete:true,revisions:[...ancestry.revisions,{revision:sha(15),parents:[sha(14)]}]});
    assert.equal(after.corrections.find(c=>c.target.number===196)?.proof?.session,partial.session);
    assert.equal(after.corrections.find(c=>c.target.number===198)?.proof,undefined);
    assert.deepEqual(after.failures.map(f=>f.failure.id),['B','C']);
});

test('automatic investigation order follows recorded session time, not patch ID or input order',()=>{
    const all=items();
    const older={...all.find(i=>i.number===196)!,number:900};
    const middle={...all.find(i=>i.number===197)!,number:1};
    const later={...all.find(i=>i.number===198)!,number:2};
    const order=[later,middle,older].map((i,index)=>({session:i.deliverySession!,
        started:'2026-12-27T10:0'+(3-index)+':00Z',completed:null}));
    const view={items:[middle,later,older],history:order};
    assert.equal(nextUnrequestedFailure(view),older);
    assert.deepEqual(investigationMembers(view,older,false).map(i=>i.number),[900,2]);
    const rows=attentionActions(view.items,[],history.map(r=>({...r,started:order.find(o=>o.session===r.session)!.started}))).needsResolution;
    assert.equal(rows.find(r=>r.number===2)?.nextAction,'task resolve 900');
});

test('expanded symptom scope gives plan, status and resolve the same handover',()=>{
    const only=integrations[0]!;
    const failed={...check(14,true),checks:known([
        report('A',true),
        {...report('A',true),module:'A',failures:known([{id:'extra',check:'test:2',module:'A',stable:true}])}
    ])};
    const request:ResolutionResult={targetSession:checkSession,key:only.key,number:only.number,task:task.id,filename:'patch-196.zip',
        checkedRevision:failed.revision,sourceRevision:failed.revision,failureIds:['A'],copied:true};
    const records=[record('request-one',request)];
    const facts=normalisePlannerEvidence(records,[],project).investigations;
    const expanded=planResolution({...evidence,integrations:[only],verification:[check(11,false),failed],investigations:facts},ancestry);
    assert.deepEqual(expanded.investigationQueue.map(g=>g.members.map(m=>[m.delivery.number,m.failures.map(f=>f.failure.id)])),[[[196,['A','extra']]]]);
    const rows=checkAttention({revision:failed.revision,session:checkSession,state:'failed'},expanded,history);
    identifyAttention(rows,history,resolutionActivities(records));
    const view={items:rows,history,plan:expanded};
    const decision=decideResolution(view);
    assert.equal(nextUnrequestedFailure({...view,decision})?.number,196);
    assert.equal(attentionActions(rows,[],history,decision).needsResolution[0]?.nextAction,'task resolve 196');
});

test('status and automatic resolve use the same queue when an incoming answer is visible',()=>{
    const rows=items(),target=rows.find(i=>i.number===196)!;
    const manifest={...history.find(i=>i.number===196)!.manifest!,change:{id:'correction',attempt:1}};
    const response:AttentionItem={state:'ready',filename:'correction.zip',thread:task.id,change:'correction',attempt:1};
    const links=[{target:{number:196,key:target.key!,session:checkSession},
        response:{manifest,filename:response.filename,state:'ready'},state:'received — new'}];
    const view={items:[...rows,response],history,links,plan};
    const decision=decideResolution(view);
    const retained={...view,decision};
    const status=attentionActions(view.items,links,history,decision);
    assert.equal(status.needsResolution.some(i=>i.number===196),false);
    assert.equal(nextUnrequestedFailure(retained)?.number,197);
    assert.deepEqual(resolutionQueue(decision).map(g=>g.map(i=>i.number)),[[197],[198]]);
    const outcomes=attentionOutcomes(view.items,links,history,decision);
    assert.deepEqual(outcomes.needsResolution.find(r=>r.item.number===197)?.action,{kind:'resolve',number:197});
    assert.deepEqual(projectPlan(operationalPlan(plan,decision),decision).advice,{kind:'resolve',number:197});

    assert.match(formatResolutionPlan(project,operationalPlan(plan,decision),false,decision),/Next: laoban task resolve 197/);
    assert.equal(status.needsResolution.find(i=>i.number===198)?.nextAction,'task resolve 198');
    // Links, rows and their response evidence may be copied independently.
    const copiedRows=structuredClone(view.items.map(i=>i.number===196?{...i,responses:links}:i));
    const copiedLinks=structuredClone(links);
    const copiedDecision=decideResolution({items:copiedRows,history,links:copiedLinks,plan});
    assert.deepEqual(resolutionQueue(copiedDecision),resolutionQueue(decision));
    assert.equal(attentionActions(copiedRows,copiedLinks,history,copiedDecision).needsResolution.some(i=>i.number===196),false);
    // Explicit selectors can still replay the old target if desired.
    assert.deepEqual(investigationMembers(retained,target,true).map(i=>i.number),[196,198]);
});

test('authoritative decision retains exact scopes, group order, and legacy fallback',()=>{
    const rows=items();
    const legacy:AttentionItem={filename:'legacy.zip',session:'legacy',number:99,key:'old/legacy',state:'rebase required'};
    const view={items:[legacy,...rows].reverse(),history,plan};
    const decision=decideResolution(view);
    const retained={...view,decision};
    assert.deepEqual(decision.queue.map(g=>g.map(i=>i.number)),[[196,198],[197],[99]]);
    assert.equal(nextUnrequestedFailure(retained)?.number,196);
    assert.deepEqual(investigationMembers(retained,decision.queue[0]![0]!,false),decision.queue[0]);
    assert.equal(attentionActions(view.items,[],history,decision).needsResolution.find(i=>i.number===198)?.nextAction,'task resolve 196');
    // A stale projection cannot invent a scoped handover or act on a different observation.
    for(const changed of [
        {...rows.find(i=>i.number===196)!,checkedRevision:sha(99)},
        {...rows.find(i=>i.number===196)!,failureIds:['wrong']},
        {...rows.find(i=>i.number===196)!,deliverySession:'wrong'}
    ]){
        const stale={items:[changed,legacy],history,plan};
        const result=decideResolution(stale);
        assert.deepEqual(result.queue,[[legacy]]);
        assert.equal(attentionActions(stale.items,[],history,result).needsAttention[0]?.nextAction,'laoban admin log --failure --session '+checkSession+' --clip');
    }
    assert.deepEqual(decideResolution({items:[legacy],history}).queue,[[legacy]]);
    // A direct legacy row requiring inspection is not an automatic handover,
    // but remains selectable deliberately.
    const inspect={...legacy,state:'check failed',inspectSession:'legacy'};
    const inspection=decideResolution({items:[inspect],history});
    assert.deepEqual(inspection.queue,[]);
    assert.deepEqual(inspection.selectable,[inspect]);
    assert.match(attentionActions([inspect],[],history,inspection).needsAttention[0]!.nextAction,/laoban admin log --failure/);
});

test('exact investigation assessments survive receipt projection without a second decision',()=>{
    const target=integrations[0]!;
    const request:ResolutionResult={targetSession:checkSession,key:target.key,number:target.number,task:task.id,filename:'patch-196.zip',
        checkedRevision:sha(14),sourceRevision:sha(14),failureIds:['A'],copied:true};
    const records=[
        {...record('request-old',request),started:'2026-12-27T10:01:00Z'},
        {...record('request-new',request),started:'2026-12-27T10:02:00Z'},
        {...record('clipboard-failed',request,false),started:'2026-12-27T10:03:00Z'}
    ];
    const facts=normalisePlannerEvidence(records,[],project).investigations;
    const retained=planResolution({...evidence,investigations:facts},ancestry);
    const assessed=retained.investigationAssessments.find(a=>a.delivery.number===196)!;
    assert.equal(assessed.assessment.state,'requested');
    assert.equal(assessed.assessment.request?.session,'request-new');
    assert.equal(assessed.assessment.unconfirmed?.session,'clipboard-failed');
    const rows=checkAttention({revision:sha(14),session:checkSession,state:'failed'},retained,history);
    // A consumer may project/reorder the raw records. The retained decision
    // and the exact original receipt identities must not change.
    identifyAttention(rows,history,resolutionActivities(records).reverse(),retained);
    const row=rows.find(i=>i.number===196)!;
    assert.equal(row.investigationResult?.request?.session,'request-new');
    assert.equal(row.investigationResult?.unconfirmed?.session,'clipboard-failed');
    const decision=decideResolution({items:rows,history,plan:retained});
    assert.equal(attentionActions(rows,[],history,decision).resolutionRequested[0]?.number,196);
    assert.ok(!decision.queue.flat().some(i=>i.number===196));
    // An expanded scope does not reuse a narrower assessment.
    const expanded={...row,failureIds:['A','extra']};
    identifyAttention([expanded],history,resolutionActivities(records),retained);
    assert.equal(expanded.investigationResult?.state,'unrequested');
});

test('resolution identities survive copies and keep observations and symptom scopes separate',()=>{
    const rows=items(),decision=decideResolution({items:rows,history,plan});
    const copies=structuredClone(rows);
    const selected=copies.find(i=>i.number===196)!;
    const actions=attentionActions(copies,[],history,decision);
    assert.equal(actions.needsResolution.find(i=>i.number===198)?.nextAction,'task resolve 196');
    assert.deepEqual(investigationMembers({items:copies,history,plan,decision},selected,false).map(i=>i.number),[196,198]);
    const json=resolutionQueue(decision);
    assert.deepEqual(json[0]?.[0]?.groupIdentity,json[0]?.[1]?.groupIdentity);
    assert.notDeepEqual(json[0]?.[0]?.groupIdentity,json[1]?.[0]?.groupIdentity);
    for(const changed of [{...selected,checkedRevision:sha(15)},{...selected,failureIds:['other']},{...selected,deliverySession:'other'}]){
        assert.equal(attentionActions([changed],[],history,decision).needsAttention[0]?.nextAction,'laoban admin log --failure --session '+checkSession+' --clip');
    }
});
