import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile,readdir,access} from 'node:fs/promises';
import {join} from 'node:path';
import {deliveryFixture} from '../test-support/delivery-fixture.mjs';
import {runCli} from '../test-support/cli-fixture.mjs';
const require=createRequire(import.meta.url);
const {decodeArchive}=require('@laoban/zip-io');
const {nativeDeliveryAccess,gitProjectRoot}=require('@laoban/node-git');
const base='header\nfirst\nseparator\nsecond\nfooter\n';
const first=base.replace('first','incoming first'),second=base.replace('second','concurrent second');
const combined=first.replace('second','concurrent second');
const commit=(f,msg)=>{f.git('add','.');f.git('commit','-qm',msg);return f.sha();};
test('two independent deliveries from the same starting revision merge and commit before ordinary checks',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.put('source.txt',base);commit(f,'baseline');
    const one=await f.make('first.zip',{},'source.txt',first);
    const two=await f.make('second.zip',{change:{id:'second',attempt:1}},'source.txt',second);
    await f.ok('receive','--file',one);const revision=f.sha();
    const inbox=JSON.parse(await f.ok('inbox','--json'));
    assert.equal(inbox.deliveries[0].state,'new');assert.equal(inbox.deliveries[0].integration,'three-way');
    assert.equal('patch' in inbox.deliveries[0],false);
    const status=JSON.parse(await f.ok('status','--json'));
    assert.equal(status.items[0].state,'ready');
    assert.equal(f.sha(),revision);assert.equal(f.git('status','--porcelain'),'');
    const out=await f.ok('receive','--file',two);
    assert.match(out,/Concurrent changes merged automatically/);
    assert.ok(out.indexOf('Committed '+f.sha())<out.indexOf('DELIVERY-CHECK'));
    assert.equal(f.git('rev-parse','HEAD^'),revision);
    assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),combined);
    assert.equal(f.git('status','--porcelain'),'');
    assert.equal(JSON.parse(await f.ok('status','--all','--json')).rows[0].patchCheck,true);
    assert.doesNotMatch(out,/REBASE REQUIRED/);
    assert.equal((await readdir(join(f.root,'.git'))).filter(n=>n.startsWith('laoban-merge-')).length,0);
});
test('genuine overlapping edit creates rebase archive, names conflicted file and never changes real index or HEAD',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.put('source.txt',base);commit(f,'baseline');
    const zip=await f.make('conflict.zip',{},'source.txt',first);
    const conflicting=base.replace('first','competing first');
    await f.put('source.txt',conflicting);const revision=commit(f,'intervening');
    const before=await readFile(join(f.root,'.git','index'));
    const r=await f.bad('receive','--file',zip);
    assert.match(r.stdout,/REBASE REQUIRED/);assert.match(r.stdout,/Unresolved files: source.txt/);
    assert.doesNotMatch(r.stdout,/Running laoban check/);
    assert.equal(f.sha(),revision);assert.equal(f.git('status','--porcelain'),'');
    assert.deepEqual(await readFile(join(f.root,'.git','index')),before);
    assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),conflicting);
    const archive=r.stdout.match(/^Review archive: (.+)$/m)[1].trim();
    const members=decodeArchive(await readFile(archive));
    const note=members.find(m=>m.path==='.laoban/handover/FOR_AI.md');
    assert.match(new TextDecoder().decode(note.bytes),/Unresolved files:\s+source.txt/);
    await assert.rejects(access(join(f.root,'.git','laoban-delivery.lock')),{code:'ENOENT'});
    await assert.rejects(access(join(f.root,'.git','laoban-delivery.json')),{code:'ENOENT'});
});
test('direct applicability takes precedence without asking Git for three-way merge',async t=>{
    const f=await deliveryFixture(runCli,t);await f.make('ordinary.zip');
    const adapter=nativeDeliveryAccess(gitProjectRoot);
    const r=await runCli(f.root,['patch','receive'],{patchAccess:{...adapter,mergePatch:async()=>assert.fail('direct patch does not need merge')}});
    assert.equal(r.status,0,r.stderr);assert.doesNotMatch(r.stdout,/merged automatically/);
});
test('a merged delivery uses ordinary receipt recovery after an interrupted commit',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.put('source.txt',base);commit(f,'baseline');await f.make('merge.zip',{},'source.txt',first);
    await f.put('source.txt',second);const previous=commit(f,'intervening');
    const adapter=nativeDeliveryAccess(gitProjectRoot);
    const interrupted=await runCli(f.root,['patch','receive'],{patchAccess:{...adapter,commit:async()=>{throw Error('interrupted');}}});
    assert.notEqual(interrupted.status,0);assert.match(interrupted.stdout,/merged automatically/);
    assert.equal(f.sha(),previous);assert.match(f.git('status','--porcelain'),/^M  source.txt/);
    assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),combined);
    const out=await f.ok('receive');assert.match(out,/Recovering interrupted delivery/);assert.match(out,/check PASSED/);
    assert.equal(f.git('rev-parse','HEAD^'),previous);assert.equal(f.git('status','--porcelain'),'');
});
test('second receive merges the first committed change while its normal check is still running',async t=>{
    const f=await deliveryFixture(runCli,t,{verificationScript:temp=>`
        const fs=require('node:fs'),path=require('node:path');
        const source=fs.readFileSync('source.txt','utf8');
        if(source.includes('concurrent second'))process.exit(0);
        const root=${JSON.stringify(temp)};
        fs.writeFileSync(path.join(root,'first-check-started'),'started');
        const start=Date.now();
        const timer=setInterval(()=>{
            if(fs.existsSync(path.join(root,'release-check'))){clearInterval(timer);process.exit(0);}
            if(Date.now()-start>30000){clearInterval(timer);process.exit(99);}
        },25);
    `});
    const {writeFile}=await import('node:fs/promises');
    await f.put('source.txt',base);commit(f,'baseline');
    const one=await f.make('one.zip',{},'source.txt',first);
    const two=await f.make('two.zip',{change:{id:'second',attempt:1}},'source.txt',second);
    const running=f.run('receive','--file',one);
    try{
        let started=false;
        for(let i=0;i<300;i++){
            try{await access(join(f.temp,'first-check-started'));started=true;break;}
            catch{await new Promise(resolve=>setTimeout(resolve,50));}
        }
        assert.ok(started,'first ordinary check started');
        const revision=f.sha();
        await assert.rejects(access(join(f.root,'.git','laoban-delivery.lock')),{code:'ENOENT'});
        const out=await f.ok('receive','--file',two);
        assert.match(out,/Concurrent changes merged automatically/);assert.match(out,/check PASSED/);
        assert.equal(f.git('rev-parse','HEAD^'),revision);
        assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),combined);
        await writeFile(join(f.temp,'release-check'),'');
        const finished=await running;
        assert.equal(finished.status,0,finished.stderr);
        assert.match(finished.stdout,/HEAD changed/);
    }finally{await writeFile(join(f.temp,'release-check'),'');await running;}
});
test('receive skips exact file postimages, integrates remaining changes and starts the ordinary check after commit',async t=>{
    const f=await deliveryFixture(runCli,t);
    f.git('config','core.abbrev','40');
    // Existing fixture constructs a one-file delivery. Construct the original
    // multi-file delta explicitly, preserving its full-index identities.
    const zip=await f.make('partial.zip');
    const {encodeArchive}=require('@laoban/zip-io');
    const {writeFile}=await import('node:fs/promises');
    const {execFileSync}=await import('node:child_process');
    await f.put('source.txt','changed\n');await f.put('other.txt','remaining\n');
    const patch=execFileSync('git',['-C',f.root,'diff','--binary','--full-index']);
    f.git('restore','--','source.txt','other.txt');
    const members=decodeArchive(await readFile(zip));
    await writeFile(zip,await encodeArchive(members.map(m=>m.path==='change.patch'?{...m,bytes:patch}:m)));
    await f.put('source.txt','changed\n');const previous=commit(f,'manual partial integration');
    const inbox=JSON.parse(await f.ok('inbox','--json'));
    assert.equal(inbox.deliveries[0].state,'new');
    assert.deepEqual(inbox.deliveries[0].alreadyPresent,['source.txt']);
    const out=await f.ok('receive','--file',zip);
    assert.match(out,/Already present: 1 file\(s\)/);
    assert.ok(out.indexOf('Committed '+f.sha())<out.indexOf('DELIVERY-CHECK'));
    assert.equal(f.git('rev-parse','HEAD^'),previous);
    assert.equal(f.git('diff','HEAD^','HEAD','--name-only'),'other.txt');
    assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),'changed\n');
    assert.equal(await readFile(join(f.root,'other.txt'),'utf8'),'remaining\n');
    assert.equal(f.git('status','--porcelain'),'');
});
