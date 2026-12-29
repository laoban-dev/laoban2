import {projectTaskOverview} from '../../src/task-overview-model';
import type {Recovery} from '../../src/recent-recoveries';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {attentionOutcomes} from '../../src/attention-outcomes';
import {taskOverview,formatOverview,formatTaskOverview,compactPatchName,compactSubject,messageRows} from '../../src/task-overview';
import type {OverviewTask} from '../../src/task-overview';
import type {TaskPatch} from '../../src/task-activity';

const latest:TaskPatch={session:'s-patch-receive',key:'tasks/latest',number:15,filename:'latest.zip',subject:'feat: '+ 'x'.repeat(75),message:'feat: '+ 'x'.repeat(75)+'\n\nExplain purpose',state:'check running',revision:'a'.repeat(40),started:null,completed:null};
const task:OverviewTask={id:'tasks',title:'Tasks and Patchs',history:[latest]};
test('unfinished checks are not claimed to be running, and ambiguous standalone failures are not attributed to the last task',()=>{
    const actions=attentionOutcomes([
        {thread:'tasks',title:task.title,session:latest.session,number:15,filename:'latest.zip',subject:'feat: '+ 'x'.repeat(75),message:'feat: '+ 'x'.repeat(75)+'\n\nExplain purpose',state:'check running'},
        {thread:'tasks',title:task.title,session:'check',number:25,filename:'laoban check',state:'check failed',inspectSession:'check'},
    ],[]);
    const overview=taskOverview([task],actions,undefined,[]);
    assert.equal(overview.rows[0]?.result,'awaiting verification');
    assert.equal(overview.rows[0]?.actions.length,1);
    assert.equal(overview.otherActions[0]?.next,'laoban admin log --failure --session check --clip');
    const text=formatTaskOverview({project:'@test/project',revision:latest.revision!,check:'pending',dirty:false,headMoved:false},overview,[]);
    assert.match(text,/Verification unfinished; if no check is running: laoban check --all --build/);
    assert.doesNotMatch(text,/check running/);
    assert.match(text,/Other project actions[\s\S]*laoban check/);
});

