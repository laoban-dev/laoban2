import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {nativeWorkerServices} from '../src/worker-command';
import {runCli} from '../test-support/cli-fixture';
import {nativeDeliveryAccess,gitProjectRoot} from '@laoban/node-git';
import {encodeArchive} from '@laoban/zip-io';

const git=(root:string,...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true}).trim();
test('ordinary check dispatches committed source and imports evidence; failure and local override', {timeout:90000},async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban worker check ')),project=join(root,'project'),shared=join(root,'shared');
    const marker=join(project,'.laoban');
    await mkdir(marker,{recursive:true});
    await writeFile(join(project,'.gitignore'),'.laoban/config.yaml\n.laoban/sessions/\n.laoban/status/\n.laoban/profile/\n.log\n');
    await writeFile(join(project,'module.laoban.yaml'),JSON.stringify({name:'module'}));
    const configure=async(dispatch?:boolean)=>writeFile(join(marker,'config.yaml'),JSON.stringify({localWorkers:1,workers:{
        directory:shared,workingDirectory:join(root,'cache'),dispatch,heartbeatMs:100,pollMs:30,expiryMs:10000}}));
    await configure(false);
    git(project,'init','-q');git(project,'config','user.name','Test');git(project,'config','user.email','test@example.invalid');git(project,'config','commit.gpgsign','false');git(project,'config','core.autocrlf','false');
    async function commit(command:string){
        await writeFile(join(marker,'laoban.yaml'),JSON.stringify({name:'check-project',scripts:{check:{description:'check',script:'global:'+command}}}));
        git(project,'add','.');git(project,'commit','-qm',command);return git(project,'rev-parse','HEAD');
    }
    const first=await commit('echo worker-marker');
    const child=spawn(process.execPath,['--conditions=development','--require',require.resolve('ts-node/register/transpile-only'),join(__dirname,'../src/index.ts'),'admin','worker','start','--directory',project,'--name','checker'],{stdio:['ignore','pipe','pipe']});
    let stderr='';child.stderr?.on('data',d=>stderr+=String(d));child.stdout?.resume();
    t.after(async()=>{
        if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill('SIGKILL');await exited;}
        await rm(root,{recursive:true,force:true});
    });
    const store=await nativeWorkerServices.workerStore(shared);
    let workerId='';
    const end=Date.now()+20000;
    while(!workerId){
        if(child.exitCode!==null||Date.now()>end)throw Error(stderr||'Worker did not start');
        workerId=(await store.workers()).find(w=>w.heartbeat.execution)?.registration.id??'';
        if(!workerId)await delay(30);
    }
    const defaultLocal=await runCli(project,['check','--all']);
    assert.equal(defaultLocal.status,0,defaultLocal.stderr);assert.doesNotMatch(defaultLocal.stdout,/Offered check/);
    assert.equal((await readdir(join(shared,'jcl'))).length,0);
    const conflict=await runCli(project,['check','--local','--worker']);
    assert.equal(conflict.status,1);assert.match(conflict.stderr,/Choose --local or --worker/);
    const received=await runCli(project,['check','--all','--verbose','--worker']);
    assert.equal(received.status,0,received.stdout+'\n'+received.stderr);
    assert.match(received.stdout,/worker-marker/);assert.match(received.stdout,/Worker check passed/);
    const jobs=await readdir(join(shared,'jcl'));assert.equal(jobs.length,1);
    assert.deepEqual((await store.state(jobs[0]!)).result,{status:'succeeded',revision:first});
    const session=JSON.parse(await readFile(join(shared,'jcl',jobs[0]!,'jcl.json'),'utf8')).check.session;
    await configure(true);
    assert.match(await readFile(join(marker,'sessions',session,'invocations','001-check','result.json'),'utf8'),/"succeeded": true/);
    const local=await runCli(project,['check','--local','--all']);
    assert.equal(local.status,0,local.stderr);assert.doesNotMatch(local.stdout,/Offered check/);
    assert.equal((await readdir(join(shared,'jcl'))).length,1);
    await writeFile(join(project,'dirty.txt'),'uncommitted');
    const forcedDirty=await runCli(project,['check','--worker','--all']);
    assert.equal(forcedDirty.status,1);assert.match(forcedDirty.stderr,/clean committed Git source/);
    assert.equal((await readdir(join(shared,'jcl'))).length,1);
    const dirty=await runCli(project,['check','--all']);assert.equal(dirty.status,0,dirty.stderr);
    assert.match(dirty.stdout,/running check locally/);await rm(join(project,'dirty.txt'));
    const second=await commit('node -e "process.exit(7)"');
    const failed=await runCli(project,['check','--all']);
    assert.equal(failed.status,1,failed.stdout+'\n'+failed.stderr);
    assert.match(failed.stdout,/Failure report:/);
    const allJobs=(await readdir(join(shared,'jcl'))).sort();
    assert.equal(allJobs.length,2);
    assert.deepEqual((await store.state(allJobs[1]!)).result,{status:'failed',reason:'Worker check exited 1',revision:second});
    // A delivery changes the failing command back to a passing check. Advance
    // developer HEAD after integration but before verification is dispatched.
    const incoming=join(root,'incoming');await mkdir(incoming);
    await writeFile(join(marker,'config.yaml'),JSON.stringify({localWorkers:1,patches:{directory:incoming},
        workers:{directory:shared,workingDirectory:join(root,'cache'),dispatch:true,heartbeatMs:100,pollMs:30,expiryMs:10000}}));
    const configFile=join(marker,'laoban.yaml');
    await writeFile(configFile,JSON.stringify({name:'check-project',scripts:{check:{description:'check',script:'global:echo delivered-marker'}}}));
    const patch=git(project,'diff','--binary','--full-index')+'\n';
    git(project,'restore','--', '.laoban/laoban.yaml');
    const bytes=(s:string)=>new TextEncoder().encode(s),modifiedAt=new Date();
    const zip=await encodeArchive([
        {path:'change.yaml',bytes:bytes(JSON.stringify({version:1,project:'check-project',baseRevision:second,
            thread:{id:'worker-test',title:'Worker test'},change:{id:'remote-check',attempt:1}})),modifiedAt},
        {path:'change.patch',bytes:bytes(patch),modifiedAt},
        {path:'commit.txt',bytes:bytes('Test remote check\n'),modifiedAt}
    ]);
    await writeFile(join(incoming,'delivery.zip'),zip);
    const access=nativeDeliveryAccess(gitProjectRoot);
    let integrated='';
    const delivery=await runCli(project,['patch','receive'],{patchAccess:{...access,recordCheck:async(directory,revision,state)=>{
        await access.recordCheck(directory,revision,state);
        if(state==='pending'&&!integrated){
            integrated=revision;
            await writeFile(configFile,JSON.stringify({name:'check-project',scripts:{check:{description:'check',script:'global:node -e "process.exit(9)"'}}}));
            git(project,'add','.laoban/laoban.yaml');git(project,'commit','-qm','newer developer change');
        }
    }}});
    assert.equal(delivery.status,0,delivery.stdout+'\n'+delivery.stderr);
    // The current ordinary check defaults to compact output. Its complete
    // command output is retained in the initiating delivery session.
    assert.match(delivery.stdout,/Worker check passed/);
    const deliverySession=(await readdir(join(marker,'sessions'))).find(id=>id.endsWith('-patch-receive'));
    assert.ok(deliverySession);
    const sessionRoot=join(marker,'sessions',deliverySession);
    const logs=(await readdir(sessionRoot,{recursive:true})).filter(name=>name.endsWith('.log'));
    assert.ok((await Promise.all(logs.map(name=>readFile(join(sessionRoot,name),'utf8')))).some(log=>log.includes('delivered-marker')));
    assert.ok(integrated);assert.notEqual(git(project,'rev-parse','HEAD'),integrated);
    assert.equal(JSON.parse(await readFile(join(project,'.git','laoban-check-'+integrated+'.json'),'utf8')).state,'passed');
    const finalJobs=(await readdir(join(shared,'jcl'))).sort();
    assert.deepEqual((await store.state(finalJobs.at(-1)!)).result,{status:'succeeded',revision:integrated});
    await writeFile(join(marker,'config.yaml'),JSON.stringify({localWorkers:1}));
    const unavailable=await runCli(project,['check','--worker']);
    assert.equal(unavailable.status,1);assert.match(unavailable.stderr,/Configure workers.directory/);
    const stopped=once(child,'exit');await store.requestStop(workerId);assert.equal((await stopped)[0],0);
});
