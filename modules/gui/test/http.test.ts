import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {request} from 'node:http';
import type {AddressInfo} from 'node:net';
import {listenWorkbench} from '../src/http';
import {assetNames} from '../src/assets';
import {pageFor,pageTitle,pages,selectionFor,detailHref} from '../src/browser/navigation';
import type {SessionInspectionDetail,SessionHistoryOptions} from '@laoban/session';
import type {DeliveryInspection} from '../src/delivery-inspection';
import type {ProjectOverview} from '@laoban/module-discovery';

const overview:ProjectOverview={project:{kind:'project',identity:{name:'actual-project',directory:'project',description:null},version:{value:'2.0.0'}},
    git:{kind:'repository',commitSha:'a'.repeat(40),commitMessage:'test',dirty:false,changedFiles:[]}};

test('HTTP routes serve real queries, refresh evidence, and expose only the intended read-only assets',async t=>{
    const temporary=await mkdtemp(join(tmpdir(),'laoban-http-'));
    t.after(()=>rm(temporary,{recursive:true,force:true}));
    const root=join(temporary,'.laoban','cache','gui');
    await mkdir(root,{recursive:true});
    await Promise.all([...assetNames,'secret.txt'].map(file=>writeFile(join(root,file),file)));
    let data=overview;
    let workerCalls=0,failPool=false;
    const logs:string[][]=[];
    const queries:SessionHistoryOptions[]=[];
    const sessionId='2026-12-31-001-check';
    const detail:SessionInspectionDetail={
        row:{session:sessionId,commandLine:'check',status:'unknown',started:null,completed:null,commandsSucceeded:null,evidenceSucceeded:null,git:null,activeMarker:true},
        commands:[],stages:[],invocations:[],events:[],logs:['logs/module-test/compile.log'],failureReport:false,warnings:[]
    };
    const sessionLogs:string[][]=[];
    const head={revision:'a'.repeat(40),check:'inconclusive',dirty:true,headMoved:false};
    let deliveryCalls=0,failDeliveries=false;
    const activityRequests:(boolean|undefined)[]=[];
    const deliveries:DeliveryInspection={ignored:[{row:{filename:'ignored.zip',state:'present',number:1},taskId:'gui',task:'GUI',status:'present',kind:'already-present',responses:[]}],tasks:{head,overview:{rows:[],failedScopes:[],otherActions:[],ignored:1},tasks:[]},
        patches:{...head,items:[],actions:{},recent:[],recovered:[],links:[]},threads:[],next:'Inspect',commits:[],history:[],verification:[]};
    const releaseEvidence={head:head.revision,complete:true,dirty:false,sessionEvidence:'available' as const,tagScope:'local' as const};
    const releaseDetail={comparison:{...releaseEvidence,revision:head.revision,target:null,baseline:null,baselineAlternatives:[],commits:[]},notes:{kind:'missing' as const}};
    const releaseCalls:string[]=[];
    const server=await listenWorkbench(root,async()=>data,0,{
        pool:async()=>{if(failPool)throw Error('private filesystem path');return {observedAt:++workerCalls,summary:'Empty pool',live:[],expired:[]};},
        log:async(id,jcl)=>{logs.push([id,jcl??'']);return {kind:'console',sessionId:jcl??'latest',text:'test <script>',truncated:false};}
    },{
        list:async options=>{queries.push(options);return {rows:[detail.row],warnings:[]};},
        detail:async id=>id===sessionId?detail:undefined,
        log:async(id,path)=>{sessionLogs.push([id,path]);return {kind:'text',text:'<script>not HTML</script>',truncated:false};},
        failure:async()=>({kind:'unavailable',reason:'No report'})
    },async activity=>{deliveryCalls++;activityRequests.push(activity);if(failDeliveries)throw Error('private filesystem path');return deliveries;},{
        history:async()=>({...releaseEvidence,releases:[]}),
        changes:async since=>{releaseCalls.push(since??'automatic');return releaseDetail;},
        show:async version=>{releaseCalls.push(version);if(version==='1.0.0')throw Error('private '+version);return releaseDetail;},
        patch:async number=>({number,head:head.revision,complete:false,dirty:true,tagScope:'local',sessionEvidence:'unavailable',commitsWithoutPatchNumber:2,matches:[]})
    },async()=>({quality:{kind:'unavailable'},release:{kind:'unavailable'}}));
    t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
    const address=server.address() as AddressInfo;
    assert.equal(address.address,'127.0.0.1');
    const url='http://127.0.0.1:'+address.port;
    const html=await fetch(url);
    assert.equal(await html.text(),'index.html');
    assert.match(html.headers.get('content-security-policy')??'',/frame-ancestors 'none'/);
    assert.equal((await fetch(url+'/app.js',{method:'HEAD'})).status,200);
    assert.deepEqual(await (await fetch(url+'/api/project')).json(),overview);
    assert.deepEqual(await (await fetch(url+'/api/health')).json(),{quality:{kind:'unavailable'},release:{kind:'unavailable'}});
    assert.equal((await fetch(url+'/api/health',{method:'POST'})).status,405);
    assert.equal((await (await fetch(url+'/api/workers')).json()).observedAt,1);
    assert.equal((await (await fetch(url+'/api/workers')).json()).observedAt,2);
    assert.deepEqual(await (await fetch(url+'/api/workers/worker-1/log?jcl=job-1')).json(),
        {kind:'console',sessionId:'job-1',text:'test <script>',truncated:false});
    assert.deepEqual(logs,[['worker-1','job-1']]);
    assert.equal((await fetch(url+'/api/workers/worker-1/log?jcl=a&jcl=b')).status,400);
    assert.equal((await fetch(url+'/api/workers/worker-1/log',{method:'POST'})).status,405);
    assert.equal((await fetch(url+'/api/workers/worker-1/stop')).status,404);
    assert.equal((await fetch(url+'/api/workers/worker-1/log/secret')).status,404);
    failPool=true;
    const failed=await fetch(url+'/api/workers');
    assert.equal(failed.status,500);
    assert.doesNotMatch(await failed.text(),/private filesystem path/);
    failPool=false;
    assert.equal((await fetch(url+'/api/workers')).status,200);
    assert.deepEqual(await (await fetch(url+'/api/sessions?last=10&status=unknown')).json(),{rows:[detail.row],warnings:[]});
    assert.deepEqual(queries,[{last:'10',status:'unknown'}]);
    assert.deepEqual(await (await fetch(url+'/api/sessions/'+sessionId)).json(),detail);
    assert.equal((await fetch(url+'/api/sessions/2026-missing')).status,404);
    const path='logs/module-test/compile.log';
    assert.deepEqual(await (await fetch(url+'/api/sessions/'+sessionId+'/log?path='+encodeURIComponent(path))).json(),
        {kind:'text',text:'<script>not HTML</script>',truncated:false});
    assert.deepEqual(sessionLogs,[[sessionId,path]]);
    for(const invalid of ['?last=0','?last=201','?last=1.5','?status=wrong','?last=2&last=3'])
        assert.equal((await fetch(url+'/api/sessions'+invalid)).status,400);
    for(const invalid of ['../config.yaml','logs/module-test/../secret.log','/absolute.log'])
        assert.equal((await fetch(url+'/api/sessions/'+sessionId+'/log?path='+encodeURIComponent(invalid))).status,400);
    assert.equal((await fetch(url+'/api/sessions/'+sessionId+'/log?path=a&path=b')).status,400);
    assert.equal((await fetch(url+'/api/sessions/'+sessionId+'/log',{method:'POST'})).status,405);
    assert.deepEqual(await (await fetch(url+'/api/sessions/'+sessionId+'/failure')).json(),{kind:'unavailable',reason:'No report'});
    assert.deepEqual(await (await fetch(url+'/api/deliveries')).json(),deliveries);
    assert.equal((await fetch(url+'/api/deliveries?directory=other')).status,200);
    assert.equal(deliveryCalls,2);
    assert.deepEqual(activityRequests,[false,false]);
    assert.equal((await fetch(url+'/api/deliveries?activity=0')).status,400);
    assert.equal((await fetch(url+'/api/deliveries?activity=1&activity=1')).status,400);
    assert.deepEqual(await (await fetch(url+'/api/deliveries?activity=1')).json(),deliveries);
    assert.deepEqual(activityRequests,[false,false,true]);
    assert.equal((await fetch(url+'/api/deliveries',{method:'POST'})).status,405);
    assert.equal((await fetch(url+'/api/deliveries/receive')).status,404);
    failDeliveries=true;
    const failedDelivery=await fetch(url+'/api/deliveries');
    assert.equal(failedDelivery.status,500);
    assert.doesNotMatch(await failedDelivery.text(),/private filesystem path/);
    const release=await (await fetch(url+'/api/releases')).json();
    assert.deepEqual(release.releases,[]);
    assert.deepEqual(await (await fetch(url+'/api/releases/changes')).json(),releaseDetail);
    assert.deepEqual(await (await fetch(url+'/api/releases/changes?since=2.0.0%2Bbuild')).json(),releaseDetail);
    assert.deepEqual(await (await fetch(url+'/api/releases/show/2.0.0%2Bbuild')).json(),releaseDetail);
    assert.deepEqual(releaseCalls,['automatic','2.0.0+build','2.0.0+build']);
    assert.equal((await fetch(url+'/api/releases/patch/42')).status,200);
    assert.equal((await fetch(url+'/api/releases/patch/0')).status,400);
    assert.equal((await fetch(url+'/api/releases/patch/9007199254740992')).status,400);
    assert.equal((await fetch(url+'/api/releases/changes?since=a&since=b')).status,400);
    assert.equal((await fetch(url+'/api/releases/show/'+encodeURIComponent('../secret'))).status,400);
    const failure=await fetch(url+'/api/releases/show/1.0.0');
    assert.equal(failure.status,500);assert.doesNotMatch(await failure.text(),/private/);
    assert.equal((await fetch(url+'/api/releases/notes/save',{method:'POST'})).status,405);
    assert.equal((await fetch(url+'/api/releases/notes/save')).status,404);
    data={...overview,git:{kind:'unavailable',reason:'no Git'}};
    assert.deepEqual(await (await fetch(url+'/api/project')).json(),data);
    for(const path of ['/secret.txt','/api/unknown','/../secret.txt','/.laoban/config.yaml'])
        assert.equal((await fetch(url+path)).status,404);
    assert.equal((await fetch(url+'/api/project',{method:'POST'})).status,405);
    const denied=await new Promise<number|undefined>((resolve,reject)=>{
        request(url,{headers:{Host:'attacker.example'}},response=>{response.resume();resolve(response.statusCode);}).on('error',reject).end();
    });
    assert.equal(denied,403);
});
test('navigation uses stable identifiers and unknown fragments fall back to overview',()=>{
    for(const [id,title] of pages){assert.equal(pageFor('#'+id),id);assert.equal(pageTitle(id),title);}
    assert.equal(pageFor('#unknown'),'overview');
    assert.equal(pageFor(''),'overview');
});

test('exact detail links survive navigation and malformed encodings do not throw',()=>{
    for(const [page,id] of [['sessions','2026-12-31-777-patch-receive'],['tasks','gui'],['tasks','commit:a'],['patches','ignored:gui'],['git','a'.repeat(40)],['releases','2.0.0+build'],['releases','patch:301']] as const){
        const hash=detailHref(page,id);assert.equal(pageFor(hash),page);assert.equal(selectionFor(hash),id);
    }
    assert.equal(selectionFor('#sessions/%E0%A4'),undefined);
    assert.equal(selectionFor('#sessions/a/b'),undefined);
    assert.equal(selectionFor('#sessions'),undefined);
    assert.equal(pageFor('#unknown/a'),'overview');
});
