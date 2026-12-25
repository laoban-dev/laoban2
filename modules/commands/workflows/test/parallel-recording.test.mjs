import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,stat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {sourcePreload, cli, fixture} from '../test-support/parallel-fixture.mjs';

test('Haskell real recorded invocation: exact plan, per-instance output, append/reset projection, skipped and blocked have no logs',async t=>{
    const {root,config,run}=await fixture(t);
    const sessions=join(root,'.laoban','sessions');
    await writeFile(config,'local:\n  workers: 3\nsession:\n  plan: true\n  events: true\n');
    const preview=run('pwd','--plan','normalised','--json');assert.equal(preview.status,0,preview.stderr);
    await assert.rejects(stat(sessions));
    const plan=JSON.parse(preview.stdout);
    const readJSON=async path=>JSON.parse(await readFile(path,'utf8'));
    const {readdir}=await import('node:fs/promises');
    const r=run('pwd');assert.equal(r.status,0,r.stderr);
    const [id]=await readdir(sessions);const folder=join(sessions,id);
    assert.deepEqual(await readJSON(join(folder,'plan.json')),plan);
    const result=await readJSON(join(folder,'result.json'));assert.equal(result.succeeded,true);assert.equal(result.commandsSucceeded,true);assert.equal(result.evidenceSucceeded,true);
    const events=(await readFile(join(folder,'events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);assert.equal(events.length,6);
    for(const node of plan.nodes){
        assert.deepEqual(events.filter(e=>e.instance===node.id).map(e=>e.kind),['started','completed']);
        const content=await readFile(join(folder,node.logPath),'utf8');
        assert.equal(content.trim(),node.action.directory);assert.equal(await readFile(join(node.action.directory,'.log'),'utf8'),content);
    }
    const hard=run('hard');assert.notEqual(hard.status,0);assert.match(hard.stderr,/exit code 5/);
    const next=(await readdir(sessions)).find(x=>x!==id);
    assert.ok(hard.stderr.includes('Your task failed. To see the logs run:'));
    assert.ok(hard.stderr.includes('laoban log -p a --session '+next));
    assert.doesNotMatch(hard.stderr,/laoban log -p [bc] /);
    const log=run('log','-p','a','--session',next);
    assert.equal(log.status,0,log.stderr);assert.match(log.stdout,/hard-step-001/);
    const failed=await readJSON(join(sessions,next,'result.json'));assert.equal(failed.commandsSucceeded,false);assert.equal(failed.evidenceSucceeded,true);
    const failedPlan=await readJSON(join(sessions,next,'plan.json'));
    for(const node of failedPlan.nodes){
        const outcome=failed.commands.value.results.find(x=>x.id===node.id);
        if(outcome.kind==='blocked')await assert.rejects(stat(join(sessions,next,node.logPath)));
        else assert.ok((await stat(join(sessions,next,node.logPath))).isFile());
    }
    for(const name of ['a','b','c'])assert.equal(await readFile(join(root,'modules',name,'.log'),'utf8'),'');
});

test('real CLI publishes stdout and stderr as one log with full bytes and resets .log next invocation',async t=>{
    const {root,run}=await fixture(t);
    await writeFile(join(root,'output.cjs'),"process.stdout.write('start ✔\\n',()=>process.stderr.write('diagnostic\\n'));");
    const cmd='node ../../output.cjs';
    const {readdir}=await import('node:fs/promises');
    const dir=join(root,'modules','a');
    await writeFile(join(dir,'.log'),'obsolete');
    const r=run('run',cmd,'--module','^a$');assert.equal(r.status,0,r.stderr);
    assert.equal(r.stdout,'start ✔\ndiagnostic\n');assert.equal(r.stderr,'');
    assert.equal(await readFile(join(dir,'.log'),'utf8'),r.stdout);
    const sessionRoot=join(root,'.laoban','sessions'),[id]=await readdir(sessionRoot);
    assert.deepEqual((await readdir(join(sessionRoot,id))).sort(),['logs','result.json','session.json']);
    const second=run('pwd','--module','^a$');assert.equal(second.status,0,second.stderr);
    assert.equal(await readFile(join(dir,'.log'),'utf8'),second.stdout);
});

test('projection failure is evidence failure only: later dependent command still runs',async t=>{
    const {root,run}=await fixture(t);
    const dir=join(root,'modules','a');
    await mkdir(join(dir,'.log')); // cannot replace directory with ordinary file
    const r=run('soft','-m','^b$');assert.equal(r.status,0,r.stderr); // unaffected separate dir
    // Both real commands succeed; the first cannot publish its convenience log.
    const configPath=join(root,'.laoban','laoban.yaml');
    const config=JSON.parse(await readFile(configPath,'utf8'));
    config.scripts.record={description:'two real steps',script:['file:pwd','file:mkDir(afterRecord)']};
    await writeFile(configPath,JSON.stringify(config));
    const {readdir}=await import('node:fs/promises');
    const sessions=join(root,'.laoban','sessions'),before=await readdir(sessions);
    const failure=run('record','-m','^a$');assert.notEqual(failure.status,0);assert.match(failure.stderr,/Project directory log/);
    assert.ok((await stat(join(dir,'afterRecord'))).isDirectory());
    const id=(await readdir(sessions)).find(x=>!before.includes(x));
    const result=JSON.parse(await readFile(join(sessions,id,'result.json'),'utf8'));
    assert.match(failure.stderr,/Recording failed. To see the logs run:/);
    assert.equal(result.commandsSucceeded,true);assert.equal(result.evidenceSucceeded,false);assert.equal(result.succeeded,false);
    assert.equal(result.commands.value.results.length,2);
    assert.ok(result.commands.value.results.every(x=>x.kind==='success'));
});

test('real CLI streams a runtime-exclusive task before it exits, without duplicate replay', {timeout:15000}, async t=>{
    const {root}=await fixture(t),{spawn}=await import('node:child_process');
    const flag=join(root,'release');
    await writeFile(join(root,'live.cjs'),"const fs=require('node:fs');console.log('live-ready');const until=Date.now()+8000;const t=setInterval(()=>{if(fs.existsSync('../../release')){clearInterval(t);console.log('finished');}else if(Date.now()>until){clearInterval(t);process.exitCode=9;}},15);");
    const child=spawn(process.execPath,[...sourcePreload,cli,'run','node ../../live.cjs','-m','^a$','-w','4'],{cwd:root,stdio:['ignore','pipe','pipe']});
    t.after(()=>child.kill());
    let output='',error='',released=false;
    const ended=new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
    child.stdout.on('data',chunk=>{
        output+=chunk.toString();
        if(!released&&output.includes('live-ready')){released=true;void writeFile(flag,'ok').catch(e=>{error+=String(e);child.kill();});}
    });
    child.stderr.on('data',chunk=>error+=chunk.toString());
    assert.equal(await ended,0,error);assert.equal(output,'live-ready\nfinished\n');assert.equal(released,true);
});
