import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,stat,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const cli=fileURLToPath(new URL('../dist/index.js',import.meta.url));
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
    const run=(...args)=>spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8',timeout:20000});
    return {root,config,run};
}
test('real CLI reads local worker count and CLI override; dependent process completes before unrelated slow process',async t=>{
    const {root,config,run}=await fixture(t);
    for(const [count,args] of [[2,[]],[1,['-w','2']]]){
        await writeFile(config,'local:\n  workers: '+count+'\n');
        for(const name of ['a','b','c'])await rm(join(root,name+'.done'),{force:true});
        const r=run('check',...args);assert.equal(r.status,0,r.stderr||r.error?.message);assert.deepEqual(r.stdout.trim().split(/\r?\n/).sort(),['a','b','c']);
        for(const name of ['a','b','c'])assert.equal(await readFile(join(root,name+'.done'),'utf8'),'done');
    }
});
test('worker validation precedes real execution; previews ignore machine-local file; CLI override cannot conceal invalid config',async t=>{
    const {root,config,run}=await fixture(t);
    await writeFile(config,'local:\n  workers: 0\n');
    for(const args of [['mutate'],['mutate','--workers','2'],['mutate','--workers','0','--dry-run'],['mutate','-w','1.5']]){
        const r=run(...args);assert.notEqual(r.status,0,args.join(' '));assert.match(r.stderr,/workers/i);
        for(const n of ['a','b','c'])await assert.rejects(stat(join(root,'modules',n,'created')));
    }
    const dry=run('mutate','--dry-run');assert.equal(dry.status,0,dry.stderr);
    const plan=run('mutate','--plan','normalised','--json');assert.equal(plan.status,0,plan.stderr);assert.equal(JSON.parse(plan.stdout).nodes.length,3);
    await rm(config);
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
