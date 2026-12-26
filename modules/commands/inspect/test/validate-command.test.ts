import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
const {runCli}=require('../test-support/cli-fixture.mjs') as {runCli:(root:string,args:string[])=>Promise<{status:number;stdout:string;stderr:string}>};
test('admin validate groups causes, honours the compile default and ignores unrelated workflows',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-validate-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(path:string,contents:unknown)=>{const f=join(root,path);await mkdir(dirname(f),{recursive:true});await writeFile(f,typeof contents==='string'?contents:JSON.stringify(contents));};
    await put('.laoban/laoban.yaml',{name:'validate',parents:['common','typescript']});
    await put('.laoban/common.yaml',{scripts:{compile:{description:'Compile'},test:{description:'Test'},removeArtifacts:{description:'Clean'}}});
    await put('.laoban/typescript.yaml',await readFile(join(__dirname,'../../../../.laoban/bundles/typescript.yaml'),'utf8'));
    for(const [name,compile,build] of [['default',undefined,undefined],['enabled',true,' '],['off',false,undefined],['ok',true,'tsc'],['custom',true,undefined]] as const){
        await put(name+'/module.laoban.yaml',{name,language:name==='custom'?'java':'typescript',...(compile===undefined?{}:{compile})});
        await put(name+'/package.json',{name,scripts:build===undefined?{}:{build}});
    }
    const run=(...args:string[])=>runCli(root,['admin','validate',...args]);
    const summary=await run();assert.notEqual(summary.status,0);assert.match(summary.stdout,/missing-build-script.*2 affected/);
    assert.doesNotMatch(summary.stdout,/default\/package.json/);
    const full=await run('--full');assert.notEqual(full.status,0);assert.match(full.stdout,/default\/package.json/);assert.match(full.stdout,/enabled\/package.json/);assert.doesNotMatch(full.stdout,/off\/package.json/);
    const json=await run('--json');assert.notEqual(json.status,0);
    const result=JSON.parse(json.stdout);assert.equal(result.modules,5);assert.equal(result.passed,false);assert.equal(result.findings.length,2);
    await put('default/package.json',{scripts:{build:'tsc'}});await put('enabled/package.json',{scripts:{build:'tsc'}});
    const good=await run('--json');assert.equal(good.status,0,good.stderr);assert.equal(JSON.parse(good.stdout).passed,true);
});
