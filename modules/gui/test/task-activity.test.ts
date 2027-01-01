import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {TaskActivityInspection,TaskActivityRow} from '../src/delivery-inspection';
import {activityBoundary,selectedTask,visibleTasks} from '../src/browser/task-activity-model';

const row=(id:string,patchCount:number|null,actions:TaskActivityRow['actions']=[],closed=false):TaskActivityRow=>({id,title:id+' title',patchCount,commits:[],actions,closed});
const activity:TaskActivityInspection={boundary:{kind:'recorded',head:'abc',tag:'v1.0.0',alternatives:[],complete:true},rows:[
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
    const unknown:TaskActivityInspection={boundary:{kind:'unavailable'},rows:[row('unknown',null)]};
    assert.deepEqual(ids(visibleTasks(unknown,'',false,undefined)),['unknown']);
    assert.equal(activityBoundary(unknown),'Release comparison unavailable — patch counts unknown.');
    assert.equal(activityBoundary(activity),'Since v1.0.0 · Local tags, not confirmed publication');
    assert.equal(activityBoundary({...activity,boundary:{kind:'recorded',head:'abc',tag:null,alternatives:['v1.0.0'],complete:false}}),
        'All reachable history (no local release tag) · Local tags, not confirmed publication · Incomplete Git history; observed commits only · Other ancestral baselines: v1.0.0');
});
