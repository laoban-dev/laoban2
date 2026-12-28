import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {writeFile,readFile,readdir,access} from 'node:fs/promises';
import {join} from 'node:path';
import {type ThreadView,waitForFile} from '../../test-support/patch-delivery-support';

test('a second delivery commits and verifies while the first check is blocked; older failure cannot overwrite newer success',async t=>{
    const f=await fixture(t,{verificationScript:temp=>`
        const fs=require('node:fs'), {execFileSync}=require('node:child_process'),path=require('node:path');
        const shared=${JSON.stringify(temp)};
        const first=fs.readFileSync('other.txt','utf8')==='original\\n';
        const read=()=>({source:fs.readFileSync('source.txt','utf8'),other:fs.readFileSync('other.txt','utf8'),
            revision:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cwd:process.cwd(),
            config:JSON.parse(fs.readFileSync('.laoban/config.yaml','utf8')).patches.gitHistoryDepth});
        const before=read();fs.writeFileSync(path.join(shared,first?'first-started':'second-started'),JSON.stringify(before));
        if(!first)process.exit(0);
        const deadline=Date.now()+45000;
        const timer=setInterval(()=>{
            if(Date.now()>deadline){clearInterval(timer);process.exit(99);}
            if(!fs.existsSync(path.join(shared,'release')))return;
            clearInterval(timer);fs.writeFileSync(path.join(shared,'first-finished'),JSON.stringify(read()));process.exit(7);
        },25);
    `});
    const one=await f.make('one.zip');
    const first=f.run('receive','--file',one);
    try{
        const started=await waitForFile(join(f.temp,'first-started')),revision1=f.sha();
        assert.equal(started.revision,revision1);assert.equal(started.cwd,f.root);assert.equal(started.config,1);
        assert.equal(started.source,'changed\n');assert.equal(started.other,'original\n');
        await assert.rejects(access(join(f.root,'.laoban','state','delivery.lock')),(e:NodeJS.ErrnoException)=>e.code==='ENOENT');
        assert.match(await f.ok('inbox'),/HEAD check: PENDING/);
        const two=await f.make('two.zip',{change:{id:'second',attempt:1}},'other.txt','next\n');
        await f.ok('receive','--file',two);
        const second=await waitForFile(join(f.temp,'second-started')),revision2=f.sha();
        assert.notEqual(revision2,revision1);assert.equal(second.revision,revision2);
        assert.equal(second.cwd,started.cwd);assert.equal(second.other,'next\n');assert.equal(second.source,'changed\n');
        assert.equal(f.git('rev-parse','HEAD^'),revision1);
        assert.deepEqual((JSON.parse(await f.ok('threads','--json')) as ThreadView[])[0]!.check,{revision:revision2,state:'passed'});
        assert.equal(f.git('status','--porcelain'),'');
        await writeFile(join(f.temp,'release'),'');
        const result=await first;assert.notEqual(result.status,0,result.stdout);assert.match(result.stdout,/check FAILED/);
        assert.deepEqual(await waitForFile(join(f.temp,'first-finished')),{...started,other:'next\n',revision:revision2});
        assert.match(result.stdout,/result is not proof for a single revision/);
        const failurePath=result.stdout.match(/^Failure report: (.+)$/m)?.[1]?.trim();
        assert.ok(failurePath);const failureReport=await readFile(failurePath,'utf8');
        assert.match(failureReport,/HEAD changed/);assert.ok(failureReport.includes(revision1));assert.ok(failureReport.includes(revision2));
        assert.deepEqual((JSON.parse(await f.ok('threads','--json')) as ThreadView[])[0]!.check,{revision:revision2,state:'passed'});
        assert.equal(f.git('rev-parse','laoban/thread/review'),revision2);
        assert.equal((await readdir(join(f.root,'.laoban','sessions'))).length,2);
        const rows=JSON.parse(await f.ok('status','--all','--json')).rows;
        assert.equal(rows.length,2);
        assert.equal(rows[0]!.revision,revision2);assert.equal(rows[0]!.check,true);assert.equal(rows[0]!.headMoved,false);
        assert.equal(rows[1].revision,revision1);assert.equal(rows[1].check,false);assert.equal(rows[1].headMoved,true);
        assert.equal(JSON.parse(await readFile(join(f.root,'.laoban','state','checks',revision1+'.json'),'utf8')).state,'inconclusive');
        assert.equal(JSON.parse(await readFile(join(f.root,'.laoban','state','checks',revision2+'.json'),'utf8')).state,'passed');
        assert.equal(f.git('worktree','list','--porcelain').split('worktree ').length-1,1);
    }finally{await writeFile(join(f.temp,'release'),'');await first;}
});
