import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import type {ArchitectureReport,ArchitectureSources,LanguageAcquirer} from '@laoban/architecture';

const {runCli}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:string[],overrides?:{
        architectureSources:ArchitectureSources;
        architectureLanguages:()=>ReadonlyMap<string,LanguageAcquirer>;
    })=>Promise<{status:number;stdout:string;stderr:string}>;
};

test('membership quality gate, role selection and inherited metadata use the same module projection',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-membership-policy-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(file:string,contents:unknown)=>{
        const path=join(root,file);await mkdir(dirname(path),{recursive:true});await writeFile(path,JSON.stringify(contents));
    };
    const architecture={roles:['Portable','Infrastructure'],requireRole:true,requireComponent:true};
    await put('.laoban/laoban.yaml',{name:'demo',architecture});
    await put('.laoban/components.yaml',{core:{description:'A capability'}});
    await put('.laoban/defaults.yaml',{component:'core',role:'Portable',custom:{flag:true}});
    await put('a/module.laoban.yaml',{name:'a',parents:['../.laoban/defaults']});
    await put('b/module.laoban.yaml',{name:'b',parents:['../.laoban/defaults'],role:'Typo'});
    const mode=(enforcement:'gate'|'ignore'|'monitor'|'warning'|'ratchet')=>put('.laoban/metrics.yaml',{architecture:{membership:{enforcement,...(enforcement==='ratchet'?{values:{core:1,'@workspace':0}}:{})}}});
    const run=(...args:string[])=>runCli(root,['admin',...args],{
        architectureSources:{list:async()=>assert.fail('Unexpected file listing'),read:async()=>assert.fail('Unexpected file read')},
        architectureLanguages:()=>assert.fail('Unexpected language adapter acquisition')
    });
    await mode('gate');
    const listed=await run('modules','--role','^Portable$','--component','core','--json');
    assert.equal(listed.status,0,listed.stderr);
    const output=JSON.parse(listed.stdout);
    assert.equal(output.project.components[0].moduleCount,1);
    assert.equal(output.project.components[0].modules[0].role,'Portable');
    assert.equal(output.project.components[0].modules[0].name,'a');
    const failed=await run('architecture','--json');
    assert.equal(failed.status,1,failed.stderr);
    assert.deepEqual((JSON.parse(failed.stdout) as ArchitectureReport).violations.map(v=>[v.module,v.code]),[['b','invalid-role']]);
    const quality=await run('quality','check','--json');
    assert.equal(quality.status,1,quality.stderr);
    assert.equal(JSON.parse(quality.stdout).measurements.architecture.membership.values.core,1);
    const text=await run('quality','check');
    assert.equal(text.status,1);
    assert.match(text.stdout,/Module: b.*\[core \| b\]/);
    assert.match(text.stdout,/Unknown architectural role "Typo".*b\/module[.]laoban[.]yaml.*Allowed roles: Portable, Infrastructure/);
    for(const enforcement of ['monitor','warning','ratchet'] as const){
        await mode(enforcement);
        const result=await run('quality','check','--json');
        assert.equal(result.status,0,result.stderr);
        assert.equal(JSON.parse(result.stdout).measurements.architecture.membership.values.core,1);
    }
    await mode('gate');
    const status=await run('quality','status','--component','core');
    assert.equal(status.status,1,status.stderr);assert.match(status.stdout,/Membership/);
    await mode('ignore');
    assert.equal((await run('quality','check','--json')).status,0);
    await mode('gate');
    await put('b/module.laoban.yaml',{name:'b',parents:['../.laoban/defaults'],role:'Infrastructure'});
    assert.equal((await run('quality','check','--json')).status,0);
});
