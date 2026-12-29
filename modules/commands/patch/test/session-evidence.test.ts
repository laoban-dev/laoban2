import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {revisionSnapshot} from '@laoban/module-discovery';
import type {ImpactService} from '@laoban/module-discovery';
import type {StatusRecord} from '@laoban/session';
import {normalisePlannerEvidence} from '../src/evidence/adapter';
import {compactRecordedImpact,compactDeliveryHistoryRecord,readIntegrationImpact} from '../src/evidence/impact-record';
import {deliveryFixture,runCli} from '../test-support/typed-fixture';
import type {DeliveryHistoryRecord} from '../src';
import {failureIdentity} from '../src/evidence/check-observations';

const a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40);
const manifest={version:1,project:'@test/project',baseRevision:a,thread:{id:'test',title:'Test'},change:{id:'first',attempt:1}};
const impact={before:revisionSnapshot(a),after:revisionSnapshot(b),beforeGraph:{kind:'known',value:{modules:[{name:'m',file:'m/module.laoban.yaml'}],edges:[]}},afterGraph:{kind:'known',value:{modules:[{name:'m',file:'m/module.laoban.yaml'}],edges:[]}},paths:{kind:'known',value:['m/test.ts']},impact:{kind:'known',value:{changed:['m'],affected:['m'],fullValidation:false}}} as const;
const session=(id:string,delivery:object):DeliveryHistoryRecord=>({session:id,started:'2026-12-26T00:00:00Z',completed:'2026-12-26T00:01:00Z',succeeded:false,commandsSucceeded:false,evidenceSucceeded:true,invocation:{metadata:{command:'patch'}},completionMetadata:{delivery:{headMoved:false,...delivery},git:{kind:'repository',commitSha:b,commitMessage:'test',dirty:false,changedFiles:[]}}});
test('normalises recorded impact only for exact revision identity, and legacy missing evidence',()=>{
    const evidence=normalisePlannerEvidence([session('first',{filename:'a.zip',manifest,revision:b,parentRevision:a,patchCheck:true,check:false,impact})],[],'@test/project');
    assert.deepEqual(evidence.integrations[0]?.affected,{kind:'known',value:['m']});
    assert.deepEqual(evidence.integrations[0]?.changed,['m']);
    assert.equal(evidence.integrations[0]?.fullValidation,false);
    assert.equal(readIntegrationImpact({...impact,impact:{kind:'known',value:{changed:[],affected:['m'],fullValidation:true}}},a,b).fullValidation,true);
    assert.equal(readIntegrationImpact(impact,a,c).fullValidation,undefined);
    assert.deepEqual(evidence.integrations[0]?.task,manifest.thread);
    assert.deepEqual(evidence.admissions[0]?.task,manifest.thread);
    assert.deepEqual(evidence.verification[0]?.delivery?.task,manifest.thread);
    assert.equal(evidence.verification[0]?.checks.kind,'missing');
    assert.equal(evidence.verification[0]?.wholeProject,false);
    assert.equal(readIntegrationImpact(impact,a,c).affected.kind,'missing');
    assert.equal(readIntegrationImpact(undefined,a,b).affected.kind,'missing');
    assert.equal(readIntegrationImpact({...impact,afterGraph:{kind:'known',value:{modules:[],edges:[{from:'m',to:'a',kinds:['links']}]}}},a,b).affected.kind,'missing');
});
test('batch owner alone supplies verification evidence; file symptoms ignore shifting line numbers',()=>{
    const batch={revision:b,session:'last',members:[{revision:a,session:'first',filename:'a.zip'},{revision:b,session:'last',filename:'b.zip'}]};
    const record:StatusRecord={schemaVersion:1,session:'last',instance:'report',invocation:'check',script:'test',step:1,directory:'m',finishedAt:'2026-12-26T00:00:00Z',succeeded:false,exitCode:null,errors:['case — test/a.test.ts:12:4\nBad'],warnings:[],attribution:{module:'m',project:'@test/project',component:null},reportSource:{instance:'producer',file:'test-results.json',module:'m',project:'@test/project'}};
    const first=session('first',{filename:'a.zip',manifest,revision:a,patchCheck:true,check:false,batch});
    const last=session('last',{filename:'b.zip',manifest:{...manifest,change:{id:'second',attempt:1}},revision:b,patchCheck:true,check:false,batch});
    const result=normalisePlannerEvidence([first,last],[record],'@test/project',new Map([['last',b]]));
    assert.equal(result.verification.length,1);assert.equal(result.verification[0]?.revision,b);
    assert.equal(normalisePlannerEvidence([first],[],'@test/project').verification.length,0);
    assert.equal(result.verification[0]?.wholeProject,true);
    assert.equal(normalisePlannerEvidence([first,last],[record],'@test/project',new Map([['last',a]])).verification[0]?.wholeProject,false);
    assert.equal(failureIdentity(record,record.errors[0]!,0).id,failureIdentity({...record,session:'another'},'case — test/a.test.ts:25:8\nDifferent',0).id);
    assert.equal(failureIdentity(record,'No diagnostic file',0).stable,false);
});
test('capture once after commit, retain the exact parent and evidence in delivery session; failure is non-fatal',async t=>{
    const f=await deliveryFixture(runCli,t);const parent=f.sha();await f.make();
    let calls=0;
    const service:ImpactService=async(root,before,after,observation)=>{
        calls++;assert.equal(root,f.root);assert.deepEqual(before,revisionSnapshot(parent));assert.deepEqual(after,revisionSnapshot(f.sha()));
        const profile=observation?.profiling('impact');
        assert.equal(profile?.enabled,true);
        if(profile?.enabled)profile.report('impact.test',123000);
        throw Error('snapshot unavailable');
    };
    const receive=await runCli(f.root,['patch','receive','--profile','--focus','impact'],{impactService:service});
    assert.equal(receive.status,0,receive.stderr+receive.stdout);assert.equal(calls,1);assert.match(receive.stdout,/impact\.test\s+1\s+0\.123/);
    const dir=join(f.root,'.laoban','sessions');
    const names=await readdir(dir);
    const results=await Promise.all(names.filter(n=>n.includes('patch-receive')).map(async n=>JSON.parse(await readFile(join(dir,n,'result.json'),'utf8'))));
    const delivery=results[0].completionMetadata.delivery;
    assert.equal(delivery.parentRevision,parent);assert.equal(delivery.revision,f.sha());
    assert.equal(delivery.impact.impact.kind,'missing');
    assert.equal(delivery.check,true);
    assert.equal((await runCli(f.root,['patch','status'],{impactService:service})).status,0);
    assert.equal(calls,1);
});

