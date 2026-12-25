// Shared fixtures for the parallel integration test files.
import {createRequire} from 'node:module';
import {mkdtemp,mkdir,writeFile,rm,stat,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../../tsconfig.json',import.meta.url))];
const cli=fileURLToPath(new URL('../test-support/entry.cjs',import.meta.url));
async function fixture(t,entry=cli){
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
    const run=(...args)=>spawnSync(process.execPath,[...sourcePreload,entry,...args],{cwd:root,encoding:'utf8',timeout:20000});
    return {root,config,run};
}

export {sourcePreload, cli, fixture};
