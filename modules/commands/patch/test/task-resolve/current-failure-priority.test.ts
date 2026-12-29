import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {AttentionItem,ChangeManifest} from '../../src';
import type {ResolutionLink} from '../../src/task-activity';
import {decideResolution} from '../../src/attention-selection';
import {resolutionAction} from '../../src/attention-outcomes';
import {recommendation} from '../../src/resolution-recommendation';
import {currentFailure} from '../../src/planner/current-failure';
import {planResolution} from '../../src/planner/resolution-planner';
import type {IntegrationFact,VerificationFact,CheckFact} from '../../src/evidence/contract';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {linkedStatus,reference,resolve,other} from '../../test-support/task-resolve-support';

const sha=(n:number)=>String(n).padStart(40,'0');
const known=<T>(value:T)=>({kind:'known' as const,value});
const check=(id:string,failed:boolean):CheckFact=>({check:id,module:'m',outcome:failed?'failed':'passed',
    failures:known(failed?[{id,check:id,module:'m',stable:true}]:[])});
const verification=(n:number,checks:CheckFact[]):VerificationFact=>({session:'check-'+n,revision:sha(n),completed:'2026-12-29T00:00:'+n+'Z',
    outcome:checks.some(c=>c.outcome==='failed')?'failed':'passed',wholeProject:true,checks:known(checks)});
const integration=(n:number):IntegrationFact=>({session:'receipt-'+n,key:'review/change-'+n,number:n,attempt:1,revision:sha(n),parent:sha(n-1),paths:known(['source.ts']),affected:known(['m'])});

function setup(){
    const integrations=[11,12,13].map(integration);
    const plan=planResolution({integrations,admissions:[],investigations:[],verification:[
        verification(10,[check('old',false),check('current',false)]),
        verification(11,[check('old',true),check('current',false)]),
        verification(12,[check('current',true)]),verification(13,[check('current',true)])
    ]},{head:sha(13),complete:true,revisions:[10,11,12,13].map(n=>({revision:sha(n),parents:n===10?[]:[sha(n-1)]}))});
    const candidates:AttentionItem[]=plan.investigationAssessments.map(c=>({filename:'patch-'+c.delivery.number+'.zip',
        state:'check failed',number:c.delivery.number,key:c.delivery.key,session:c.session,deliverySession:c.delivery.session,
        thread:'review',change:'change-'+c.delivery.number,attempt:1,revision:c.delivery.revision,checkedRevision:c.revision,
        failureIds:c.failures.map(f=>f.failure.id)}));
    const old=candidates.find(i=>i.failureIds?.includes('old'))!;
    const current=candidates.find(i=>i.failureIds?.includes('current'))!;
    const pending:AttentionItem={filename:'pending.zip',state:'check pending',number:225};
    const rebase:AttentionItem={filename:'conflict.zip',state:'rebase required',number:266,key:'review/conflict',session:'conflict'};
    const incoming:AttentionItem={filename:'ordinary.zip',state:'ready'};
    return {plan,old,current,pending,rebase,incoming,candidates};
}
function correction(target:AttentionItem,state='ready'){
    const manifest:ChangeManifest={version:1,project:'@test/project',baseRevision:sha(13),thread:{id:'review',title:'Review'},
        change:{id:'fix-'+target.number,attempt:1},resolves:[{number:target.number!,session:target.session!,key:target.key!}]};
    const item:AttentionItem={filename:'fix-'+target.number+'.zip',state,manifest,thread:'review',change:manifest.change.id,attempt:1};
    const link:ResolutionLink={target:manifest.resolves![0]!,response:{manifest,filename:item.filename,state:state==='ready'?'new':state},state:'received — '+(state==='ready'?'new':state)};
    return {item,link};
}
const recommended=(view:Parameters<typeof decideResolution>[0])=>recommendation(resolutionAction(view,decideResolution(view)));

test('inherited current failure selects its incoming correction before older investigations, rebases and pending checks',()=>{
    const {plan,old,current,pending,rebase,incoming,candidates}=setup();
    assert.equal(plan.headSession,'check-13');assert.equal(current.session,'check-12');
    assert.equal(currentFailure(plan)(old),false);assert.equal(currentFailure(plan)(current),true);
    const historical=correction(old),fix=correction(current);
    const view={plan,history:[],items:[pending,rebase,incoming,historical.item,...candidates,fix.item],links:[historical.link,fix.link]};
    const next=recommended(view);
    assert.equal(next?.filename,fix.item.filename);assert.deepEqual(next?.action,{kind:'receive'});
    assert.deepEqual(next?.resolves,[current.number]);
    const withoutFix={...view,items:view.items.filter(i=>i!==fix.item),links:[historical.link]};
    assert.equal(recommended(withoutFix)?.number,current.number);
    assert.deepEqual(recommended(withoutFix)?.action,{kind:'resolve',number:current.number});
    // Explicit older selection is not disabled by the default priority.
    assert.deepEqual(resolutionAction(view,decideResolution(view),String(rebase.number)),{kind:'handover',item:rebase});
});

