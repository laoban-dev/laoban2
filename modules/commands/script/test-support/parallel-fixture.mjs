// Shared fixtures for the parallel integration test files.
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runCli} from './cli-fixture.mjs';

// The actual scheduler probe keeps its deadlock watchdog. The CLI itself
// runs in-process so only the real probe commands start child processes.
const probeTimeoutMs=45000;
async function fixture(t,runCommand=runCli){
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
 const deadline=Date.now()+${probeTimeoutMs};
 const timer=setInterval(()=>{
  if(fs.existsSync(marker('c'))){clearInterval(timer);fs.writeFileSync(marker('a'),'done');console.log('a');}
  else if(Date.now()>deadline){clearInterval(timer);console.error('a waited for c');process.exitCode=9;}
 },10);
}else{
 if(name==='c'&&!fs.existsSync(marker('b'))){console.error('c ran before b');process.exit(8);}
 fs.writeFileSync(marker(name),'done');console.log(name);
}`);
    const config=join(root,'.laoban','config.yaml');
    const run=(...args)=>runCommand(root,args);
    return {root,config,run};
}

export {fixture};
