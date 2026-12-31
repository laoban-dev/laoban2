import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {request} from 'node:http';
import type {AddressInfo} from 'node:net';
import {listenWorkbench} from '../src/http';
import {assetNames} from '../src/assets';
import {pageFor,pageTitle,pages} from '../src/browser/navigation';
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
    const server=await listenWorkbench(root,async()=>data,0,{
        pool:async()=>{if(failPool)throw Error('private filesystem path');return {observedAt:++workerCalls,summary:'Empty pool',live:[],expired:[]};},
        log:async(id,jcl)=>{logs.push([id,jcl??'']);return {kind:'console',sessionId:jcl??'latest',text:'test <script>',truncated:false};}
    });
    t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
    const address=server.address() as AddressInfo;
    assert.equal(address.address,'127.0.0.1');
    const url='http://127.0.0.1:'+address.port;
    const html=await fetch(url);
    assert.equal(await html.text(),'index.html');
    assert.match(html.headers.get('content-security-policy')??'',/frame-ancestors 'none'/);
    assert.equal((await fetch(url+'/app.js',{method:'HEAD'})).status,200);
    assert.deepEqual(await (await fetch(url+'/api/project')).json(),overview);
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
