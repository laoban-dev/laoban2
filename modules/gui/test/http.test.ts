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
    const server=await listenWorkbench(root,async()=>data,0);
    t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
    const address=server.address() as AddressInfo;
    assert.equal(address.address,'127.0.0.1');
    const url='http://127.0.0.1:'+address.port;
    const html=await fetch(url);
    assert.equal(await html.text(),'index.html');
    assert.match(html.headers.get('content-security-policy')??'',/frame-ancestors 'none'/);
    assert.equal((await fetch(url+'/app.js',{method:'HEAD'})).status,200);
    assert.deepEqual(await (await fetch(url+'/api/project')).json(),overview);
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
