import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import type {ArchitectureReport} from '@laoban/architecture';

const {runCli}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:string[],overrides?:{architectureLanguages:()=>never})=>Promise<{status:number;stdout:string;stderr:string}>;
};

async function fixture(t:TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban-module-conventions-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(file:string,content:string)=>{
        const path=join(root,file);await mkdir(dirname(path),{recursive:true});await writeFile(path,content);
    };
    const put=(file:string,contents:unknown)=>write(file,JSON.stringify(contents));
    const settings=(files:unknown)=>put('.laoban/laoban.yaml',{name:'demo',architecture:{requireComponent:true,requiredModuleFiles:files}});
    const components=(dirs:unknown)=>put('.laoban/components.yaml',{core:{dependsOn:[],directories:dirs},other:{dependsOn:[],directories:['other']}});
    const metrics=(mode:string)=>put('.laoban/metrics.yaml',{architecture:{membership:{enforcement:'gate'},
        'component-ownership':{enforcement:mode},'required-module-files':{enforcement:mode}}});
    const run=(...args:string[])=>runCli(root,['admin',...args],{architectureLanguages:()=>assert.fail('Must not acquire language adapters')});
    await settings(['README.md']);
    await components(['core']);
    await metrics('gate');
    await put('core/module.laoban.yaml',{name:'core',component:'core',language:'custom'});
    await put('wrong/module.laoban.yaml',{name:'wrong',component:'core',role:'test'});
    await write('core/README.md',''); // Empty and gitignored files still count.
    await write('.gitignore','README.md\n');
    await mkdir(join(root,'wrong','README.md')); // A directory does not count.
    return {root,write,put,run,settings,components,metrics};
}

test('physical placement and required files use independent gates and native file inspection',async t=>{
    const {root,run,write,components,metrics}=await fixture(t);
    const failed=await run('architecture','--json');
    assert.equal(failed.status,1,failed.stderr);
    const report=JSON.parse(failed.stdout) as ArchitectureReport;
    assert.deepEqual(report.violations.map(v=>[v.policy,v.code,v.module,v.file]),[
        ['component-ownership','misplaced-module','wrong','wrong/module.laoban.yaml'],
        ['required-module-files','missing-module-file','wrong','wrong/README.md']
    ]);
    const quality=await run('quality','check','--json','--record');
    assert.equal(quality.status,1,quality.stderr);
    const evidence=JSON.parse(quality.stdout);
    for(const policy of ['component-ownership','required-module-files']){
        assert.equal(evidence.metrics['architecture.'+policy+'.core'],1);
        assert.equal(evidence.metrics['architecture.'+policy+'.other'],0);
    }
    assert.deepEqual(evidence.evidence.architecture.violations,report.violations);
    await metrics('monitor');
    assert.equal((await run('quality','check','--json')).status,0);
    await metrics('ignore');
    assert.equal((await run('architecture','--json')).status,0);
    await metrics('gate');
    await components(['core','wrong']);
    await rm(join(root,'wrong','README.md'),{recursive:true});
    await write('wrong/README.md','good');
    const passing=await run('quality','check','--json');
    assert.equal(passing.status,0,passing.stderr);
    assert.deepEqual(JSON.parse(passing.stdout).evidence.architecture.violations,[]);
});

test('invalid configuration prevents initialising either ratchet; valid repairs tighten both',async t=>{
    const {root,run,write,settings,components,metrics}=await fixture(t);
    await metrics('ratchet');
    const read=()=>readFile(join(root,'.laoban','metrics.yaml'),'utf8');
    const before=await read();
    await components(undefined);
    const badDirs=await run('quality','ratchet','--initial');
    assert.equal(badDirs.status,1);assert.match(badDirs.stderr,/core\.directories/);
    assert.equal(await read(),before);
    await components(['core']);
    await settings(['../README.md']);
    const badFiles=await run('quality','ratchet','--initial');
    assert.equal(badFiles.status,1);assert.match(badFiles.stderr,/architecture.requiredModuleFiles/);
    assert.equal(await read(),before);
    await settings(['README.md']);
    const initial=await run('quality','ratchet','--initial');
    assert.equal(initial.status,0,initial.stderr);
    assert.match(initial.stdout,/architecture.component-ownership \[core\]: uninitialised -> 1/);
    assert.match(initial.stdout,/architecture.required-module-files \[core\]: uninitialised -> 1/);
    await components(['core','wrong']);
    await rm(join(root,'wrong','README.md'),{recursive:true});
    await write('wrong/README.md','good');
    const tight=await run('quality','ratchet','--tighten');
    assert.equal(tight.status,0,tight.stderr);
    assert.match(tight.stdout,/architecture.component-ownership \[core\]: 1 -> 0/);
    assert.match(tight.stdout,/architecture.required-module-files \[core\]: 1 -> 0/);
    await rm(join(root,'wrong','README.md'));
    assert.equal((await run('quality','check','--json')).status,1);
});

test('legacy policy configuration and a non-directory ancestor of a required file',async t=>{
    const {root,run,write,put,components}=await fixture(t);
    await rm(join(root,'.laoban','metrics.yaml'));
    await components(['core','wrong']);
    await put('.laoban/laoban.yaml',{name:'demo',architecture:{
        policies:['component-ownership','required-module-files'],requiredModuleFiles:['docs/contract.md']
    }});
    await write('core/docs','not a directory');
    await write('wrong/docs/contract.md','present');
    const failed=await run('architecture','--json');
    assert.equal(failed.status,1,failed.stderr);
    assert.deepEqual((JSON.parse(failed.stdout) as ArchitectureReport).violations.map(v=>[v.code,v.file]),
        [['missing-module-file','core/docs/contract.md']]);
});
