import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalisePlannerEvidence} from '../src/evidence/adapter';
import {normaliseDeliveryFacts} from '../src/evidence/delivery-facts';
import type {DeliveryHistoryRecord} from '../src';
import type {ChangeManifest} from '../src/delivery/manifest';
import type {TaskPatch} from '../src/task-activity';

const project='@test/project',parent='a'.repeat(40),revision='b'.repeat(40);
const manifest:ChangeManifest={version:1,project,baseRevision:parent,thread:{id:'quality',title:'Quality'},change:{id:'change',attempt:1}};
const sessionId=(n:number)=>'2026-12-29-'+String(n).padStart(3,'0')+'-patch-receive';
const started='2026-12-29T01:00:00Z',completed='2026-12-29T01:01:00Z';
const row=(n:number,delivery:Record<string,unknown>,succeeded=true):DeliveryHistoryRecord=>({
    session:sessionId(n),started,completed,succeeded,commandsSucceeded:succeeded,evidenceSucceeded:true,
    invocation:null,completionMetadata:{delivery:{filename:'change.zip',...delivery}}
});
const compactImpact={version:2,before:{kind:'revision',sha:parent},after:{kind:'revision',sha:revision},
    paths:{kind:'known',value:['m/a.ts']},impact:{kind:'known',value:{changed:['m'],affected:['m','dependent'],fullValidation:false}}};
const unknownImpact={kind:'missing',reasons:['No impact evidence for the exact integrated revision and parent']};

test('admission and integration preserve ordered attempts, identity, references and exact impact',()=>{
    const first=row(1,{manifest,patchNumber:8,revision:'invalid',patchCheck:false},false);
    const resolves=[{number:8,session:sessionId(1),key:'quality/change'}];
    const next={...manifest,change:{id:'change',attempt:2},resolves,supersedes:['quality/older']};
    const integrated=row(2,{manifest:next,patchNumber:8,revision,parentRevision:parent,patchCheck:true,impact:compactImpact});
    const ignoredManifest={...manifest,change:{id:'present',attempt:1}};
    const ignored=row(3,{manifest:ignoredManifest,patchNumber:9,ignoredPresent:true});
    const foreign=row(4,{manifest:{...manifest,project:'other'},revision,patchCheck:true});
    const input=[integrated,foreign,first,ignored];
    const before=structuredClone(input);
    const result=normalisePlannerEvidence(input,[],project);
    assert.deepEqual(result.integrations,[{
        task:manifest.thread,session:sessionId(2),key:'quality/change',number:8,attempt:2,revision,parent,started,completed,resolves,
        paths:{kind:'known',value:['m/a.ts']},affected:{kind:'known',value:['m','dependent']},changed:['m'],fullValidation:false
    }]);
    assert.deepEqual(result.admissions,[
        {task:manifest.thread,session:sessionId(3),key:'quality/present',number:9,attempt:1,outcome:'ignored-present',revision:null,supersedes:[]},
        {task:manifest.thread,session:sessionId(2),key:'quality/change',number:8,attempt:2,outcome:'integrated',revision,supersedes:['quality/older']},
        {task:manifest.thread,session:sessionId(1),key:'quality/change',number:8,attempt:1,outcome:'rebase',revision:null,supersedes:[]}
    ]);
    assert.deepEqual(input,before);
});

test('admission outcomes are independently decided from integration evidence',()=>{
    type Scenario={patchCheck:unknown;revision:unknown;ignoredPresent:boolean;succeeded:boolean;integrated:boolean;admission:string|undefined};
    const cases:readonly Scenario[]=[
        {patchCheck:true,revision,ignoredPresent:false,succeeded:false,integrated:true,admission:'integrated'},
        {patchCheck:true,revision:'invalid',ignoredPresent:false,succeeded:true,integrated:false,admission:undefined},
        {patchCheck:false,revision,ignoredPresent:false,succeeded:true,integrated:false,admission:'rebase'},
        {patchCheck:undefined,revision,ignoredPresent:false,succeeded:true,integrated:false,admission:undefined},
        {patchCheck:'true',revision,ignoredPresent:false,succeeded:true,integrated:false,admission:undefined},
        {patchCheck:false,revision:null,ignoredPresent:true,succeeded:true,integrated:false,admission:'ignored-present'},
        {patchCheck:false,revision:null,ignoredPresent:true,succeeded:false,integrated:false,admission:'rebase'},
        {patchCheck:true,revision,ignoredPresent:true,succeeded:true,integrated:true,admission:'ignored-present'}
    ];
    for(const c of cases){
        const record=row(1,{manifest,patchCheck:c.patchCheck,revision:c.revision,ignoredPresent:c.ignoredPresent},c.succeeded);
        const result=normalisePlannerEvidence([record],[],project);
        assert.equal(result.integrations.length,c.integrated?1:0);
        assert.deepEqual(result.admissions.map(a=>a.outcome),c.admission===undefined?[]:[c.admission]);
        if(c.admission!==undefined)assert.equal(result.admissions[0]?.revision,c.revision===revision?revision:null);
    }
});

test('live and legacy integrations retain evidence without inventing admissions or impact',()=>{
    const original=row(1,{manifest,revision,parentRevision:parent,patchNumber:8,patchCheck:true,impact:compactImpact});
    const legacy:DeliveryHistoryRecord={...row(2,{revision,parentRevision:'invalid',patchCheck:true,impact:compactImpact}),started:null,completed:null};
    const live:DeliveryHistoryRecord={...row(3,{manifest,revision:parent,patchCheck:false}),completed:null,active:true,timedOut:true,
        liveDelivery:{filename:'change.zip',manifest,revision,parentRevision:parent,patchCheck:true,impact:compactImpact}};
    const result=normalisePlannerEvidence([legacy,live,original],[],project);
    const identity={task:manifest.thread,key:'quality/change',number:8};
    assert.deepEqual(result.integrations,[
        {...identity,session:sessionId(3),attempt:1,revision,parent,started,
            paths:{kind:'known',value:['m/a.ts']},affected:{kind:'known',value:['m','dependent']},changed:['m'],fullValidation:false},
        {...identity,session:sessionId(1),attempt:1,revision,parent,started,completed,
            paths:{kind:'known',value:['m/a.ts']},affected:{kind:'known',value:['m','dependent']},changed:['m'],fullValidation:false},
        {...identity,session:sessionId(2),attempt:null,revision,parent:null,paths:unknownImpact,affected:unknownImpact}
    ]);
    assert.deepEqual(result.admissions.map(a=>a.session),[sessionId(3),sessionId(1)]);
    assert.deepEqual(result.verification.find(v=>v.session===sessionId(3))?.outcome,'unverified');
});

test('a task history entry without a recorded delivery supplies neither fact',()=>{
    const patch:TaskPatch={key:'quality/change',number:8,session:sessionId(1),filename:'change.zip',manifest,revision,
        state:'check pending',started,completed};
    assert.deepEqual(normaliseDeliveryFacts([patch],new Map(),new Map()),{integrations:[],admissions:[]});
});
