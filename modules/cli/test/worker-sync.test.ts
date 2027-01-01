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
import {testStages} from '../../../.laoban/tools/test-stage-profile';

const git=(root:string,...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true}).trim();
// Startup includes loading the source CLI, native boot evidence and (for a
// restart) reading the retained Git caches. Keep ordinary job waits separate.
const startupTimeout=60000;
async function until<T>(f:()=>Promise<T|undefined>,timeout=20000,describe=()=> 'worker observation'):Promise<T>{
    const end=Date.now()+timeout;
    for(;;){const result=await f();if(result!==undefined)return result;if(Date.now()>=end)throw Error('Timed out after '+timeout+'ms waiting for '+describe());await delay(30);}
}
test('native CLI sync: two projects, full/delta/none, persistent and temporary cache lifecycles; no command execution', {timeout:180000},async t=>{
    const stage=testStages();
    t.after(()=>stage());
    stage('fixture setup and initial commits');
    const root=await mkdtemp(join(tmpdir(),'laoban worker sync ')),communication=join(root,'shared'),cache=join(root,'private');
    const children:ChildProcess[]=[];
    const temporaryParent=join(root,'temp');await mkdir(temporaryParent);
    t.after(async()=>{
        stage('fixture cleanup');
        try{
            for(const child of children)if(child.pid!==undefined&&child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill('SIGKILL');await exited;}
            await rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:100});
        }finally{stage();}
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
    const machineConfig=join(root,'machine.yaml');
    await writeFile(machineConfig,JSON.stringify({workers:{directory:'shared',workingDirectory:'private',heartbeatMs:50,pollMs:20,expiryMs:5000}}));
    const a=await project('alpha'),b=await project('beta');
    const first=await a.commit('one'),other=await b.commit('other');
    const store=await nativeWorkerServices.workerStore(communication);
    const idle=async(id?:string)=>until(async()=>(await store.workers()).find(w=>(!id||w.registration.id===id)&&w.heartbeat.status==='idle'));
    async function start(name?:string){
        const child=spawn(process.execPath,['--conditions=development','--require',require.resolve('ts-node/register/transpile-only'),
            join(__dirname,'../src/index.ts'),'admin','worker','start','--config',machineConfig,...(name===undefined?[]:['--name',name])],
            {env:{...process.env,TMPDIR:temporaryParent,TMP:temporaryParent,TEMP:temporaryParent},stdio:['ignore','pipe','pipe']});
        children.push(child);
        let output='',errors='',spawnError:Error|undefined,observed:readonly WorkerView[]=[];
        child.stdout?.on('data',d=>output=(output+String(d)).slice(-2000));
        child.stderr?.on('data',d=>errors=(errors+String(d)).slice(-2000));
        child.on('error',error=>{spawnError=error;});
        const description=()=> 'worker startup '+children.length+' ('+(name??'unnamed')+')\nobserved workers: '+JSON.stringify(observed.map(w=>({name:w.registration.name,status:w.heartbeat.status})))+'\nstdout: '+(output||'(empty)')+'\nstderr: '+(errors||'(empty)');
        const view=await until(async()=>{
            if(spawnError)throw Error(description(),{cause:spawnError});
            if(child.exitCode!==null||child.signalCode!==null)throw Error('Worker exited before readiness ('+(child.exitCode??child.signalCode)+'): '+description());
            observed=await store.workers();
            return observed.find(w=>w.heartbeat.status==='idle');
        },startupTimeout,description);
        return {child,view};
    }
    async function stop(child:ChildProcess,view:WorkerView){
        const exit=once(child,'exit');
        await store.requestStop(view.registration.id);
        const [code]=await exit;assert.equal(code,0);
    }
    stage('named worker startup');
    const initial=await start('stable'),id=initial.view.registration.id;
    assert.deepEqual(initial.view.heartbeat.repositories,{});
    async function sync(path:string,sha:string,mode:string,workerId=id){
        await idle(workerId);
        const result=path===b.path
            ?await runCli(root,['admin','worker','sync',workerId,'--config',machineConfig,'--directory',path])
            :await runCli(path,['admin','worker','sync',workerId]);
        assert.equal(result.status,0,result.stderr);
        assert.ok(result.stdout.includes('('+mode+'; '),result.stdout);
        assert.ok(result.stdout.includes('Synchronised: '+sha),result.stdout);
        const hb=(await idle(workerId)).heartbeat;
        return hb.repositories;
    }
    stage('alpha full transfer');
    assert.deepEqual(await sync(a.path,first,'full'),{'@test/alpha':first});
    stage('alpha no transfer');
    assert.deepEqual(await sync(a.path,first,'none'),{'@test/alpha':first});
    stage('alpha second commit and dirty identity');
    const second=await a.commit('two');
    // A changed working-tree project name cannot change the committed identity.
    await writeFile(join(a.path,'.laoban','laoban.yaml'),'name: wrong-name\n');
    stage('alpha incremental transfer');
    assert.deepEqual(await sync(a.path,second,'incremental'),{'@test/alpha':second});
    stage('beta full transfer and bundle evidence');
    assert.deepEqual(await sync(b.path,other,'full'),{'@test/alpha':second,'@test/beta':other});
    // Four JCLs, one of them no-transfer, and no filesystem command execution.
    const jobs=await readdir(join(communication,'jcl'));
    assert.equal(jobs.length,4);
    assert.ok(jobs.every(id=>/^\d{4}-\d{2}-\d{2}-\d{3,}$/.test(id)),jobs.join(', '));
    let bundles=0;
    for(const job of jobs)if((await readdir(join(communication,'jcl',job))).includes('repository.bundle'))bundles++;
    assert.equal(bundles,3);
    stage('reject ordinary command');
    await store.submit({workerId:id,sessionId:'ordinary-command',project:'@test/alpha',sha:second,args:['check']});
    const rejected=await until(async()=> (await store.state('ordinary-command')).admission);
    assert.deepEqual(rejected,{status:'rejected',reason:'Production execution is not configured'});
    await idle(id);
    stage('invalid bundle and retained repositories');
    await store.submit({workerId:id,sessionId:'invalid-bundle',project:'@test/alpha',sha:'f'.repeat(40),args:[],sync:'full'},
        path=>writeFile(path,'not a Git bundle'));
    const failed=await until(async()=> (await store.state('invalid-bundle')).result);
    assert.equal(failed.status,'failed');
    assert.deepEqual((await idle(id)).heartbeat.repositories,{'@test/alpha':second,'@test/beta':other});
    stage('named worker stop');
    await stop(initial.child,initial.view);
    assert.deepEqual(await store.workers(),[]);
    stage('named worker restart and retained cache');
    const restarted=await start('stable');
    assert.notEqual(restarted.view.registration.id,id);
    assert.deepEqual(restarted.view.heartbeat.repositories,{'@test/alpha':second,'@test/beta':other});
    stage('duplicate named startup rejection');
    const duplicate=await runCli(a.path,['admin','worker','start','--name','stable']);
    assert.notEqual(duplicate.status,0);
    assert.match(duplicate.stderr,/already in use/);
    stage('named worker stop and cache inspection');
    await stop(restarted.child,restarted.view);
    assert.deepEqual(await readdir(cache),['w001']);
    const namedCache=join(cache,'w001');
    assert.deepEqual((await readdir(namedCache)).sort(),['p001','p001.json','p002','p002.json','worker.json']);
    const contents=await Promise.all(['p001','p002'].map(p=>readFile(join(namedCache,p,'contents.txt'),'utf8')));
    assert.deepEqual(contents.sort(),['other','two']);
    // Unnamed workers ignore the named-cache root, synchronise once per
    // lifetime, and remove only their temporary checkout on graceful stop.
    stage('unnamed worker startup');
    const unnamed=await start();
    const autoId=unnamed.view.registration.id;
    assert.equal(unnamed.view.registration.name,autoId);
    assert.deepEqual(unnamed.view.heartbeat.repositories,{});
    stage('unnamed full transfer');
    assert.deepEqual(await sync(a.path,second,'full',autoId),{'@test/alpha':second});
    stage('unnamed no transfer and temporary cache');
    assert.deepEqual(await sync(a.path,second,'none',autoId),{'@test/alpha':second});
    const temporary=(await readdir(temporaryParent)).filter(name=>name.startsWith('lw-'));
    assert.equal(temporary.length,1);
    assert.equal(await readFile(join(temporaryParent,temporary[0]!,'w001','p001','contents.txt'),'utf8'),'two');
    const retainedJobs=await readdir(join(communication,'jcl'));
    stage('unnamed worker stop and cleanup');
    await stop(unnamed.child,unnamed.view);
    assert.deepEqual((await readdir(temporaryParent)).filter(name=>name.startsWith('lw-')),[]);
    assert.deepEqual(await readdir(cache),['w001']);
    assert.deepEqual(await readdir(join(communication,'jcl')),retainedJobs);
    stage('fresh unnamed worker startup');
    const fresh=await start();
    assert.notEqual(fresh.view.registration.id,autoId);
    assert.deepEqual(fresh.view.heartbeat.repositories,{});
    stage('fresh unnamed worker stop');
    await stop(fresh.child,fresh.view);
    assert.deepEqual((await readdir(temporaryParent)).filter(name=>name.startsWith('lw-')),[]);
    stage();
});