test('a separate failed retry retains the exact check session and original task identity',()=>{
    const initial=session('initial',{filename:'a.zip',manifest,revision:b,patchCheck:true,check:false,impact});
    const retry=session('retry',{filename:'a.zip',revision:b,check:false});
    const evidence=normalisePlannerEvidence([initial,retry],[],'@test/project');
    const v=evidence.verification.find(v=>v.session==='retry');
    assert.equal(v?.delivery?.session,'retry');
    assert.equal(v?.delivery?.key,evidence.integrations[0]?.key);
    assert.equal(v?.delivery?.number,evidence.integrations[0]?.number);
    assert.deepEqual(v?.delivery?.task,manifest.thread);
});

test('timed-out live integrations retain their commit identity but no longer await a running check',()=>{
    const initial:DeliveryHistoryRecord={session:'2026-12-27-001-patch-receive',started:'2026-12-27T00:00:00Z',
        completed:null,succeeded:null,commandsSucceeded:null,evidenceSucceeded:null,invocation:null,active:true,
        liveDelivery:{filename:'a.zip',manifest,revision:b,parentRevision:a,patchCheck:true,phase:'check running',impact}};
    const pending=normalisePlannerEvidence([initial],[],'@test/project');
    assert.equal(pending.verification[0]?.outcome,'pending');
    const expired=normalisePlannerEvidence([{...initial,timedOut:true}],[],'@test/project');
    assert.deepEqual(expired.integrations,pending.integrations);
    assert.deepEqual(expired.admissions,pending.admissions);
    assert.equal(expired.verification[0]?.outcome,'unverified');
    assert.equal(expired.verification[0]?.completed,null);
    const standalone:DeliveryHistoryRecord={...initial,session:'2026-12-27-002-check',invocation:{metadata:{command:'check',git:{kind:'repository',commitSha:b,commitMessage:'check',dirty:false,changedFiles:[]}}}};
    const {liveDelivery:_,...check}=standalone;
    assert.equal(normalisePlannerEvidence([check],[],'@test/project').verification[0]?.outcome,'pending');
    assert.deepEqual(normalisePlannerEvidence([{...check,timedOut:true}],[],'@test/project').verification,[]);
});

