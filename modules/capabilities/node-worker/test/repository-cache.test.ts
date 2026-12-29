import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,win32} from 'node:path';
import {openWorkerRepositoryCache} from '../src/index';
import type {WorkerGit} from '../src/index';
import type {Jcl} from '@laoban/worker';

// The real Git fetch/checkout regression lives in cli/test/worker-sync.test.ts.
const git:WorkerGit={
    head:directory=>readFile(join(directory,'.git','head'),'utf8'),
    initialise:async(directory)=>{await mkdir(join(directory,'.git'));},
    checkout:(directory,sha)=>writeFile(join(directory,'.git','head'),sha)
};
const job=(project:string,letter:string):Jcl=>({sessionId:'test',workerId:'test',project,sha:letter.repeat(40),args:[],sync:'none'});
test('short cache directories isolate workers and project names, and persist across restarts',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-short-cache-'));t.after(()=>rm(root,{recursive:true,force:true}));
    // Keep legacy hash-named caches untouched.
    const legacy=join(root,'f'.repeat(64));await mkdir(legacy);await writeFile(join(legacy,'keep'),'legacy');
    const [a,b]=await Promise.all([openWorkerRepositoryCache(root,'worker/A',git),openWorkerRepositoryCache(root,'worker/a',git)]);
    try{
        await assert.rejects(openWorkerRepositoryCache(root,'worker/A',git),/already in use/);
        await a.synchronize(job('@scope/Project','a'),root);
        await a.synchronize(job('@scope/project','b'),root);
        await b.synchronize(job('@scope/Project','c'),root);
        assert.deepEqual(a.inventory(),{'@scope/Project':'a'.repeat(40),'@scope/project':'b'.repeat(40)});
        assert.deepEqual(b.inventory(),{'@scope/Project':'c'.repeat(40)});
    }finally{await a.release();await b.release();}
    const names=(await readdir(root)).filter(n=>/^w[0-9]+$/.test(n)).sort();
    assert.deepEqual(names,['w001','w002']);
    const identities=await Promise.all(names.map(n=>readFile(join(root,n,'worker.json'),'utf8')));
    const aDir=join(root,names[identities.indexOf(JSON.stringify('worker/A')+'\n')]!);
    assert.deepEqual((await readdir(aDir)).sort(),['p001','p001.json','p002','p002.json','worker.json']);
    const restarted=await openWorkerRepositoryCache(root,'worker/A',git);
    try{
        assert.deepEqual(restarted.inventory(),{'@scope/Project':'a'.repeat(40),'@scope/project':'b'.repeat(40)});
    }finally{await restarted.release();}
    await rm(join(aDir,'p001'),{recursive:true});
    const afterRemoval=await openWorkerRepositoryCache(root,'worker/A',git);
    try{
        assert.deepEqual(afterRemoval.inventory(),{'@scope/project':'b'.repeat(40)});
        await afterRemoval.synchronize(job('@scope/Project','d'),root);
        assert.equal(await readFile(join(aDir,'p001','.git','head'),'utf8'),'d'.repeat(40));
        assert.equal(await readFile(join(aDir,'p001.json'),'utf8'),JSON.stringify('@scope/Project')+'\n');
    }finally{await afterRemoval.release();}
    assert.equal(await readFile(join(legacy,'keep'),'utf8'),'legacy');
    // Reproduce the structure of the Windows failure without relying on Linux
    // path limits or globally changing Git configuration.
    const windowsRoot='C:\\Users\\Developer\\AppData\\Local\\Temp\\laoban worker sync w5U9DU\\private';
    const pack=win32.join('.git','objects','pack','pack-'+'a'.repeat(40)+'.pack');
    const oldPath=win32.join(windowsRoot,'a'.repeat(64),'b'.repeat(64),'repository',pack);
    const newPath=win32.join(windowsRoot,'w001','p001',pack);
    assert.ok(oldPath.length>=260);
    assert.ok(newPath.length<180);
});

test('temporary caches isolate workers, retain projects while running and remove only their allocated directory',async()=>{
    const [a,b]=await Promise.all([openWorkerRepositoryCache(undefined,'automatic-a',git),openWorkerRepositoryCache(undefined,'automatic-b',git)]);
    let aRoot:string|undefined,bRoot:string|undefined;
    try{
        const aRepo=await a.prepare(job('project','a'),tmpdir());
        const bRepo=await b.prepare(job('project','b'),tmpdir());
        aRoot=dirname(dirname(aRepo));bRoot=dirname(dirname(bRepo));
        assert.notEqual(aRoot,bRoot);
        assert.equal(await a.prepare(job('project','c'),tmpdir()),aRepo);
        assert.deepEqual(a.inventory(),{project:'c'.repeat(40)});
        await mkdir(join(aRepo,'node_modules'));
        await writeFile(join(aRepo,'node_modules','dependency'),'installed');
        await a.release();
        await assert.rejects(readdir(aRoot),{code:'ENOENT'});
        assert.equal(await readFile(join(bRepo,'.git','head'),'utf8'),'b'.repeat(40));
    }finally{await a.release();await b.release();}
    assert.ok(bRoot);
    await assert.rejects(readdir(bRoot),{code:'ENOENT'});
});

const bootA={kind:'linux',host:'build-machine',id:'a'.repeat(8)+'-aaaa-aaaa-aaaa-aaaaaaaaaaaa'} as const;
const bootB={...bootA,id:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'} as const;
test('named cache recovery requires positive previous-boot evidence and retains repositories',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-boot-cache-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const old=await openWorkerRepositoryCache(root,'stable',git,async()=>bootA);
    const repo=await old.prepare(job('project','a'),root);
    // Simulate abrupt power loss: no release. Heartbeats and process IDs do not establish ownership.
    await assert.rejects(openWorkerRepositoryCache(root,'stable',git,async()=>bootA),/already in use/);
    await assert.rejects(openWorkerRepositoryCache(root,'stable',git,async()=>undefined),/already in use/);
    await assert.rejects(openWorkerRepositoryCache(root,'stable',git,async()=>({...bootB,host:'another-host'})),/already in use/);
    const results=await Promise.allSettled(Array.from({length:5},()=>openWorkerRepositoryCache(root,'stable',git,async()=>bootB)));
    const winners=results.flatMap(result=>result.status==='fulfilled'?[result.value]:[]);
    assert.equal(winners.length,1);
    const winner=winners[0]!;
    assert.deepEqual(winner.inventory(),{project:'a'.repeat(40)});
    assert.equal(await winner.prepare(job('project','b'),root),repo);
    await winner.release();
    const next=await openWorkerRepositoryCache(root,'stable',git,async()=>bootB);
    await winner.release();
    await assert.rejects(openWorkerRepositoryCache(root,'stable',git,async()=>bootB),/already in use/);
    await next.release();
});
test('legacy and malformed lock evidence cannot be reclaimed automatically',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-legacy-lock-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const old=await openWorkerRepositoryCache(root,'stable',git,async()=>undefined);
    const lock=(await readdir(root)).find(name=>name.startsWith('.active-'));
    assert.ok(lock);
    await assert.rejects(openWorkerRepositoryCache(root,'stable',git,async()=>bootB),/already in use/);
    await writeFile(join(root,lock,'owner.json'),'invalid');
    await assert.rejects(openWorkerRepositoryCache(root,'stable',git,async()=>bootB),/already in use/);
    await writeFile(join(root,lock,'owner.json'),JSON.stringify({kind:'linux',host:'build-machine',id:'not-a-boot-id'}));
    await assert.rejects(openWorkerRepositoryCache(root,'stable',git,async()=>bootB),/already in use/);
    await old.release();
});
