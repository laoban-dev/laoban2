import {identifyAttention} from '../../src/attention-identification';
import {deliveryInspection} from '../../src/inspection';
import {commitMessage} from '../../src/delivery/commit-trailers';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {AttentionItem,AttentionView,ChangeManifest,DeliveryHistoryRecord} from '../../src';
import {presentAttention,presentTaskStatus,presentThreads} from '../../src/status-presentation';
import {formatDeliveryHistory} from '../../src/patch-sessions';
import {parseManifest} from '../../src/delivery/manifest';
import {taskPatches} from '../../src/task-activity';
import type {TaskPatch,ResolutionActivity} from '../../src/task-activity';
import type {TaskOverviewRow} from '../../src/task-overview';
import {compileSessionQuery} from '@laoban/command-history';

const project='@test/project';
const revision=(n:number)=>String(n).repeat(40);
const message='fix: verified change\n\nExplain purpose';
const patch=(number:number,thread:string,title:string,change:string,filename:string,state:string):TaskPatch=>{
    const manifest:ChangeManifest={version:1,project,baseRevision:revision(0),thread:{id:thread,title},change:{id:change,attempt:1}};
    return {key:thread+'/'+change,number,session:'2026-12-27-00'+number+'-patch-receive',filename,manifest,message,subject:'fix: verified change',state,
        revision:state==='rebase required'?undefined:revision(number),started:null,completed:null};
};
const item=(p:TaskPatch):AttentionItem=>({thread:p.manifest!.thread.id,title:p.manifest!.thread.title,change:p.manifest!.change.id,attempt:1,filename:p.filename,state:p.state,number:p.number,key:p.key,session:p.session,revision:p.revision,message:p.message});
const red=patch(1,'rebase','Rebase task','needs-rebase','conflict.zip','rebase required');
const green=patch(2,'speed','Speeding up test','fast-tests','green.zip','verified');
const pending=patch(3,'tasks','Tasks and Patchs','scoped-evidence','pending.zip','check pending');
function snapshot():AttentionView{
    return {project,revision:revision(3),check:'pending',session:undefined,dirty:false,headMoved:false,
        history:[pending,green,red],items:[item(red),item(pending),{filename:'incoming.zip',thread:'incoming',title:'Incoming task',state:'ready'}],
        threads:[{id:'rebase',title:'Rebase task',state:'active'},{id:'speed',title:'Speeding up test',state:'active'},
            {id:'tasks',title:'Tasks and Patchs',state:'active'},{id:'idle',title:'Idle task',state:'active'},{id:'closed',title:'Closed task',state:'closed'}],
        resolutions:[],links:[],evidence:[],ancestor:async(a,b)=>a<=b,plan:undefined,threadDeliveries:new Map(),commits:new Map(),normalised:undefined};
}
async function render(write:(output:(line:string)=>void)=>void|Promise<void>){
    let text='';await write(line=>{text+=line;});return text;
}
const tasks=(view:AttentionView,pattern?:string,o:Parameters<typeof presentTaskStatus>[2]={})=>render(out=>presentTaskStatus(view,pattern,o,out));
const attention=(view:AttentionView,o:Parameters<typeof presentAttention>[1]={},limit=5)=>render(out=>presentAttention(view,o,limit,out));

