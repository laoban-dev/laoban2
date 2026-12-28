import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,realpath,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {executeWorkerScript} from '../src/script-execution';
import type {WorkerScriptLauncher} from '../src/script-execution';
import type {Jcl} from '@laoban/worker';

const sha='a'.repeat(40);
async function fixture(t:TestContext){
    const root=await realpath(await mkdtemp(join(tmpdir(),'laoban-worker-launch-')));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const repo=join(root,'repository'),job=join(root,'job'),cwd=join(repo,'module'),marker=join(repo,'.laoban');
    await Promise.all([mkdir(cwd,{recursive:true}),mkdir(marker,{recursive:true}),mkdir(job)]);
    const jcl:Jcl={sessionId:'job-1',workerId:'worker-1',project:'test-project',sha,sync:'none',
        args:['custom','--all','--','two words'],
        script:{name:'custom',directory:'module',workspace:'.',session:'session-1',rootCommand:'patch-receive'}};
    const session=join(marker,'sessions','session-1'),invocation=join(session,'invocations','001-custom');
    return {repo,job,cwd,marker,jcl,session,invocation};
}

test('injected launch receives exact context and ordered output; evidence is retained before completion',async t=>{
    const f=await fixture(t);
    const runtime={localWorkers:3};
    const log=join(f.job,'console.log'),snapshot=join(f.job,'evidence','session','invocations','001-custom','progress.log');
    let release!:()=>void,entered!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
    const originalCwd=process.cwd(),originalEnv={...process.env};
    const launch:WorkerScriptLauncher=async(args,out,scope)=>{
        assert.deepEqual(args,['script','custom','--local','--runtime-config',join(f.job,'runtime.json'),'--all','--','two words']);
        assert.deepEqual(scope,{cwd:f.cwd,session:{session:'session-1',root:f.repo,rootCommand:'patch-receive',parentInstance:'environment-worker'}});
        assert.equal(process.cwd(),originalCwd);assert.deepEqual({...process.env},originalEnv);
        assert.deepEqual(JSON.parse(await readFile(join(f.job,'runtime.json'),'utf8')),runtime);
        out.writeOut('stdout\n');out.writeErr('stderr\n');await out.writeBytes(Uint8Array.from([0xe2,0x82]));await out.writeBytes(Uint8Array.from([0xac,10]));
        await mkdir(f.invocation,{recursive:true});
        await writeFile(join(f.invocation,'invocation.json'),JSON.stringify({parentInstance:'environment-worker',invocation:{request:{name:'custom'}}}));
        await writeFile(join(f.invocation,'progress.log'),'partial');
        entered();await gate;
        await writeFile(join(f.invocation,'progress.log'),'partial final');
        await writeFile(join(f.invocation,'result.json'),JSON.stringify({succeeded:true}));
        return 0;
    };
    const result=executeWorkerScript(f.jcl,f.job,f.repo,runtime,launch,async()=>sha,async()=>true);
    try{
        await Promise.race([started,result.then(()=>{throw Error('Launch completed before gate');})]);
        assert.equal(await readFile(log,'utf8'),'stdout\nstderr\n€\n');
        const deadline=Date.now()+8000;
        while(Date.now()<deadline){
            // The intermediate snapshot is asynchronous; no result may
            // release the gate before the copied partial evidence appears.
            const partial=await readFile(snapshot,'utf8').catch((e:NodeJS.ErrnoException)=>{
                if(e.code==='ENOENT')return '';throw e;
            });
            if(partial==='partial')break;
            await delay(25);
        }
        assert.equal(await readFile(snapshot,'utf8'),'partial');
    }finally{release();await result;}
    assert.deepEqual(await result,{status:'succeeded',revision:sha});
    assert.equal(await readFile(snapshot,'utf8'),'partial final');
    await assert.rejects(readFile(join(f.session,'.active')), {code:'ENOENT'});
    assert.equal(process.cwd(),originalCwd);assert.deepEqual({...process.env},originalEnv);
});

test('a launcher exit without matching invocation evidence cannot establish proof',async t=>{
    const f=await fixture(t);
    const result=await executeWorkerScript(f.jcl,f.job,f.repo,{},async(_args,output)=>{
        output.writeErr('preflight failed\n');return 1;
    },async()=>sha,async()=>true);
    assert.deepEqual(result,{status:'failed',reason:'Worker custom did not record a matching invocation result (exit 1)'});
    assert.equal(await readFile(join(f.job,'console.log'),'utf8'),'preflight failed\n');
    await assert.rejects(readFile(join(f.session,'.active')), {code:'ENOENT'});
});

test('a rejected launcher retains final partial evidence, releases the session and yields no revision proof',async t=>{
    const f=await fixture(t);
    await assert.rejects(executeWorkerScript(f.jcl,f.job,f.repo,{},async(_args,output)=>{
        output.writeErr('unexpected error\n');
        await mkdir(f.invocation,{recursive:true});
        await writeFile(join(f.invocation,'progress.log'),'failure detail');
        throw Error('injected launch rejection');
    },async()=>sha,async()=>true),{message:'injected launch rejection'});
    assert.equal(await readFile(join(f.job,'evidence','session','invocations','001-custom','progress.log'),'utf8'),'failure detail');
    assert.equal(await readFile(join(f.job,'console.log'),'utf8'),'unexpected error\n');
    await assert.rejects(readFile(join(f.session,'.active')),{code:'ENOENT'});
});
