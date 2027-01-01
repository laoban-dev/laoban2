import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {ProjectOverview} from '@laoban/module-discovery';
import type {DeliveryInspection,InspectionHead} from '../src/delivery-inspection';
import type {WorkerPoolDiagnostics} from '@laoban/worker';
import {deliveryCards,placeholder,qualityCard,releaseCard,verificationCard,workerCard} from '../src/browser/dashboard-model';

const revision='a'.repeat(40),other='b'.repeat(40),session='2027-01-01-001-check';
const git:ProjectOverview['git']={kind:'repository',commitSha:revision,dirty:false,commitMessage:'Long commit',changedFiles:[]};
const inspection=(head:InspectionHead):DeliveryInspection=>({
    ignored:[],tasks:{head,overview:{rows:[],failedScopes:[],otherActions:[],ignored:1},tasks:[]},
    patches:{...head,items:[],actions:{incoming:[{filename:'next.zip',status:'incoming',task:'gui',nextAction:'Receive'}],
        ignored:[{filename:'ignored.zip',status:'ignored',task:'gui',nextAction:'None'}]},recent:[],recovered:[],links:[]},
    threads:[{id:'gui',title:'GUI',state:'active',summary:''},{id:'closed',title:'Closed',state:'closed',summary:''},{id:'incoming',title:'Incoming',state:'incoming',summary:''}],
    next:'Receive next.zip',commits:[],history:[],verification:[]
});
const data=inspection({revision,check:'passed',dirty:false,headMoved:false,session});

test('planner outcome is displayed only for the same clean tree; dirty, moved and unavailable Git never look verified',()=>{
    assert.equal(verificationCard(data,git).value,'PASSED');
    assert.equal(verificationCard(data,git).tone,'good');
    assert.equal(verificationCard(data,git).href,'#sessions/'+session);
    assert.equal(verificationCard(data,{...git,dirty:true}).value,'Working tree unverified');
    for(const head of [{...data.tasks.head,revision:other},{...data.tasks.head,headMoved:true}])
        assert.equal(verificationCard(inspection(head),git).value,'Not current');
    assert.equal(verificationCard(data,{kind:'unavailable',reason:'No Git'}).tone,'attention');
    assert.equal(verificationCard(inspection({...data.tasks.head,check:'failed'}),git).value,'FAILED');
    assert.equal(verificationCard(inspection({...data.tasks.head,dirty:true}),git).tone,'attention');
});
test('action counts exclude ignored rows and enabled threads are not inferred active from incoming or closed work',()=>{
    const [actions,tasks]=deliveryCards(data);
    assert.equal(actions?.value,'1');assert.equal(actions?.detail,'Receive next.zip');assert.equal(actions?.href,'#patches');
    assert.equal(tasks?.value,'1');assert.equal(tasks?.href,'#tasks');
    assert.match(tasks?.detail??'',/not a measure of live activity/);
    assert.equal(deliveryCards({...data,threads:[],patches:{...data.patches,actions:{ignored:data.patches.actions.ignored!}}})[0]?.value,'0');
});
test('worker availability uses the scheduling predicate, not just idle status or registration count',()=>{
    const row=(name:string,status:'idle'|'busy'|'stopping',execution:boolean)=>({registration:{id:name,name},
        heartbeat:{timestamp:10,status,...(execution?{execution:true as const}:{})},diagnostics:{heartbeatAgeMs:0}});
    const pool:WorkerPoolDiagnostics={observedAt:10,summary:'1 available',live:[row('ready','idle',true),row('no-execution','idle',false),row('busy','busy',true),row('stopping','stopping',true)],
        expired:[{registration:{id:'expired',name:'expired'},heartbeat:{timestamp:0,status:'idle',execution:true},heartbeatAgeMs:10}]};
    assert.equal(workerCard(pool).value,'1 / 4');assert.equal(workerCard(pool).detail,pool.summary);
    assert.equal(workerCard(pool).tone,'attention');assert.equal(workerCard(pool).href,'#workers');
});
test('quality and release cards retain recorded evidence, missing values, ambiguity and freshness',()=>{
    const quality={kind:'recorded' as const,session,finishedAt:'2027-01-01T00:00:00Z',succeeded:true,verifiedRevision:revision};
    assert.equal(qualityCard(quality,git).tone,'good');
    assert.match(qualityCard(quality,{...git,dirty:true}).detail,/Not verified/);
    assert.equal(qualityCard({...quality,verifiedRevision:other},git).tone,'attention');
    assert.equal(qualityCard({kind:'unavailable'},git).value,'Unavailable');
    const release={kind:'recorded' as const,head:revision,complete:false,dirty:true,baseline:'v1.0.0',alternatives:['v1.1.0'],commits:0};
    const card=releaseCard(release,git);assert.equal(card.value,'0');assert.equal(card.tone,'attention');
    assert.match(card.detail,/Since v1.0.0.*not publication.*Incomplete history.*v1.1.0/);
    assert.match(releaseCard({...release,head:other,baseline:null},git).detail,/No reachable local release tag.*HEAD differs/);
    assert.equal(releaseCard({kind:'unavailable'},git).value,'Unavailable');
    assert.equal(placeholder('Workers',{kind:'error',message:'private'},'#workers').value,'Unavailable');
    assert.equal(placeholder('Workers',{kind:'loading'},'#workers').value,'Loading…');
});
