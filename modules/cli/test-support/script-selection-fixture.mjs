// Shared fixtures for the script-selection integration test files.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))];
const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
const def=script=>({description:'test',script});
const step=(name,command,dependsOn=[],options={})=>({name,command,dependsOn,...options});
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-selection-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    const scripts={
        impact:def({command:'file:pwd',make:true,linksOrder:true}),
        pwd:def('file:pwd'),
        intent:def(['script:probe',{command:'global:echo unexpected',guard:'${options.clean}'}]),
        probe:def([{command:'global:echo ${options.mode} ${options.clean} ${args0}'},{command:'global:echo build-only',guard:{value:'${options.mode}',equals:'build'}}]),
        ordered:def([step('prepare','file:pwd'),step('compile','file:pwd',['prepare'],{linksOrder:true,guard:{value:'${module.enabled}'}}),step('test','file:pwd',['compile'])]),
        barrier:def([step('before','file:pwd'),step('fence','global:echo fence',[],{singleton:true,guard:false}),step('after','file:pwd')]),
        reduction:def([step('first','file:pwd'),step('second','file:pwd',['first']),step('third','file:pwd',['first','second'])]),
        omitted:def({command:'file:mkDir(never)',guard:false}),
        mutate:def('file:mkDir(created)'),
        invalid:def({command:'file:${missing}',guard:{value:'${module.enabled}'}})
    };
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'script-project',scripts}));
    for(const [name,component,links,enabled] of [['alpha','example',[],undefined],['beta','other',['alpha'],true],['gamma','other',[],false]]){
        const dir=join(root,'modules',name);await mkdir(dir,{recursive:true});
        await writeFile(join(dir,'module.laoban.yaml'),JSON.stringify({name,component,links,enabled}));
    }
    const run=(...args)=>spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd:root,encoding:'utf8'});
    const success=(...args)=>{const r=run(...args);assert.equal(r.status,0,r.stderr);return r;};
    const inspect=(script,...args)=>JSON.parse(success(script,...args,'--json').stdout);
    return {root,run,success,inspect};
}

export {step, fixture};
