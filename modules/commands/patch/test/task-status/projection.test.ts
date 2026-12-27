import {test} from 'node:test';
import assert from 'node:assert/strict';
import {attentionActions} from '../../src/attention-actions';
import {taskOverview,formatTaskOverview} from '../../src/task-overview';
import type {OverviewTask} from '../../src/task-overview';
import type {TaskPatch} from '../../src/task-activity';

const latest:TaskPatch={session:'s-patch-receive',key:'tasks/latest',number:25,filename:'latest.zip',state:'check running',revision:'a'.repeat(40),started:null,completed:null};
const task:OverviewTask={id:'tasks',title:'Tasks and Patchs',history:[latest]};
test('unfinished checks are not claimed to be running, and ambiguous standalone failures are not attributed to the last task',()=>{
    const actions=attentionActions([
        {thread:'tasks',title:task.title,session:latest.session,number:25,filename:'latest.zip',state:'check running'},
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