test('one row per outstanding delivery, including identical next actions; idle tasks keep just their latest delivery',()=>{
    const old:TaskPatch={...latest,session:'old-patch-receive',key:'tasks/old',number:23,filename:'old.zip',state:'check failed'};
    const other:TaskPatch={...latest,session:'other-patch-receive',key:'tasks/other',number:24,filename:'other.zip',state:'check running'};
    const idle:OverviewTask={id:'idle',title:'Idle task',history:[{...latest,session:'idle-patch-receive',number:22,filename:'idle.zip',state:'verified'},old]};
    const actions=attentionOutcomes([
        {thread:'tasks',title:task.title,session:old.session,number:old.number,filename:old.filename,state:'check failed'},
        {thread:'tasks',title:task.title,session:other.session,number:other.number,filename:other.filename,state:'check running'},
        {thread:'tasks',title:task.title,session:latest.session,number:latest.number,filename:latest.filename,state:'check pending'},
        {thread:'tasks',title:task.title,filename:'incoming.zip',state:'ready'},
    ],[]);
    const overview=taskOverview([{...task,history:[latest,other,old]},idle],actions,undefined,[]);
    const text=formatTaskOverview({project:'@test/project',revision:latest.revision!,check:'pending',dirty:false,headMoved:false},overview,[]);
    assert.match(text,/Tasks and Patchs.*#15 latest\.zip.*awaiting verification.*Verify when ready/);
    assert.match(text,/^\s+#24 other\.zip.*awaiting verification.*Verify when ready/m);
    assert.match(text,/^\s+#23 old\.zip.*check failed.*task resolve 23/m);
    assert.match(text,/^\s+incoming\.zip.*ready.*patch receive/m);
    assert.match(text,/Idle task.*#22 idle\.zip.*recorded pass.*No outstanding action/);
    assert.equal(text.split('\n').filter(l=>l.includes('Tasks and Patchs')).length,1);
    assert.equal(text.split('\n').filter(l=>l.includes('Idle task')).length,1);
    assert.equal(text.split('\n').filter(l=>l.includes('Verify when ready (see HEAD)')).length,2);
    assert.ok(text.indexOf('#15 latest.zip')<text.indexOf('#24 other.zip'));
    assert.ok(text.indexOf('#24 other.zip')<text.indexOf('#23 old.zip'));
    assert.match(text,/feat: x+…/);assert.doesNotMatch(text,/Explain purpose/);
    const full=formatTaskOverview({project:'@test/project',revision:latest.revision!,check:'pending',dirty:false,headMoved:false},overview,[],true);
    assert.ok(full.includes('feat: '+'x'.repeat(75)));assert.match(full,/Explain purpose/);
});

test('compact columns bound filenames and first-line subjects, preferring natural breaks',()=>{
    const file='laoban-persistent-patch-ids-and-task-context.zip';
    const compact=compactPatchName(file);
    assert.equal(compact.length,36);
    assert.ok(compact.startsWith('laoban-'));
    assert.ok(compact.endsWith('.zip'));
    assert.ok(compact.includes('…'));
    assert.equal(compactSubject('feat(patch): preserve compact status using planner\n\nbody'),'feat(patch): preserve compact…');
    assert.equal(compactSubject('short subject\r\nlong body'),'short subject');
    assert.equal(compactSubject('x'.repeat(80)).length,36);
    assert.equal(compactPatchName('short.zip'),'short.zip');
    assert.deepEqual(messageRows(['x'],1,'subject\nbody',true),[['x','subject'],['','body']]);
});

test('task ordering and actions use typed outcomes, not the wording of a diagnostic',()=>{
    const blocked={thread:'z-blocked',filename:'blocked.zip',state:'blocked',reason:'Verify when ready (see HEAD)'};
    const awaiting={thread:'a-pending',filename:'pending.zip',state:'check pending'};
    const groups=attentionOutcomes([blocked,awaiting],[]);
    assert.deepEqual(groups.needsAttention.map(r=>r.action),[
        {kind:'inspect-delivery'},{kind:'verify',full:false}
    ]);
    const tasks:OverviewTask[]=[{id:'a-pending',title:'A pending',history:[]},{id:'z-blocked',title:'Z blocked',history:[]}];
    const model=projectTaskOverview(tasks,groups,undefined,[]);
    assert.deepEqual(model.rows.map(r=>r.id),['z-blocked','a-pending']);
    assert.deepEqual(model.rows.map(r=>r.actions[0]?.next.kind),['inspect-delivery','await-verification']);
    const formatted=formatOverview(model);
    // The diagnostic is never used as the next action.
    assert.equal(formatted.rows[0]?.actions[0]?.next,'laoban patch inbox --all');
    assert.equal(formatted.rows[1]?.actions[0]?.next,'Verify when ready (see HEAD)');
    assert.equal(formatted.rows[0]?.actions[0]?.status,'blocked');
    assert.equal(formatted.rows[1]?.actions[0]?.status,'awaiting verification');
    assert.ok(!('state' in formatted.rows[0]!.actions[0]!));
});

test('task outcome and recovery provenance remain available before formatting',()=>{
    const recovery:Recovery={patch:latest,failureSession:'failed-check',failure:'check failed',kind:'green',
        proof:{session:'successful-check',revision:latest.revision!,number:42}};
    const model=projectTaskOverview([task],attentionOutcomes([],[]),undefined,[recovery]);
    assert.deepEqual(model.rows[0]?.result,{kind:'recovered',recovery});
    assert.equal(formatOverview(model).rows[0]?.result,'check failed → green at #42');
    const ongoing=projectTaskOverview([task],attentionOutcomes([{
        filename:latest.filename,thread:task.id,session:latest.session,number:latest.number,state:'check pending'
    }],[]),undefined,[recovery]);
    assert.deepEqual(ongoing.rows[0]?.result,{kind:'awaiting'});
    assert.equal(formatOverview(ongoing).rows[0]?.result,'awaiting verification');
});

test('unreceived retry keeps its own filename and message even with an earlier receipt number and session',()=>{
    const actions=attentionOutcomes([{
        thread:task.id,filename:'retry.zip',message:'fix: retry',number:latest.number,deliverySession:latest.session,
        state:'blocked',blocker:{kind:'dirty-workspace',changes:[' M file.ts']}
    }],[]);
    const overview=taskOverview([task],actions,undefined,[]);
    const row=overview.rows[0]?.actions[0];
    assert.equal(row?.delivery,'#15 retry.zip');
    assert.equal(row?.message,'fix: retry');
    assert.equal(row?.status,'Not received — working tree or index dirty');
    assert.equal(row?.next,'git status --short');
});