test('compact receipts preserve legacy decisions, exact revisions, and uncertainty without retaining graphs',()=>{
    const compact=compactRecordedImpact(impact);
    assert.deepEqual(compact,{version:2,before:impact.before,after:impact.after,paths:impact.paths,impact:impact.impact});
    assert.strictEqual(compactRecordedImpact(compact),compact);
    for(const [parent,revision] of [[a,b],[b,c],[a,c]] as const)
        assert.deepEqual(readIntegrationImpact(compact,parent,revision),readIntegrationImpact(impact,parent,revision));
    const legacy=session('first',{manifest,revision:b,parentRevision:a,patchCheck:true,impact});
    const projected=compactDeliveryHistoryRecord(legacy);
    assert.deepEqual(normalisePlannerEvidence([projected],[],'@test/project'),normalisePlannerEvidence([legacy],[],'@test/project'));
    assert.ok(JSON.stringify(legacy).includes('beforeGraph'));
    assert.ok(!JSON.stringify(projected).includes('beforeGraph'));
    assert.strictEqual(compactDeliveryHistoryRecord(projected),projected);
    for(const invalid of [
        {...impact,beforeGraph:undefined},{...impact,afterGraph:{kind:'known',value:{modules:[],edges:[{from:'x',to:'y',kinds:['links']}]}}},
        {...impact,paths:undefined},{...impact,impact:{kind:'known',value:{affected:42}}}
    ]){
        const projected=compactRecordedImpact(invalid);
        assert.equal(readIntegrationImpact(projected,a,b).affected.kind,'missing');
        assert.deepEqual(readIntegrationImpact(projected,a,b),readIntegrationImpact(invalid,a,b));
    }
    assert.equal(readIntegrationImpact({...impact,version:99},a,b).affected.kind,'missing');
    assert.equal(readIntegrationImpact({before:impact.before,after:impact.after,paths:impact.paths,impact:impact.impact},a,b).affected.kind,'missing');
});

test('explicit file receive passes the focused impact observation context too',async t=>{
    const f=await deliveryFixture(runCli,t);const parent=f.sha();const file=await f.make();
    const service:ImpactService=async(_root,before,after,observation)=>{
        assert.deepEqual(before,revisionSnapshot(parent));assert.deepEqual(after,revisionSnapshot(f.sha()));
        const profile=observation?.profiling('impact');
        if(profile?.enabled)profile.report('impact.explicit',500000);
        return {version:2,before,after,paths:{kind:'known',value:[]},impact:{kind:'known',value:{changed:[],affected:[],fullValidation:false}}};
    };
    const receive=await runCli(f.root,['patch','receive','--file',file,'--defer-check','--profile','--focus','impact'],{impactService:service});
    assert.equal(receive.status,0,receive.stderr+receive.stdout);
    assert.match(receive.stdout,/impact\.explicit\s+1\s+0\.500/);
});

