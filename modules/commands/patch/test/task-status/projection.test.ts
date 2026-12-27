import {test} from 'node:test';
import assert from 'node:assert/strict';
import {attentionActions} from '../../src/attention-actions';
import {taskOverview,formatTaskOverview,compactPatchName,compactSubject,messageRows} from '../../src/task-overview';
import type {OverviewTask} from '../../src/task-overview';
import type {TaskPatch} from '../../src/task-activity';

const latest:TaskPatch={session:'s-patch-receive',key:'tasks/latest',number:15,filename:'latest.zip',subject:'feat: '+ 'x'.repeat(75),message:'feat: '+ 'x'.repeat(75)+'\n\nExplain purpose',state:'check running',revision:'a'.repeat(40),started:null,completed:null};
const task:OverviewTask={id:'tasks',title:'Tasks and Patchs',history:[latest]};
test('unfinished checks are not claimed to be running, and ambiguous standalone failures are not attributed to the last task',()=>{
    const actions=attentionActions([
        {thread:'tasks',title:task.title,session:latest.session,number:15,filename:'latest.zip',subject:'feat: '+ 'x'.repeat(75),message:'feat: '+ 'x'.repeat(75)+'\n\nExplain purpose',state:'check running'},
        {thread:'tasks',title:task.title,session:'check',number:25,filename:'laoban check',state:'check failed',inspectSession:'check'},
    ],[]);
    const overview=taskOverview([task],actions,undefined,[]);
    assert.equal(overview.rows[0]?.result,'awaiting verification');
    assert.equal(overview.rows[0]?.actions.length,1);
    assert.equal(overview.otherActions[0]?.next,'laoban log --failure --session check --clip');
    const text=formatTaskOverview({project:'@test/project',revision:latest.revision!,check:'pending',dirty:false,headMoved:false},overview,[]);
    assert.match(text,/Verification unfinished; if no check is running: laoban check --all --build/);
    assert.doesNotMatch(text,/check running/);
    assert.match(text,/Other project actions[\s\S]*laoban check/);
});

test('one row per outstanding delivery, including identical next actions; idle tasks keep just their latest delivery',()=>{
    const old:TaskPatch={...latest,session:'old-patch-receive',key:'tasks/old',number:23,filename:'old.zip',state:'check failed'};
    const other:TaskPatch={...latest,session:'other-patch-receive',key:'tasks/other',number:24,filename:'other.zip',state:'check running'};
    const idle:OverviewTask={id:'idle',title:'Idle task',history:[{...latest,session:'idle-patch-receive',number:22,filename:'idle.zip',state:'verified'},old]};
    const actions=attentionActions([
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
