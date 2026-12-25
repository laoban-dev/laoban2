import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir,utimes,truncate,access,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runCli} from '../test-support/cli-fixture.mjs';
import {deliveryFixture} from '../../commands/patch/test-support/delivery-fixture.mjs';
const fixture=(t,options)=>deliveryFixture(runCli,t,options);
const {encodeArchive,decodeArchive}=createRequire(import.meta.url)('@laoban/zip-io');

test('failed check retains commit and thread marker and accepts a fail-forward delivery',async t=>{
    const f=await fixture(t,{fail:true}),before=f.sha();await f.make();
    await mkdir(join(f.root,'.laoban','sessions','unrelated-old-session'),{recursive:true});
    await writeFile(join(f.root,'.laoban','sessions','unrelated-old-session','private.txt'),'not this run');
    const failed=await f.bad('receive'),committed=f.sha();assert.match(failed.stdout,/check FAILED/);assert.match(failed.stdout,/AI handover ZIP:/);
    const archive=(await readdir(f.root)).find(n=>n.startsWith('review-')&&n.endsWith('.zip'));assert.ok(archive);
    const handover=decodeArchive(await readFile(join(f.root,archive)));
    const note=new TextDecoder().decode(handover.find(e=>e.path==='.laoban/handover/FOR_AI.md').bytes);
    assert.match(note,/Fix forward with a new change ID/);assert.match(note,new RegExp(committed));
    assert.ok(handover.some(e=>e.path.startsWith('.laoban/handover/sessions/')&&e.path.endsWith('result.json')));
    assert.ok(!handover.some(e=>e.path.includes('unrelated-old-session')));
    assert.equal(JSON.parse(new TextDecoder().decode(handover.find(e=>e.path==='.laoban/review.json').bytes)).commitSha,committed);
    assert.notEqual(committed,before);assert.equal(f.git('rev-parse','laoban/thread/review'),committed);
    assert.equal(f.git('status','--porcelain'),'');assert.equal(JSON.parse(await f.ok('status','--json')).pending,null);
    assert.deepEqual(JSON.parse(await f.ok('threads','--json'))[0].check,{revision:committed,state:'failed'});
    assert.match(await f.ok('status'),/HEAD check: FAILED/);
    await f.bad('verify');assert.equal(f.sha(),committed);
    await f.make('fix.zip',{change:{id:'follow-up',attempt:1}},'source.txt','fixed\n');
    await f.ok('receive');assert.notEqual(f.sha(),committed);assert.equal(f.git('rev-parse','laoban/thread/review'),f.sha());
    assert.deepEqual(JSON.parse(await f.ok('threads','--json'))[0].check,{revision:f.sha(),state:'passed'});
    assert.equal(f.git('rev-parse','HEAD^'),committed);
});
test('conflict leaves tree alone, creates revision-identified archive; wrong project and dirty tree refused',async t=>{
    const f=await fixture(t);const file=await f.make();
    await f.make('wrong-patch.zip',{project:'@wrong/project',change:{id:'wrong',attempt:1}});
    assert.doesNotMatch(await f.ok('status'),/WRONG-PROJECT/);assert.match(await f.ok('status','--all'),/WRONG-PROJECT/);
    assert.match((await f.bad('receive','--file',join(f.incoming,'wrong-patch.zip'))).stdout,/WRONG-PROJECT/);
    await f.put('other.txt','human\n');assert.match((await f.bad('receive','--file',file)).stderr,/not clean/);
    f.git('restore','--','other.txt');
    await f.put('source.txt','intervening\n');f.git('add','source.txt');f.git('commit','-qm','other change');
    const sha=f.sha(),r=await f.bad('receive','--file',file,'--full');
    assert.match(r.stdout,/Request rebase: review\/first/);assert.match(r.stdout,new RegExp(sha));assert.equal(f.git('status','--porcelain'),'');
    const archive=(await readdir(f.root)).find(n=>n.startsWith('review-')&&n.endsWith('.zip'));assert.ok(archive);
    const entries=decodeArchive(await readFile(join(f.root,archive))),meta=JSON.parse(new TextDecoder().decode(entries.find(e=>e.path==='.laoban/review.json').bytes));
    assert.equal(meta.commitSha,sha);assert.equal(meta.dirty,false);assert.ok(entries.some(e=>e.path==='.laoban/handover/change.patch'));assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),'intervening\n');
});
test('conflict archive uses the live tree outside the transaction lock',async t=>{
    const f=await fixture(t),bad=await f.make('bad.zip');
    await f.put('source.txt','intervening\n');f.git('add','.');f.git('commit','-qm','intervening');
    const revision=f.sha(),next=await f.make('next.zip',{change:{id:'next',attempt:1}},'other.txt','next\n');
    const {nativeCommandServices}=createRequire(import.meta.url)('../src/commands');
    const native=nativeCommandServices(()=>{},()=>{});
    let release,entered;const gate=new Promise(r=>release=r),started=new Promise(r=>entered=r);
    const first=runCli(f.root,['patch','receive','--file',bad],{rebaseArchive:async(...args)=>{entered();await gate;return native.rebaseArchive(...args);}});
    await started;
    try{await f.ok('receive','--file',next);assert.notEqual(f.sha(),revision);}
    finally{release();}
    const conflict=await first;assert.notEqual(conflict.status,0);assert.match(conflict.stdout,/REBASE REQUIRED/);
    const file=(await readdir(f.root)).find(x=>x.startsWith('review-')&&x.endsWith('.zip'));
    const entries=decodeArchive(await readFile(join(f.root,file)));
    const meta=JSON.parse(new TextDecoder().decode(entries.find(x=>x.path==='.laoban/review.json').bytes));
    assert.equal(meta.commitSha,f.sha());assert.equal(meta.dirty,false);
    assert.equal(new TextDecoder().decode(entries.find(x=>x.path==='other.txt').bytes),'next\n');
    assert.match(new TextDecoder().decode(entries.find(x=>x.path==='.laoban/handover/FOR_AI.md').bytes),new RegExp(revision));
});

