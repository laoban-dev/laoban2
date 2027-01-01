import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {TaskActivityInspection,TaskActivityRow} from '../src/delivery-inspection';
import {activityBoundary,selectedTask,visibleTasks,activitySelection,taskCommitId} from '../src/browser/task-activity-model';
import {selectionFor,detailHref} from '../src/browser/navigation';

const row=(id:string,patchCount:number|null,actions:TaskActivityRow['actions']=[],closed=false):TaskActivityRow=>({id,title:id+' title',patchCount,commits:[],actions,closed});
const activity:TaskActivityInspection={boundary:{kind:'recorded',head:'abc',tag:'v1.0.0',alternatives:[],complete:true},history:[],rows:[
    row('gui',3),row('closed-with-history',1,[],true),
    row('pending',0,[{delivery:'next.zip',status:'ready',next:'Receive'}]),row('idle',0),row('closed',0,[],true)
]};
const ids=(rows:readonly TaskActivityRow[])=>rows.map(r=>r.id);
test('show only release activity and pending work by default, search IDs/titles and reveal inactive tasks',()=>{
    assert.deepEqual(ids(visibleTasks(activity,'',false,undefined)),['gui','closed-with-history','pending']);
    assert.deepEqual(ids(visibleTasks(activity,'IDLE',true,undefined)),['idle']);
    assert.deepEqual(ids(visibleTasks(activity,'title',true,undefined)),['gui','closed-with-history','pending','idle','closed']);
    assert.deepEqual(ids(visibleTasks(activity,'',false,'closed')),['gui','closed-with-history','pending','closed']);
});
test('default selects first visible task and exact task links retain selection, even outside the visible filter',()=>{
    const filtered=visibleTasks(activity,'pending',false,undefined);
    assert.equal(selectedTask(activity,filtered,undefined)?.id,'pending');
    assert.equal(selectedTask(activity,filtered,'closed')?.id,'closed');
    assert.equal(selectedTask(activity,filtered,'unknown'),undefined);
    assert.equal(selectedTask(activity,[],undefined),undefined);
});
test('unknown counts remain visible and local tag, missing history and ambiguity are explicit',()=>{
    const unknown:TaskActivityInspection={boundary:{kind:'unavailable'},history:[],rows:[row('unknown',null)]};
    assert.deepEqual(ids(visibleTasks(unknown,'',false,undefined)),['unknown']);
    assert.equal(activityBoundary(unknown),'Release comparison unavailable — patch counts unknown.');
    assert.equal(activityBoundary(activity),'Since v1.0.0 · Local tags, not confirmed publication');
    assert.equal(activityBoundary({...activity,boundary:{kind:'recorded',head:'abc',tag:null,alternatives:['v1.0.0'],complete:false}}),
        'All reachable history (no local release tag) · Local tags, not confirmed publication · Incomplete Git history; observed commits only · Other ancestral baselines: v1.0.0');
});

test('selecting an exact commit selects its task and retains it even when the task filter differs',()=>{
    const withHistory:TaskActivityInspection={...activity,history:[{revision:'a',subject:'First',taskId:'gui',number:7,attempt:1},
        {revision:'b',subject:'Other attempt',taskId:'closed-with-history',number:7,attempt:2},{revision:'c',subject:'Manual'}]};
    const selected=activitySelection(withHistory,'pending',false,taskCommitId('b'));
    assert.equal(selected.task?.id,'closed-with-history');
    assert.equal(selected.commit?.revision,'b');
    assert.deepEqual(ids(selected.rows),['closed-with-history','pending']);
    assert.equal(activitySelection(withHistory,'',false,'gui').commit,undefined);
    assert.equal(activitySelection(withHistory,'',false,'gui').task?.id,'gui');
});
test('manual and missing commits do not select an unrelated task; exact hash navigation round-trips',()=>{
    const withHistory={...activity,history:[{revision:'c',subject:'Manual'}]};
    const selected=activitySelection(withHistory,'',false,taskCommitId('c'));
    assert.equal(selected.task,undefined);
    assert.equal(selected.commit?.subject,'Manual');
    const missing=activitySelection(withHistory,'',false,taskCommitId('absent'));
    assert.equal(missing.task,undefined);
    assert.equal(missing.commit,undefined);
    assert.equal(selectionFor(detailHref('tasks',taskCommitId('c'))),'commit:c');
});