test('task overview, details, history filters and messages use the same acquired view',async()=>{
    const view=snapshot(),before=JSON.stringify(view);
    const overview=await tasks(view);
    assert.match(overview,/fix: verified change/);assert.doesNotMatch(overview,/Explain purpose/);
    assert.match(await tasks(view,undefined,{fullMessage:true}),/Explain purpose/);
    assert.match(await attention(view,{fullMessage:true}),/Explain purpose/);
    assert.match(overview,/HEAD .* — PENDING/);assert.match(overview,/laoban check --all --build/);
    assert.match(overview,/Latest receipt: #3 Tasks and Patchs — scoped-evidence/);
    assert.match(overview,/Rebase task.*conflict\.zip.*rebase required.*task resolve 1/);
    assert.match(overview,/Speeding up test.*green\.zip.*recorded pass.*No outstanding action/);
    assert.match(overview,/Tasks and Patchs.*pending\.zip.*awaiting verification.*Verify when ready/);
    assert.match(overview,/Idle task.*no delivery yet/);assert.match(overview,/Incoming task.*incoming\.zip.*Not received — ready.*patch receive/);
    assert.doesNotMatch(overview,/Closed task|Delivery history|check running/);
    const result=JSON.parse(await tasks(view,undefined,{json:true})) as {overview:{rows:TaskOverviewRow[]};tasks:{id:string}[]};
    assert.deepEqual(result.tasks.map(t=>t.id).sort(),['idle','incoming','rebase','speed','tasks']);
    assert.equal(result.overview.rows.find(r=>r.id==='rebase')?.actions[0]?.next,'task resolve 1');
    assert.match(await tasks(view,undefined,{all:true}),/Closed task \(closed\)/);
    assert.match(await tasks(view,'SPEED'),/Delivery history[\s\S]*fix: verified change/);
    assert.match(await tasks(view,undefined,{full:true}),/Task: Speeding up test[\s\S]*Delivery history/);
    assert.match(await tasks(view,'missing'),/No matching development tasks/);
    await assert.rejects(tasks(view,'['),/Invalid task regular expression/);
    assert.equal(JSON.stringify(view),before);
});

test('resolution request and ignore change actions, not retained delivery evidence',async()=>{
    const view=snapshot();
    const resolution:ResolutionActivity={targetSession:red.session,key:red.key,number:red.number,filename:red.filename,task:'rebase',copied:true,session:'resolve',started:null,completed:null};
    identifyAttention(view.items,view.history,[resolution]);view.resolutions.push(resolution);
    assert.match(await tasks(view),/Rebase task.*Paste handover #1 \/ await response/);
    identifyAttention(view.items,view.history,[{...resolution,copied:false,ignored:true}]);
    assert.match(await tasks(view),/1 ignored/);
    assert.doesNotMatch(await tasks(view),/task resolve 1(?:\s|$)/);
    assert.equal(view.history.find(p=>p.key===red.key)?.state,'rebase required');
    const present:AttentionItem={...item(green),state:'present',ignoredPresent:true,reason:'Exact change already present',matchedRevision:revision(2)};
    const independent:AttentionItem={filename:'laoban check',thread:'rebase',state:'check failed',number:1,inspectSession:'check',ignoredPresent:true};
    view.items.push(present,independent);
    const data=await deliveryInspection(view);
    assert.equal(data.ignored.length,data.tasks.overview.ignored);
    assert.deepEqual(data.ignored.map(i=>[i.row.filename,i.taskId,i.kind,i.ignoreSession]),[
        ['conflict.zip','rebase','investigation','resolve'],
        ['green.zip','speed','already-present',green.session],
        ['laoban check',undefined,'already-present',undefined]
    ]);
    assert.equal(data.ignored[1]?.row.matchedRevision,revision(2));
    assert.equal(data.ignored[1]?.row.reason,'Exact change already present');
    assert.equal(data.ignored[2]?.row.inspectSession,'check');
    assert.deepEqual(data.ignored.map(i=>i.row.filename),data.patches.actions.ignored.map(i=>i.filename));
});

test('incoming, blocked and retained thread rows display from evidence',async()=>{
    const view=snapshot();
    view.items=[{filename:'ready.zip',thread:'review',title:'Review',state:'ready',subject:'fix: verified change'}];
    assert.match(await attention(view),/^PATCH FILE\s+#\s+TASK\s+COMMIT MESSAGE\s+STATUS\s+NEXT ACTION$/m);
    assert.match(await attention(view),/^ready\.zip\s+—\s+Review\s+fix: verified change\s+Not received — ready\s+patch receive$/m);
    const threads=JSON.parse(await render(out=>presentThreads(view,{json:true},out))) as {id:string;state:string;summary:string}[];
    assert.equal(threads.find(t=>t.id==='review')?.state,'incoming');
    assert.equal(threads.find(t=>t.id==='review')?.summary,'ready');
    assert.ok(!threads.some(t=>t.id==='closed'));
    const reason='Working tree or index is not clean';
    view.items=['one.zip','two.zip'].map(filename=>({filename,state:'blocked',reason,blocker:{kind:'dirty-workspace',changes:[' M source.ts']}}));
    view.dirty=true;view.check='inconclusive';
    const text=await attention(view);assert.match(text,/^HEAD .* INCONCLUSIVE \(working tree dirty\)$/m);
    for(const name of ['one.zip','two.zip'])assert.match(text,new RegExp(name.replace('.','\\.')+'.*Not received — working tree or index dirty\\s+git status --short'));
    assert.equal(text.split("git status --short").length-1,2);
    const conflict={...item(red),archive:'handover.zip',reason:'Conflict in source.txt'};
    view.items=[conflict];
    assert.match(await attention(view),/conflict\.zip.*task resolve 1/);
    assert.match(await attention(view,{full:true}),/Reason: Conflict in source.txt[\s\S]*AI handover ZIP: handover.zip/);
});

test('last limits recent outcomes independently of actions and limits raw history only when requested',async()=>{
    const view=snapshot(),one=patch(1,'review','Review','one','one.zip','verified'),two=patch(2,'review','Review','two','two.zip','verified');
    const conflict=patch(3,'review','Review','conflict','conflict.zip','rebase required');
    const records:DeliveryHistoryRecord[]=[one,two,conflict].map((p,i)=>({session:p.session,started:'2026-12-27T00:00:0'+i+'Z',completed:'2026-12-27T00:00:0'+i+'Z',
        succeeded:i!==2,commandsSucceeded:i!==2,evidenceSucceeded:true,invocation:{metadata:{command:'patch'}},completionMetadata:{delivery:{manifest:p.manifest,filename:p.filename,patchNumber:p.number,revision:p.revision,patchCheck:i!==2,...(i!==2?{check:true,headMoved:false,checkCompletedAt:'2026-12-27T00:00:0'+i+'Z'}:{})}}}));
    view.history=taskPatches(records,parseManifest,project);view.items=[item(conflict)];
    const normal=JSON.parse(await attention(view,{json:true})) as {items:AttentionItem[];recent:TaskPatch[]};
    const limited=JSON.parse(await attention(view,{json:true},1)) as typeof normal;
    assert.deepEqual(limited.items,normal.items);assert.equal(normal.recent.length,2);assert.equal(limited.recent.length,1);assert.equal(limited.recent[0]?.filename,'two.zip');
    const text=await attention(view,{},1);assert.match(text,/Needs resolution/);assert.match(text,/Recently verified/);
    const raw=JSON.parse(formatDeliveryHistory('/repo',project,records,{json:true},1)) as {rows:{filename:string}[]};
    assert.equal(raw.rows.length,1);assert.equal(raw.rows[0]?.filename,'conflict.zip');
    for(const last of ['0','-1','1.5','no'])assert.ok(!('value' in compileSessionQuery({last})));
});

test('scoped failures remain outstanding despite later green evidence; investigation receipts remain visible',async()=>{
    const view=snapshot();
    const failed={...green,state:'check failed'};
    view.history=[pending,failed];
    view.items=[{...item(failed),failureIds:['scope-a']}];
    view.evidence=[{revision:revision(3),state:'passed',session:pending.session},{revision:revision(2),state:'failed',session:failed.session}];
    const resolution:ResolutionActivity={targetSession:failed.session,key:failed.key,number:failed.number,filename:failed.filename,task:'speed',copied:false,session:'no-change',started:null,completed:null,noChange:{requestSession:'request',reason:'investigated scope'}};
    view.resolutions.push(resolution);
    const result=JSON.parse(await attention(view,{json:true}));
    assert.deepEqual(result.recovered,[]);
    assert.equal(result.items[0].failureIds[0],'scope-a');
    assert.ok(!('commits' in result));assert.ok(!('normalised' in result));
    assert.doesNotMatch(await tasks(view),/Recently recovered/);
    assert.match(await tasks(view,'speed'),/no change — investigated scope/);
    view.items=[];
    assert.equal(JSON.parse(await attention(view,{json:true})).recovered.length,1);
});

test('receipt presentation separates unreceived files from verification, preserves corrective attempt numbers and JSON',async()=>{
    const view=snapshot();
    view.items=[
        item(pending),item(red),
        {filename:'retry.zip',state:'ready',number:1},
        {filename:'blocked.zip',state:'blocked',blocker:{kind:'dirty-workspace',changes:[' M a.ts']}},
        {filename:'closed.zip',state:'closed-thread',thread:'closed'},
        {filename:'broken.zip',state:'invalid',reason:'Malformed manifest'},
        {filename:'interrupted.zip',state:'interrupted — receive to recover'},
        {filename:'present.zip',state:'present'}
    ];
    for(const full of [false,true]){
        const text=await attention(view,{full});
        const notReceived=text.split('\nNot received\n')[1]!.split('\n\n')[0]!;
        assert.match(notReceived,/retry\.zip\s+1.*Not received — ready\s+patch receive/);
        assert.match(notReceived,/blocked\.zip.*Not received — working tree or index dirty\s+git status --short/);
        assert.match(notReceived,/closed\.zip.*Not received — thread closed\s+task reopen closed/);
        assert.match(notReceived,/broken\.zip.*Not received — invalid delivery\s+Replace invalid ZIP; patch receive/);
        assert.doesNotMatch(notReceived,/pending\.zip|interrupted\.zip|present\.zip/);
        assert.match(text,/conflict\.zip.*Not received — rebase required/);
        assert.match(text,/pending\.zip.*check pending/);
        assert.match(text,/interrupted\.zip.*interrupted — receive to recover/);
    }
    const json=JSON.parse(await attention(view,{json:true}));
    assert.equal(json.actions.incoming[0].status,'ready');
    assert.ok(json.actions.needsAttention.some((row:{filename:string;status:string})=>row.filename==='blocked.zip'&&row.status==='blocked'));
    assert.equal(json.items.find((row:AttentionItem)=>row.filename==='blocked.zip').blocker.kind,'dirty-workspace');
});

test('task status overview and details share receipt labels without relabelling verification',async()=>{
    const view=snapshot();
    view.dirty=true;view.check='inconclusive';
    view.items=[item(pending),item(red),
        {thread:'tasks',filename:'blocked.zip',state:'blocked',blocker:{kind:'dirty-workspace',changes:[' M source.ts']}},
        {thread:'tasks',filename:'waiting.zip',state:'blocked',blocker:{kind:'pending-delivery'}},
        {thread:'tasks',filename:'ready.zip',state:'ready'},
        {thread:'tasks',filename:'bad.zip',state:'invalid'},
        {thread:'closed',filename:'closed.zip',state:'closed-thread'},
        {filename:'unattributed.zip',state:'invalid'}
    ];
    for(const options of [{},{full:true}]){
        const text=await tasks(view,undefined,options);
        assert.match(text,/blocked\.zip.*Not received — working tree or index dirty.*git status --short/);
        assert.match(text,/waiting\.zip.*Not received — interrupted delivery pending.*patch receive/);
        assert.match(text,/ready\.zip.*Not received — ready.*patch receive/);
        assert.match(text,/bad\.zip.*Not received — invalid delivery.*Replace invalid ZIP/);
        assert.match(text,/closed\.zip.*Not received — thread closed.*task reopen closed/);
        assert.match(text,/conflict\.zip.*Not received — rebase required/);
        assert.match(text,/pending\.zip.*(?:awaiting verification|check pending)/);
    }
    assert.match(await tasks(view,undefined),/unattributed\.zip.*Not received — invalid delivery/);
    assert.match(await tasks(view,'tasks'),/blocked\.zip.*Not received — working tree or index dirty/);
    const data=JSON.parse(await tasks(view,undefined,{json:true}));
    const actions=data.overview.rows.find((row:TaskOverviewRow)=>row.id==='tasks').actions;
    assert.equal(actions.find((a:{filename:string})=>a.filename==='blocked.zip').status,'blocked');
    assert.equal(actions.find((a:{filename:string})=>a.filename==='ready.zip').status,'ready');
});

test('workbench uses the exact shared CLI JSON projections and preserves Git provenance',async()=>{
    const view=snapshot();
    view.commits.set(revision(2),commitMessage({manifest:green.manifest!,message},{patchNumber:2,filename:green.filename}));
    view.commits.set(revision(1),'Ordinary human commit');
    const before=JSON.stringify(view);
    const data=JSON.parse(JSON.stringify(await deliveryInspection(view)));
    assert.deepEqual(data.tasks,JSON.parse(await tasks(view,undefined,{all:true,json:true})));
    assert.deepEqual(data.patches,JSON.parse(await attention(view,{json:true})));
    assert.ok(data.tasks.overview.rows.some((r:{id:string;closed:boolean})=>r.id==='closed'&&r.closed));
    assert.equal(data.commits[0].delivery.patchNumber,2);
    assert.equal(data.commits[0].delivery.thread,'speed');
    assert.equal(data.commits[1].delivery,undefined);
    assert.equal(JSON.stringify(view),before);
});