test('read-only impact diagnostic profiles exact revisions and does not create a delivery session',async t=>{
    const f=await deliveryFixture(runCli,t);const before=f.sha();
    await f.put('source.txt','changed');f.git('add','.');f.git('commit','-qm','second');
    const after=f.sha(),status=f.git('status','--porcelain');
    let calls=0;
    const service:ImpactService=async(root,previous,next,observation)=>{
        calls++;assert.equal(root,f.root);assert.deepEqual(previous,revisionSnapshot(before));assert.deepEqual(next,revisionSnapshot(after));
        const profile=observation?.profiling('impact');
        if(profile?.enabled)profile.report('impact.diagnostic',2000000);
        return {version:2,before:previous,after:next,paths:{kind:'known',value:['source.txt']},impact:{kind:'known',value:{changed:[],affected:['a'],fullValidation:true}}};
    };
    const result=await runCli(f.root,['patch','impact',before,after,'--profile','--focus','impact'],{impactService:service});
    assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/"fullValidation": true/);
    assert.match(result.stdout,/impact\.diagnostic\s+1\s+2\.000/);
    const unfocused=await runCli(f.root,['patch','impact',before,after,'--profile','--focus','zip'],{impactService:service});
    assert.equal(unfocused.status,0,unfocused.stderr);assert.doesNotMatch(unfocused.stdout,/impact\.diagnostic/);
    const invalid=await runCli(f.root,['patch','impact','HEAD',after],{impactService:service});
    assert.notEqual(invalid.status,0);assert.match(invalid.stderr,/full Git commit SHAs/);
    assert.equal(calls,2);assert.equal(f.sha(),after);assert.equal(f.git('status','--porcelain'),status);
    await assert.rejects(readdir(join(f.root,'.laoban','sessions')),{code:'ENOENT'});
});

test('terminal check progress is evidence even when handover is unfinished or times out',()=>{
    const verifiedAt='2026-12-26T00:00:30.000Z';
    const base=session('interrupted',{filename:'a.zip',manifest,revision:b,patchCheck:true});
    const live:DeliveryHistoryRecord={...base,completed:null,completionMetadata:undefined,active:true,
        liveDelivery:{filename:'a.zip',manifest,revision:b,patchCheck:true,phase:'check failed — handover',
            check:false,headMoved:false,checkCompletedAt:verifiedAt,verificationScope:'whole-project'}};
    for(const record of [live,{...live,timedOut:true as const,active:false}]){
        const result=normalisePlannerEvidence([record],[],'@test/project').verification[0];
        assert.equal(result?.outcome,'failed');
        assert.equal(result?.revision,b);
        assert.equal(result?.wholeProject,true);
        assert.equal(result?.completed,verifiedAt);
    }
    const moved={...live,liveDelivery:{...live.liveDelivery,headMoved:true}};
    assert.equal(normalisePlannerEvidence([moved],[],'@test/project').verification[0]?.outcome,'inconclusive');
    const notPinned={...live,liveDelivery:{...live.liveDelivery,workerDispatch:true,workerRevision:c}};
    assert.equal(normalisePlannerEvidence([notPinned],[],'@test/project').verification[0]?.outcome,'inconclusive');
    const incomplete={...live,liveDelivery:{...live.liveDelivery,checkCompletedAt:undefined},timedOut:true as const};
    assert.equal(normalisePlannerEvidence([incomplete],[],'@test/project').verification[0]?.outcome,'unverified');
    const finished={...base,completionMetadata:{delivery:{...live.liveDelivery,check:true},
        git:{kind:'repository',commitSha:c,commitMessage:'later',dirty:false,changedFiles:[]}}};
    assert.equal(normalisePlannerEvidence([finished],[],'@test/project').verification[0]?.outcome,'passed');
});