test('a blocked correction reports its actual blocker rather than offering an obsolete verification',()=>{
    const {plan,current,pending}=setup(),fix=correction(current,'blocked');
    fix.item.blocker={kind:'dirty-workspace',changes:[' M source.ts']};
    const view={plan,history:[],items:[pending,current,fix.item],links:[fix.link]};
    assert.deepEqual(recommended(view)?.action,{kind:'clean-workspace',changes:[' M source.ts']});
});

test('resolve and both statuses recommend the downloaded corrective response without another check or clipboard handover',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});
    await f.make('old-pending.zip',other,'other.txt');
    await f.ok('receive','--defer-check');
    await f.make('red.zip');await f.bad('receive');
    const original=(await linkedStatus(f)).items.find(i=>i.filename==='red.zip')!;
    assert.ok(original?.number);
    assert.ok((await linkedStatus(f)).items.some(i=>i.filename==='old-pending.zip'));
    await f.make('fix-red.zip',{change:{id:'fix-red',attempt:1},resolves:[reference(original)]},'source.txt','fixed\n');
    const head=f.sha();
    const patch=JSON.parse(await f.ok('status','--json'));
    const task=JSON.parse((await runCli(f.root,['task','status','--json'])).stdout);
    const plan=JSON.parse(await f.ok('plan','--json'));
    assert.equal(patch.recommendedAction.filename,'fix-red.zip');
    assert.deepEqual(patch.recommendedAction.action,{kind:'receive'});
    assert.deepEqual(patch.recommendedAction.resolves,[original.number]);
    assert.deepEqual(task.recommendedAction,patch.recommendedAction);
    assert.deepEqual(plan.recommendedAction,patch.recommendedAction);
    const expected=new RegExp('Next: laoban patch receive — correction for #'+original.number);
    assert.match(await f.ok('status'),expected);
    assert.match((await runCli(f.root,['task','status'])).stdout,expected);
    assert.match(await f.ok('plan'),expected);
    const guidance=await resolve(f,undefined,async()=>{assert.fail('no new handover expected');});
    assert.equal(guidance.status,0,guidance.stderr);
    assert.match(guidance.stdout,/fix-red.zip — ready/);assert.match(guidance.stdout,/Next: laoban patch receive/);
    assert.doesNotMatch(guidance.stdout,/laoban check --all/);
    assert.equal(f.sha(),head);
});

test('current failure inspection and running correction are preferred to unrelated pending checks',()=>{
    const {plan,current,pending}=setup();
    const inspection:AttentionItem={filename:'laoban check',state:'check failed',session:plan.headSession,inspectSession:plan.headSession};
    assert.deepEqual(recommended({plan,history:[],items:[pending,inspection]})?.action,{kind:'inspect-failure',session:plan.headSession});
    const fix=correction(current,'check running');
    fix.item.session='running';fix.link.response.session='running';
    assert.deepEqual(recommended({plan,history:[],items:[pending,current,fix.item],links:[fix.link]})?.action,{kind:'wait'});
});

test('older rebases outrank pending verification, which outranks ordinary new deliveries',()=>{
    const {rebase,pending,incoming}=setup();
    assert.equal(recommended({history:[],items:[incoming,pending,rebase]})?.number,rebase.number);
    assert.deepEqual(recommended({history:[],items:[incoming,pending]})?.action,{kind:'verify',full:false});
    assert.deepEqual(recommended({history:[],items:[incoming]})?.action,{kind:'receive'});
});

test('exact scope references still prioritise a reply when its target is not displayed',()=>{
    const {plan,current,pending,rebase}=setup(),fix=correction(current);
    const view={plan,history:[],items:[pending,rebase,fix.item],links:[fix.link]};
    assert.equal(recommended(view)?.filename,fix.item.filename);
    const unrelated={...fix.link,target:{...fix.link.target,key:'review/unrelated'}};
    assert.equal(recommended({...view,links:[unrelated]})?.number,rebase.number);
});

test('a previous pending check is not recommended against a known failed HEAD with no actionable candidate',()=>{
    const {plan,pending}=setup();
    assert.equal(recommended({plan,history:[],items:[pending]}),undefined);
});
