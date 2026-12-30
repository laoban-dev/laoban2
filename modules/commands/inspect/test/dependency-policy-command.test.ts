import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import type {ArchitectureReport,ArchitectureSources,LanguageAcquirer} from '@laoban/architecture';

const {runCli}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:string[],overrides:{
        architectureSources:ArchitectureSources;
        architectureLanguages:()=>ReadonlyMap<string,LanguageAcquirer>;
    })=>Promise<{status:number;stdout:string;stderr:string}>;
};
const architecture={roles:['domain','fixture'],requireRole:true,requireComponent:true,
    roleDependencies:{domain:['domain'],fixture:['domain','fixture']},componentGraph:{excludeRoles:['fixture']}};
const metrics=(enforcement:string)=>({architecture:{membership:{enforcement:'gate'},
    components:{enforcement:'gate'},'role-dependency':{enforcement}}});

async function workspace(t:TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban-role-policy-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(file:string,contents:unknown)=>{
        const path=join(root,file);await mkdir(dirname(path),{recursive:true});await writeFile(path,JSON.stringify(contents));
    };
    const run=(...args:string[])=>runCli(root,['admin',...args],{
        architectureSources:{list:async()=>assert.fail('Unexpected source listing'),read:async()=>assert.fail('Unexpected source read')},
        architectureLanguages:()=>assert.fail('Unexpected language adapter acquisition')
    });
    const settings=(value:unknown)=>put('.laoban/laoban.yaml',{name:'demo',architecture:value});
    const mode=(enforcement:string)=>put('.laoban/metrics.yaml',metrics(enforcement));
    await settings(architecture);
    await put('.laoban/components.yaml',{a:{dependsOn:['b']},b:{dependsOn:[]}});
    await put('a/module.laoban.yaml',{name:'a',role:'domain',component:'a',language:'java',links:['b'],devLinks:['fixture']});
    await put('b/module.laoban.yaml',{name:'b',role:'domain',component:'b',language:'custom'});
    await put('fixture/module.laoban.yaml',{name:'fixture',role:'fixture',component:'b',peerLinks:['a-helper']});
    await put('a-helper/module.laoban.yaml',{name:'a-helper',role:'domain',component:'a'});
    return {root,put,run,mode,settings};
}

test('selected component graph and role matrix are independent, with meaningful diagnostics and quality evidence',async t=>{
    const {root,run,mode,settings}=await workspace(t);
    await mode('gate');
    const failed=await run('architecture','--json');
    assert.equal(failed.status,1,failed.stderr);
    const report=JSON.parse(failed.stdout) as ArchitectureReport;
    assert.deepEqual(report.violations,[{
        policy:'role-dependency',code:'forbidden-role-dependency',module:'a',file:'a/module.laoban.yaml',
        message:'domain a -> fixture fixture (development)'
    }]);
    const quality=await run('quality','check','--json','--record');
    assert.equal(quality.status,1,quality.stderr);
    const evidence=JSON.parse(quality.stdout);
    assert.equal(evidence.metrics['architecture.role-dependency.a'],1);
    assert.equal(evidence.metrics['architecture.components.@workspace'],0);
    assert.deepEqual(evidence.evidence.architecture.violations,report.violations);
    assert.deepEqual(JSON.parse(await readFile(join(root,'.laoban','metrics-result.json'),'utf8')),evidence);
    const detail=await run('quality','check');
    assert.match(detail.stdout,/domain a -> fixture fixture/);
    await mode('monitor');
    assert.equal((await run('quality','check','--json')).status,0);
    await mode('ignore');
    assert.equal((await run('quality','check','--json')).status,0);
    await settings({...architecture,componentGraph:{}});
    const unfiltered=await run('architecture','--json');
    assert.equal(unfiltered.status,1);
    assert.deepEqual((JSON.parse(unfiltered.stdout) as ArchitectureReport).violations.map(v=>v.code),
        ['forbidden-component-dependency','observed-component-cycle']);
});

test('role ratchets initialise and tighten through existing settings; invalid configuration never mutates them',async t=>{
    const {root,run,mode,settings,put}=await workspace(t);
    const read=()=>readFile(join(root,'.laoban','metrics.yaml'),'utf8');
    await mode('ratchet');
    const before=await read();
    await settings({...architecture,roleDependencies:undefined});
    const invalid=await run('quality','ratchet','--initial');
    assert.equal(invalid.status,1);assert.match(invalid.stderr,/architecture.roleDependencies/);
    assert.equal(await read(),before);
    await settings(architecture);
    const initial=await run('quality','ratchet','--initial');
    assert.equal(initial.status,0,initial.stderr);
    assert.match(initial.stdout,/architecture.role-dependency \[a\]: uninitialised -> 1/);
    assert.equal((await run('quality','check','--json')).status,0);
    await put('a/module.laoban.yaml',{name:'a',role:'domain',component:'a',links:['b']});
    const tighter=await run('quality','ratchet','--tighten');
    assert.equal(tighter.status,0,tighter.stderr);assert.match(tighter.stdout,/\[a\]: 1 -> 0/);
    await put('a/module.laoban.yaml',{name:'a',role:'domain',component:'a',links:['b'],devLinks:['fixture']});
    assert.equal((await run('quality','check','--json')).status,1);
});
