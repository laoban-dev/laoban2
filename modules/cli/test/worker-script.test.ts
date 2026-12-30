import {defaultPool} from '@laoban/node-manager';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,realpath} from 'node:fs/promises';
import {join,isAbsolute,normalize} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {nativeWorkerServices} from '../src/worker-command';
import {nativeScriptExecutor} from '../src/worker-dispatch';
import {invokeScript} from '@laoban/command-script';
import {runCli} from '../test-support/cli-fixture';
import {nativeDeliveryAccess,gitProjectRoot} from '@laoban/node-git';
import {encodeArchive} from '@laoban/zip-io';
import {testStages} from '../../../.laoban/tools/test-stage-profile';

const git=(root:string,...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true}).trim();
test('named scripts share worker dispatch, evidence, overrides and pinned delivery verification', {timeout:180000},async t=>{
    const stage=testStages();
    t.after(()=>stage());
    stage('fixture setup and initial commit');
    const root=await mkdtemp(join(tmpdir(),'laoban worker script ')),project=join(root,'project'),shared=join(root,'shared');
    const marker=join(project,'.laoban');
    await mkdir(marker,{recursive:true});
    await writeFile(join(project,'.gitignore'),'.laoban/config.yaml\n.laoban/sessions/\n.laoban/cache/\n.laoban/status/\n.laoban/profile/\n.log\n');
    await writeFile(join(project,'module.laoban.yaml'),JSON.stringify({name:'module'}));
    const configure=async(dispatch?:boolean)=>writeFile(join(marker,'config.yaml'),JSON.stringify({localWorkers:1,workers:{
        directory:shared,workingDirectory:join(root,'cache'),dispatch,heartbeatMs:100,pollMs:30,expiryMs:10000}}));
    await configure(false);
    git(project,'init','-q');git(project,'config','user.name','Test');git(project,'config','user.email','test@example.invalid');git(project,'config','commit.gpgsign','false');git(project,'config','core.autocrlf','false');
    async function commit(command:string){
        await writeFile(join(marker,'laoban.yaml'),JSON.stringify({name:'check-project',scripts:{check:{description:'check',requiresInit:true,script:'global:'+command},
            initEnvironment:{description:'initialise environment',script:'global:echo environment-init-marker'},
            pwd:{description:'Show the working directory of each module',script:'file:pwd'},
            admin:{description:'custom named script',requiresInit:true,script:'global:echo custom-${args0}'},
            compile:{description:'compile',script:'global:echo compile-marker'},test:{description:'test',script:'global:echo test-marker'},
            mutate:{description:'change worker checkout',script:`global:node -e "require('node:fs').appendFileSync('module.laoban.yaml',' ')"`},
            customFailure:{description:'fail ordinary script',script:'global:node -e "process.exit(7)"'}}}));
        git(project,'add','.');git(project,'commit','-qm',command);return git(project,'rev-parse','HEAD');
    }
    const first=await commit('echo worker-marker');
    stage('worker startup and readiness');
    const child=spawn(process.execPath,['--conditions=development','--require',require.resolve('ts-node/register/transpile-only'),join(__dirname,'../test-support/worker-entry.ts'),'admin','worker','start','--directory',project,'--name','checker'],{stdio:['ignore','pipe','pipe']});
    let stderr='';child.stderr?.on('data',d=>stderr+=String(d));child.stdout?.resume();
    t.after(async()=>{
        stage('fixture cleanup');
        try{
            if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill('SIGKILL');await exited;}
            await rm(root,{recursive:true,force:true});
        }finally{stage();}
    });
    const store=await nativeWorkerServices.workerStore(shared);
    let workerId='';
    const end=Date.now()+20000;
    while(!workerId){
        if(child.exitCode!==null||Date.now()>end)throw Error(stderr||'Worker did not start');
        workerId=(await store.workers()).find(w=>w.heartbeat.execution)?.registration.id??'';
        if(!workerId)await delay(30);
    }
    stage('default local check');
    const defaultLocal=await runCli(project,['check','--all']);
    assert.equal(defaultLocal.status,0,defaultLocal.stderr);assert.doesNotMatch(defaultLocal.stdout,/Offered check/);
    assert.equal((await readdir(join(shared,'jcl'))).length,0);
    stage('reject conflicting dispatch options');
    const conflict=await runCli(project,['check','--local','--worker']);
    assert.equal(conflict.status,1);assert.match(conflict.stderr,/Choose --local or --worker/);
    stage('first forced worker check and evidence');
    const received=await runCli(project,['check','--all','--verbose','--worker']);
    assert.equal(received.status,0,received.stdout+'\n'+received.stderr);
    assert.match(received.stdout,/worker-marker/);assert.equal(received.stdout.match(/environment-init-marker/g)?.length,1);assert.match(received.stdout,/Worker check passed/);
    const jobs=await readdir(join(shared,'jcl'));assert.equal(jobs.length,1);
    assert.deepEqual((await store.state(jobs[0]!)).result,{status:'succeeded',revision:first});
    const session=JSON.parse(await readFile(join(shared,'jcl',jobs[0]!,'jcl.json'),'utf8')).script.session;
    stage('enable dispatch and verify initiating session');
    await configure(true);
    assert.match(await readFile(join(marker,'sessions',session,'invocations','001-check','result.json'),'utf8'),/"succeeded": true/);
    stage('explicit local override');
    const local=await runCli(project,['check','--local','--all']);
    assert.equal(local.status,0,local.stderr);assert.doesNotMatch(local.stdout,/Offered check/);
    assert.equal((await readdir(join(shared,'jcl'))).length,1);
    stage('dirty tree forced dispatch rejection');
    await writeFile(join(project,'dirty.txt'),'uncommitted');
    const forcedDirty=await runCli(project,['check','--worker','--all']);
    assert.equal(forcedDirty.status,1);assert.match(forcedDirty.stderr,/clean committed Git source/);
    assert.equal((await readdir(join(shared,'jcl'))).length,1);
    stage('dirty tree local fallback');
    const dirty=await runCli(project,['check','--all']);assert.equal(dirty.status,0,dirty.stderr);
    assert.match(dirty.stdout,/running check locally/);await rm(join(project,'dirty.txt'));
    // Explicit script namespace prevents a configured name colliding with an
    // administrative command on the worker. Template args are preserved.
    stage('custom worker script and evidence');
    await configure(false);
    const custom=await runCli(project,['script','admin','--worker','--all','--','hello world']);
    assert.equal(custom.status,0,custom.stdout+'\n'+custom.stderr);
    assert.match(custom.stdout,/custom-hello world/);assert.match(custom.stdout,/environment-init-marker/);
    assert.match(custom.stdout,/Worker admin passed/);
    const customJobs=(await readdir(join(shared,'jcl'))).sort();
    const customJcl=JSON.parse(await readFile(join(shared,'jcl',customJobs.at(-1)!,'jcl.json'),'utf8'));
    assert.equal(customJcl.script.name,'admin');
    assert.deepEqual(customJcl.args,['admin','--all','--','hello world']);
    assert.deepEqual((await store.state(customJobs.at(-1)!)).result,{status:'succeeded',revision:first});
    stage('custom local script');
    await configure(true);
    const customLocal=await runCli(project,['script','admin','--local','--verbose','--','local']);
    assert.equal(customLocal.status,0,customLocal.stderr);assert.doesNotMatch(customLocal.stdout,/Offered admin/);assert.match(customLocal.stdout,/environment-init-marker/);
    for(const name of ['compile','test']){
        stage('automatic worker '+name);
        const remote=await runCli(project,[name,'--all','--verbose']);
        assert.equal(remote.status,0,remote.stdout+'\n'+remote.stderr);
        assert.match(remote.stdout,new RegExp('Worker '+name+' passed'));
    }
    stage('reject remote planning and non-script commands');
    const planning=await runCli(project,['compile','--worker','--dry-run']);
    assert.equal(planning.status,1);assert.match(planning.stderr,/ordinary committed-source named script/);
    const adHoc=await runCli(project,['run','echo hello','--worker']);
    assert.equal(adHoc.status,1);assert.match(adHoc.stderr,/named script/);
    const admin=await runCli(project,['admin','modules','--worker']);
    assert.notEqual(admin.status,0);
    assert.equal((await readdir(join(shared,'jcl'))).length,4);
    stage('commit failing check');
    const second=await commit('node -e "process.exit(7)"');
    stage('remote failing check and evidence');
    const failed=await runCli(project,['check','--all']);
    assert.equal(failed.status,1,failed.stdout+'\n'+failed.stderr);
    assert.match(failed.stdout,/Failure report:/);
    const allJobs=(await readdir(join(shared,'jcl'))).sort();
    assert.equal(allJobs.length,5);
    assert.deepEqual((await store.state(allJobs.at(-1)!)).result,{status:'failed',reason:'Worker check exited 1',revision:second});
    // A delivery changes the failing command back to a passing check. Advance
    // developer HEAD after integration but before verification is dispatched.
    stage('prepare delivery archive');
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
    stage('receive and pinned remote verification');
    const delivery=await runCli(project,['patch','receive'],{patchAccess:{...access,tag:async(directory,thread,revision)=>{
        await access.tag(directory,thread,revision);
        if(thread==='worker-test'&&!integrated){
            integrated=revision;
            await writeFile(configFile,JSON.stringify({name:'check-project',scripts:{check:{description:'check',script:'global:node -e "process.exit(9)"'}}}));
            git(project,'add','.laoban/laoban.yaml');git(project,'commit','-qm','newer developer change');
        }
    }}});
    assert.equal(delivery.status,0,delivery.stdout+'\n'+delivery.stderr);
    // The current ordinary check defaults to compact output. Its complete
    // command output is retained in the initiating delivery session.
    assert.match(delivery.stdout,/Worker check passed/);
    assert.match(delivery.stdout,/Worker test — #\d+ — Waiting for worker .*last heartbeat/);
    const deliverySession=(await readdir(join(marker,'sessions'))).find(id=>id.endsWith('-patch-receive'));
    assert.ok(deliverySession);
    const sessionRoot=join(marker,'sessions',deliverySession);
    const logs=(await readdir(sessionRoot,{recursive:true})).filter(name=>name.endsWith('.log'));
    assert.ok((await Promise.all(logs.map(name=>readFile(join(sessionRoot,name),'utf8')))).some(log=>log.includes('delivered-marker')));
    assert.ok(integrated);assert.notEqual(git(project,'rev-parse','HEAD'),integrated);
    const result=JSON.parse(await readFile(join(sessionRoot,'result.json'),'utf8'));
    assert.equal(result.completionMetadata.delivery.check,true);
    assert.equal(result.completionMetadata.delivery.workerRevision,integrated);
    assert.equal(result.completionMetadata.delivery.headMoved,false);
    const finalJobs=(await readdir(join(shared,'jcl'))).sort();
    assert.deepEqual((await store.state(finalJobs.at(-1)!)).result,{status:'succeeded',revision:integrated});
    const deliveredJcl=JSON.parse(await readFile(join(shared,'jcl',finalJobs.at(-1)!,'jcl.json'),'utf8'));
    assert.match(deliveredJcl.script.deliveryLabel,/^Worker test — #\d+$/);
    // Generic scripts may change their own checkout; changes are not copied
    // back, and success must not be confused with unchanged-source proof.
    stage('commit final check');
    const third=await commit('echo final-check');
    stage('worker mutation and revision evidence');
    const mutation=await runCli(project,['mutate']);
    assert.equal(mutation.status,0,mutation.stdout+'\n'+mutation.stderr);
    assert.match(mutation.stdout,/source changed or revision evidence unavailable/);
    assert.equal(git(project,'status','--porcelain'),'');
    const mutationJobs=(await readdir(join(shared,'jcl'))).sort();
    assert.deepEqual((await store.state(mutationJobs.at(-1)!)).result,{status:'succeeded'});
    stage('worker custom failure');
    const customFailure=await runCli(project,['customFailure']);
    assert.equal(customFailure.status,1,customFailure.stdout+'\n'+customFailure.stderr);
    const failureJobs=(await readdir(join(shared,'jcl'))).sort();
    assert.deepEqual((await store.state(failureJobs.at(-1)!)).result,{status:'failed',reason:'Worker customFailure exited 1',revision:third});
    // Use the default communication path in the fixture, without touching a
    // developer's actual home. Both explicit and default dispatch use it.
    stage('default-path fixture and local dispatch');
    await rm(join(marker,'config.yaml'));
    let resolutions=0;
    const unfinishedPool=join(root,'unfinished-pool');
    await mkdir(unfinishedPool);
    const scriptExecutor=nativeScriptExecutor({...nativeWorkerServices,defaultWorkers:1,discoverPool:()=>defaultPool(unfinishedPool),
        workerCommunicationDirectory:(workspace,directory)=>{
            assert.equal(normalize(workspace),normalize(project));assert.equal(directory,undefined);resolutions++;return shared;
        }
    },invokeScript);
    const ordinary=await runCli(project,['check','--all'],{scriptExecutor});
    assert.equal(ordinary.status,0,ordinary.stderr);assert.equal(resolutions,0);
    stage('default-path forced dispatch');
    const forced=await runCli(project,['check','--worker','--all'],{scriptExecutor});
    assert.equal(forced.status,0,forced.stdout+'\n'+forced.stderr);assert.match(forced.stdout,/Worker check passed/);
    assert.equal(resolutions,1);
    stage('default-path automatic dispatch');
    await writeFile(join(marker,'config.yaml'),JSON.stringify({localWorkers:1,workers:{dispatch:true}}));
    const automatic=await runCli(project,['check','--all'],{scriptExecutor});
    assert.equal(automatic.status,0,automatic.stdout+'\n'+automatic.stderr);assert.match(automatic.stdout,/Worker check passed/);
    assert.equal(resolutions,2);
    stage('local pwd');
    const localPwd=await runCli(project,['pwd','--local','--all'],{scriptExecutor});
    assert.equal(localPwd.status,0,localPwd.stderr);
    assert.equal(await realpath(localPwd.stdout.trim()),await realpath(project));
    stage('remote pwd and private checkout evidence');
    const remotePwd=await runCli(project,['pwd','--worker','--all'],{scriptExecutor});
    assert.equal(remotePwd.status,0,remotePwd.stdout+'\n'+remotePwd.stderr);
    assert.doesNotMatch(remotePwd.stdout,/environment-init-marker/);
    assert.match(remotePwd.stdout,/Worker pwd passed/);
    const workerDirectory=remotePwd.stdout.split(/\r?\n/).find(line=>isAbsolute(line));
    assert.ok(workerDirectory,'Worker must print its private checkout directory');
    assert.notEqual(await realpath(workerDirectory),await realpath(project));
    assert.equal(JSON.parse(await readFile(join(workerDirectory,'module.laoban.yaml'),'utf8')).name,'module');
    const pwdJobs=(await readdir(join(shared,'jcl'))).sort();
    assert.deepEqual((await store.state(pwdJobs.at(-1)!)).result,{status:'succeeded',revision:third});
    // A second project has a different checkout, script and runtime context.
    // The same long-lived worker must not retain any of the previous job's
    // workspace, output or session identity.
    stage('second project on the same worker');
    const other=join(root,'second project'),otherMarker=join(other,'.laoban');
    await mkdir(otherMarker,{recursive:true});
    await writeFile(join(other,'.gitignore'),await readFile(join(project,'.gitignore')));
    await writeFile(join(other,'module.laoban.yaml'),JSON.stringify({name:'other-module'}));
    await writeFile(join(otherMarker,'laoban.yaml'),JSON.stringify({name:'second-project',scripts:{
        pwd:{description:'other project',script:'file:pwd'},
        session:{description:'observe nested command environment',script:'global:node -p "process.env.LAOBAN_SESSION"'}
    }}));
    await writeFile(join(otherMarker,'config.yaml'),JSON.stringify({workers:{directory:shared,dispatch:true}}));
    git(other,'init','-q');git(other,'config','user.name','Test');git(other,'config','user.email','test@example.invalid');
    git(other,'config','commit.gpgsign','false');git(other,'config','core.autocrlf','false');
    git(other,'add','.');git(other,'commit','-qm','other project');
    const otherPwd=await runCli(other,['pwd','--all']);
    assert.equal(otherPwd.status,0,otherPwd.stdout+'\n'+otherPwd.stderr);
    assert.ok(!otherPwd.stdout.includes(workerDirectory));
    const otherSession=await runCli(other,['script','session','--all']);
    assert.equal(otherSession.status,0,otherSession.stdout+'\n'+otherSession.stderr);
    const otherJobs=(await readdir(join(shared,'jcl'))).sort();
    const otherJob=JSON.parse(await readFile(join(shared,'jcl',otherJobs.at(-1)!,'jcl.json'),'utf8'));
    assert.equal(otherJob.project,'second-project');
    assert.ok(otherSession.stdout.split(/\r?\n/).includes(otherJob.script.session));
    assert.deepEqual((await store.state(otherJobs.at(-1)!)).result,{status:'succeeded',revision:git(other,'rev-parse','HEAD')});
    stage('graceful worker stop');
    const stopped=once(child,'exit');await store.requestStop(workerId);assert.equal((await stopped)[0],0);
    stage();
});

test('script registration delegates every entry point to the injected whole-script executor',async()=>{
    const calls:unknown[]=[];
    const scriptExecutor:import('@laoban/command-script').ScriptExecutor=async(_context,_services,request,args,options)=>{
        calls.push({request,args,worker:options.worker,local:options.local});
    };
    for(const args of [['check','--local'],['script','custom','--worker','--','two words'],['compile'],['run','echo hello']]){
        const result=await runCli(process.cwd(),args,{scriptExecutor});
        assert.equal(result.status,0,result.stderr);
    }
    assert.deepEqual(calls,[
        {request:{name:'check'},args:[],worker:undefined,local:true},
        {request:{name:'custom'},args:['two words'],worker:true,local:undefined},
        {request:{name:'compile'},args:[],worker:undefined,local:undefined},
        {request:{command:'echo hello'},args:[],worker:undefined,local:undefined}]);
});
