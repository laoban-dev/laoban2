import {createRequire} from 'node:module';
const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))];
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,stat,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-parallel-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    const scripts={
        check:{description:'Probe actual concurrent dependency readiness',linksOrder:true,script:'node ../../probe.cjs'},
        pwd:{description:'Print directory',script:'file:pwd'},
        mutate:{description:'Create marker',script:'file:mkDir(created)'},
        hard:{description:'Failure',script:[{command:'shell:exit 5',guard:{value:'${moduleName}',equals:'a'}},'file:mkDir(afterHard)']},
        soft:{description:'Soft failure',script:[{command:'shell:exit 5',guard:{value:'${moduleName}',equals:'a'},stopOnError:false},'file:mkDir(afterSoft)']}
    };
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'parallel',scripts}));
    for(const name of ['a','b','c']){
        const dir=join(root,'modules',name);await mkdir(dir,{recursive:true});
        await writeFile(join(dir,'module.laoban.yaml'),JSON.stringify({name,links:name==='c'?['b']:[]}));
    }
    // a cannot finish until c releases it, c must wait until b finishes.
    // A generation-barrier or serial scheduler deadlocks until the watchdog.
    await writeFile(join(root,'probe.cjs'),`const fs=require('node:fs'),path=require('node:path');
const name=path.basename(process.cwd()),root=path.resolve('../..');
const marker=n=>path.join(root,n+'.done');
if(name==='a'){
 const deadline=Date.now()+8000;
 const timer=setInterval(()=>{
  if(fs.existsSync(marker('c'))){clearInterval(timer);fs.writeFileSync(marker('a'),'done');console.log('a');}
  else if(Date.now()>deadline){clearInterval(timer);console.error('a waited for c');process.exitCode=9;}
 },10);
}else{
 if(name==='c'&&!fs.existsSync(marker('b'))){console.error('c ran before b');process.exit(8);}
 fs.writeFileSync(marker(name),'done');console.log(name);
}`);
    const config=join(root,'.laoban','config.yaml');
    const run=(...args)=>spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd:root,encoding:'utf8',timeout:20000});
    return {root,config,run};
}
test('real CLI reads local worker count and CLI override; dependent process completes before unrelated slow process',async t=>{
    const {root,config,run}=await fixture(t);
    for(const [count,args] of [[2,[]],[1,['-w','2']]]){
        await writeFile(config,'localWorkers: '+count+'\n');
        for(const name of ['a','b','c'])await rm(join(root,name+'.done'),{force:true});
        const r=run('check',...args);assert.equal(r.status,0,r.stderr||r.error?.message);assert.deepEqual(r.stdout.trim().split(/\r?\n/).sort(),['a','b','c']);
        for(const name of ['a','b','c'])assert.equal(await readFile(join(root,name+'.done'),'utf8'),'done');
    }
});
test('worker validation precedes execution and previews; CLI override cannot conceal invalid config',async t=>{
    const {root,config,run}=await fixture(t);
    await writeFile(config,'local:\n  workers: 0\n');
    for(const args of [['mutate'],['mutate','--workers','2'],['mutate','--workers','0','--dry-run'],['mutate','-w','1.5']]){
        const r=run(...args);assert.notEqual(r.status,0,args.join(' '));assert.match(r.stderr,/workers/i);
        for(const n of ['a','b','c'])await assert.rejects(stat(join(root,'modules',n,'created')));
    }
    for(const args of [['mutate','--dry-run'],['mutate','--plan','normalised','--json']]){
        const result=run(...args);assert.notEqual(result.status,0);assert.match(result.stderr,/workers/i);
    }
    await rm(config);
    const dry=run('mutate','--dry-run');assert.equal(dry.status,0,dry.stderr);
    const plan=run('mutate','--plan','normalised','--json');assert.equal(plan.status,0,plan.stderr);assert.equal(JSON.parse(plan.stdout).nodes.length,3);
    const r=run('mutate','--directory',join(root,'modules','b'));assert.equal(r.status,0,r.stderr);assert.ok((await stat(join(root,'modules','b','created'))).isDirectory());
    await assert.rejects(stat(join(root,'modules','a','created')));
});
test('parallel CLI hard failure blocks its descendants, soft failure releases, independent work continues',async t=>{
    const {root,run}=await fixture(t);
    const hard=run('hard','-w','3');assert.notEqual(hard.status,0);assert.match(hard.stderr,/exit code 5/);
    await assert.rejects(stat(join(root,'modules','a','afterHard')));
    for(const n of ['b','c'])assert.ok((await stat(join(root,'modules',n,'afterHard'))).isDirectory());
    const soft=run('soft','--workers','3');assert.notEqual(soft.status,0);assert.match(soft.stderr,/exit code 5/);
    for(const n of ['a','b','c'])assert.ok((await stat(join(root,'modules',n,'afterSoft'))).isDirectory());
});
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
