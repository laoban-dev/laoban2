import {test} from 'node:test';
import assert from 'node:assert/strict';
import {releaseHistory,releaseTags} from '../src/releases/history';
import {commitMessage} from '../src/delivery/commit-trailers';
import {taskActivityProjection} from '../src/task-activity-inspection';
import type {TaskOverviewRow} from '../src/task-overview';

const message=(thread:string,change:string,title:string,number?:number)=>commitMessage({
    manifest:{version:1,project:'demo',baseRevision:null,baseSnapshot:'review.zip',thread:{id:thread,title:thread},change:{id:change,attempt:2}},
    message:title+'\n\nBody not a list title.'
},number===undefined?undefined:{patchNumber:number,filename:'delivery.zip'});
const rows:Pick<TaskOverviewRow,'id'|'title'|'closed'|'actions'>[]=[
    {id:'idle',title:'Idle',closed:false,actions:[]},
    {id:'gui',title:'GUI',closed:false,actions:[]},
    {id:'pending',title:'Pending',closed:false,actions:[{stage:'incoming',filename:'next.zip',delivery:'#8 next.zip',number:8,message:'feat: upcoming\n\nDetails',status:'ready',next:'Receive'}]},
    {id:'old',title:'Old',closed:true,actions:[]}
];
const commits=[
    {revision:'e',message:message('gui','new','feat: latest',7)},
    {revision:'d',message:message('retired','other','fix: older unnumbered')},
    {revision:'c',message:'Manual commit'},
    {revision:'b',message:message('old','published','feat: already released',2)},
    {revision:'a',message:'Initial'}
];
const history={head:'e',complete:true,commits,revisions:commits.map((c,i)=>({revision:c.revision,parents:commits[i+1]?[commits[i+1]!.revision]:[]}))};
const tags=releaseTags([{tag:'v1.0.0',revision:'b',date:'2027-01-01T00:00:00Z'},{tag:'v9.0.0',revision:'off-head',date:'2027-01-01T00:00:00Z'}]);
const comparison=releaseHistory({history,tags,dirty:false}).changes();

test('activity counts exact integrated commits in the CLI range, including unnumbered and historical-only tasks',()=>{
    const data=taskActivityProjection(rows,comparison);
    assert.deepEqual(data.boundary,{kind:'recorded',head:'e',tag:'v1.0.0',alternatives:[],complete:true});
    assert.deepEqual(data.rows.map(r=>[r.id,r.patchCount]),[['gui',1],['retired',1],['pending',0],['idle',0],['old',0]]);
    assert.deepEqual(data.rows[0]?.commits,[{revision:'e',subject:'feat: latest',number:7,attempt:2}]);
    assert.deepEqual(data.rows[1]?.commits,[{revision:'d',subject:'fix: older unnumbered',attempt:2}]);
    assert.equal(data.rows[2]?.actions[0]?.subject,'feat: upcoming');
    assert.equal(data.rows[2]?.actions[0]?.status,'ready');
    assert.equal(data.rows[4]?.closed,true);
});
test('unknown counts are not zero, pending evidence survives, and incomplete/ambiguous comparison is labelled',()=>{
    const unavailable=taskActivityProjection(rows,undefined);
    assert.deepEqual(unavailable.boundary,{kind:'unavailable'});
    assert.deepEqual(unavailable.rows.map(r=>r.patchCount),[null,null,null,null]);
    assert.equal(unavailable.rows[0]?.actions[0]?.subject,'feat: upcoming');
    const uncertain=taskActivityProjection(rows,{...comparison,complete:false,baselineAlternatives:[{tag:'v1.1.0',version:'1.1.0',revision:'b',date:'2027-01-01T00:00:00Z'}]});
    assert.deepEqual(uncertain.boundary,{kind:'recorded',head:'e',tag:'v1.0.0',alternatives:['v1.1.0'],complete:false});
});
test('no release tag counts all observed history; a new tag at the same HEAD excludes already released patches',()=>{
    const initial=taskActivityProjection(rows,releaseHistory({history,tags:[],dirty:false}).changes());
    assert.deepEqual(initial.rows.map(r=>[r.id,r.patchCount]),[['gui',1],['retired',1],['old',1],['pending',0],['idle',0]]);
    const tagged=taskActivityProjection(rows,releaseHistory({history,tags:releaseTags([{tag:'v2.0.0',revision:'e',date:'2027-01-01T00:00:00Z'}]),dirty:false}).changes());
    assert.deepEqual(tagged.rows.map(r=>[r.id,r.patchCount]),[['pending',0],['gui',0],['idle',0],['old',0]]);
});

test('Git pane uses the exact ordered release range, including ordinary commits without delivery identity',()=>{
    const data=taskActivityProjection(rows,comparison);
    assert.deepEqual(data.history,[
        {revision:'e',subject:'feat: latest',number:7,attempt:2,taskId:'gui'},
        {revision:'d',subject:'fix: older unnumbered',attempt:2,taskId:'retired'},
        {revision:'c',subject:'Manual commit'}
    ]);
    assert.deepEqual(taskActivityProjection(rows,undefined).history,[]);
});