test('receive holds lock only through applicability/apply/commit, then uses the existing check on the original directory even with pnpm lockfile',async t=>{
    const f=await fixture(t),stages=[];
    await f.put('pnpm-lock.yaml','lockfileVersion: "9.0"\n');
    f.git('add','pnpm-lock.yaml');f.git('commit','-qm','pnpm workspace baseline');
    const file=await f.make();
    const require=createRequire(import.meta.url);
    const {nativeCommandServices}=require('../src/commands');
    const {nativeDeliveryAccess,gitProjectRoot}=require('@laoban/node-git');
    const adapter=nativeDeliveryAccess(gitProjectRoot);
    const native=nativeCommandServices(()=>{},()=>{});
    const original=native.executors.executors.get('shell'),calls=[];
    const executors={...native.executors,executors:new Map(native.executors.executors)};
    executors.executors.set('shell',async(request,sink)=>{
        calls.push({directory:request.directory,command:request.command});
        await assert.rejects(access(join(f.root,'.git','laoban-delivery.lock')),e=>e.code==='ENOENT');
        assert.notEqual(f.sha(),before);assert.match(f.git('log','-1','--format=%B'),/Change-Id: first/);
        stages.push('check');
        return original(request,sink);
    });
    const before=f.sha(),locked=()=>access(join(f.root,'.git','laoban-delivery.lock'));
    const result=await runCli(f.root,['patch','receive','--file',file],{executors,patchAccess:{...adapter,
        applyCheck:async(...args)=>{await locked();stages.push('applicability');return adapter.applyCheck(...args);},
        apply:async(...args)=>{await locked();stages.push('apply');return adapter.apply(...args);},
        commit:async(...args)=>{await locked();stages.push('commit');return adapter.commit(...args);}
    }});
    assert.equal(result.status,0,result.stderr+'\n'+result.stdout);
    assert.deepEqual(stages,['applicability','apply','commit','check']);
    assert.equal(calls.length,1);assert.match(calls[0].command,/DELIVERY-CHECK/);
    // The command port normalises separators; Windows may spell the same directory differently.
    assert.equal(await realpath(calls[0].directory),await realpath(f.root));
    assert.equal(f.git('worktree','list','--porcelain').split('worktree ').length-1,1);
    assert.equal(f.git('status','--porcelain'),'');
});

test('normal check can change a tracked file without a hidden checkout or rollback',async t=>{
    const f=await fixture(t,{verificationScript:()=>`require('node:fs').writeFileSync('other.txt','normal check modification');`});
    await f.make();
    const result=await f.ok('receive');
    assert.match(result,/check PASSED/);
    assert.equal(await readFile(join(f.root,'other.txt'),'utf8'),'normal check modification');
    assert.match(f.git('status','--porcelain'),/other.txt/);
    assert.match(f.git('log','-1','--format=%B'),/Change-Id: first/);
});
