import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
const {runLog}=require('../test-support/history-fixture.mjs') as {
    runLog:(root:string,args:string[])=>Promise<{code:number;stdout:string;stderr:string}>;
};
const old='2026-12-26-001-publish',latest='2026-12-26-002-publish';
const target='logs/project-example/~v-002-prepare~50ublish-prepare~50ublish-step-003-group-001.log';
const other='logs/project-example/publish-step-001-group-001.log';
async function fixture(t:import('node:test').TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban-exact-log-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban','sessions'),{recursive:true});
    await writeFile(join(root,'.laoban','laoban.yaml'),'invalid YAML (log does not load configuration)');
    async function put(session:string,path:string,contents:string){
        const file=join(root,'.laoban','sessions',session,...path.split('/'));
        await mkdir(dirname(file),{recursive:true});await writeFile(file,contents);
    }
    await put(old,target,'OLD CAUSE');
    await put(latest,target,'CURRENT CAUSE');
    await put(latest,other,'UNRELATED');
    return {root,put,run:(...args:string[])=>runLog(root,args)};
}
test('exact log path selects one instance including a nested invocation and pins its session',async t=>{
    const {run}=await fixture(t);
    for(const [selector,cause] of [[old,'OLD CAUSE'],['002','CURRENT CAUSE']] as const){
        const result=await run('--session',selector,'--path',target);
        assert.equal(result.code,0,result.stderr);
        assert.ok(result.stdout.includes(cause));
        assert.doesNotMatch(result.stdout,/UNRELATED/);
        assert.doesNotMatch(result.stdout,cause==='OLD CAUSE'?/CURRENT CAUSE/:/OLD CAUSE/);
    }
    for(const args of [
        ['--path',target],
        ['--session',latest,'--path',target,'--failure'],
        ['--session',latest,'--path',target,'-p','example'],
        ['--session',latest,'--path','../secret.log'],
        ['--session',latest,'--path','logs/project-example/../secret.log'],
        ['--session',latest,'--path','logs/project-example/missing.log'],
        ['--session','no-match','--path',target]
    ]){
        const result=await run(...args);
        assert.notEqual(result.code,0,args.join(' '));
        assert.equal(result.stdout,'');
    }
});
test('exact log selector does not replay a linked owner or file',async t=>{
    const {root,run}=await fixture(t);
    const outside=join(root,'outside');
    await mkdir(outside);await writeFile(join(outside,'private.log'),'SECRET');
    const logs=join(root,'.laoban','sessions',latest,'logs');
    try{
        await symlink(outside,join(logs,'project-linked'),'junction');
        await symlink(join(outside,'private.log'),join(logs,'project-example','linked.log'),'file');
    }catch(e){
        if(typeof e==='object'&&e!==null&&'code' in e&&['EPERM','EACCES','ENOSYS'].includes(String(e.code))){t.skip('symlinks unavailable');return;}
        throw e;
    }
    for(const path of ['logs/project-linked/private.log','logs/project-example/linked.log']){
        const result=await run('--session',latest,'--path',path);
        assert.notEqual(result.code,0);
        assert.doesNotMatch(result.stdout,/SECRET/);
    }
});
