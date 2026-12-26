import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import type {ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,mkdir,rm,writeFile,readdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {nativeWorkerServices} from '../src/worker-command';
import type {WorkerView} from '@laoban/worker';
import {runCli} from '../test-support/cli-fixture';

const git=(root:string,...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true}).trim();
async function until<T>(f:()=>Promise<T|undefined>,timeout=20000):Promise<T>{
    const end=Date.now()+timeout;
    for(;;){const result=await f();if(result!==undefined)return result;if(Date.now()>=end)throw Error('Timed out waiting for worker');await delay(30);}
}
test('native CLI sync: two projects, full/delta/none, persistent inventory after restart; no command execution', {timeout:60000},async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban worker sync ')),communication=join(root,'shared'),cache=join(root,'private');
    const children:ChildProcess[]=[];
    t.after(async()=>{
        for(const child of children)if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill('SIGKILL');await exited;}
        await rm(root,{recursive:true,force:true});
    });
    async function project(name:string){
        const path=join(root,name);await mkdir(join(path,'.laoban'),{recursive:true});
        await writeFile(join(path,'.laoban','laoban.yaml'),'name: "@test/'+name+'"\n');
        await writeFile(join(path,'.laoban','config.yaml'),JSON.stringify({workers:{directory:communication,workingDirectory:cache,heartbeatMs:50,pollMs:20,expiryMs:5000}}));
        git(path,'init','-q');git(path,'config','user.name','Test');git(path,'config','user.email','test@example.invalid');
        git(path,'config','commit.gpgsign','false');git(path,'config','core.autocrlf','false');
        async function commit(contents:string){
            await writeFile(join(path,'contents.txt'),contents);
            git(path,'add','.laoban/laoban.yaml','contents.txt');git(path,'commit','-qm',contents);
            return git(path,'rev-parse','HEAD');
        }
        return {path,commit};
    }
    const a=await project('alpha'),b=await project('beta');
    const first=await a.commit('one'),other=await b.commit('other');
    const store=await nativeWorkerServices.workerStore(communication);
    const idle=async(id?:string)=>until(async()=>(await store.workers()).find(w=>(!id||w.registration.id===id)&&w.heartbeat.status==='idle'));
    async function start(){
        const child=spawn(process.execPath,['--conditions=development','--require',require.resolve('ts-node/register/transpile-only'),
            join(__dirname,'../src/index.ts'),'admin','worker','start','--directory',a.path,'--name','stable'],{stdio:['ignore','pipe','pipe']});
        children.push(child);
        let errors='';child.stderr?.on('data',d=>errors+=String(d));
        child.stdout?.resume();
        const view=await until(async()=>{
            if(child.exitCode!==null)throw Error(errors);
            return (await store.workers()).find(w=>w.heartbeat.status==='idle');
        });
        return {child,view};
    }
    async function stop(child:ChildProcess,view:WorkerView){
        const exit=once(child,'exit');
        await store.requestStop(view.registration.id);
        const [code]=await exit;assert.equal(code,0);
    }
    const initial=await start(),id=initial.view.registration.id;
    assert.deepEqual(initial.view.heartbeat.repositories,{});
    async function sync(path:string,sha:string,mode:string){
        await idle(id);
        const result=await runCli(path,['admin','worker','sync',id]);
        assert.equal(result.status,0,result.stderr);
        assert.ok(result.stdout.includes('('+mode+'; '),result.stdout);
        assert.ok(result.stdout.includes('Synchronised: '+sha),result.stdout);
        const hb=(await idle(id)).heartbeat;
        return hb.repositories;
    }
    assert.deepEqual(await sync(a.path,first,'full'),{'@test/alpha':first});
    assert.deepEqual(await sync(a.path,first,'none'),{'@test/alpha':first});
    const second=await a.commit('two');
    // A changed working-tree project name cannot change the committed identity.
    await writeFile(join(a.path,'.laoban','laoban.yaml'),'name: wrong-name\n');
    assert.deepEqual(await sync(a.path,second,'incremental'),{'@test/alpha':second});
    assert.deepEqual(await sync(b.path,other,'full'),{'@test/alpha':second,'@test/beta':other});
    // Four JCLs, one of them no-transfer, and no filesystem command execution.
    const jobs=await readdir(join(communication,'jcl'));
    assert.equal(jobs.length,4);
    assert.ok(jobs.every(id=>/^\d{4}-\d{2}-\d{2}-\d{3,}$/.test(id)),jobs.join(', '));
    let bundles=0;
    for(const job of jobs)if((await readdir(join(communication,'jcl',job))).includes('repository.bundle'))bundles++;
    assert.equal(bundles,3);
    await store.submit({workerId:id,sessionId:'ordinary-command',project:'@test/alpha',sha:second,args:['check']});
    const rejected=await until(async()=> (await store.state('ordinary-command')).admission);
    assert.deepEqual(rejected,{status:'rejected',reason:'Production execution is not configured'});
    await idle(id);
    await store.submit({workerId:id,sessionId:'invalid-bundle',project:'@test/alpha',sha:'f'.repeat(40),args:[],sync:'full'},
        path=>writeFile(path,'not a Git bundle'));
    const failed=await until(async()=> (await store.state('invalid-bundle')).result);
    assert.equal(failed.status,'failed');
    assert.deepEqual((await idle(id)).heartbeat.repositories,{'@test/alpha':second,'@test/beta':other});
    await stop(initial.child,initial.view);
    assert.deepEqual(await store.workers(),[]);
    const restarted=await start();
    assert.notEqual(restarted.view.registration.id,id);
    assert.deepEqual(restarted.view.heartbeat.repositories,{'@test/alpha':second,'@test/beta':other});
    const duplicate=await runCli(a.path,['admin','worker','start','--name','stable']);
    assert.notEqual(duplicate.status,0);
    assert.match(duplicate.stderr,/already in use/);
    await stop(restarted.child,restarted.view);
    assert.deepEqual(await readdir(cache),['w001']);
    const namedCache=join(cache,'w001');
    assert.deepEqual((await readdir(namedCache)).sort(),['p001','p001.json','p002','p002.json','worker.json']);
    const contents=await Promise.all(['p001','p002'].map(p=>readFile(join(namedCache,p,'contents.txt'),'utf8')));
    assert.deepEqual(contents.sort(),['other','two']);
});
