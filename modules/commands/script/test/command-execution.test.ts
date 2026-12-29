import {test} from 'node:test';
import assert from 'node:assert/strict';
import {posix,win32} from 'node:path';
import {errors,value,valueOrThrow} from '@laoban/errors';
import {createExecutorRegistry} from '@laoban/execution';
import type {Executor,ExecutionResult} from '@laoban/execution';
import {defaultExecutionContext} from '@laoban/observability';
import {createInstanceRecorder,sessionEnvironment} from '@laoban/session';
import type {Session,InstanceLogStore,InstanceRequest,ObservationStore,StatusRecord,ProfileRecord} from '@laoban/session';
import type {ReadyCandidate} from '@laoban/script-runner';
import {occurrence} from '@laoban/script-runner';
import {runCommandInstance} from '../src/command-execution';
import {createFailureEvidence} from '../src/failure-report';
import type {ReportAccess,ReportTarget} from '../src/script-results';

const session:Session={id:'session',invocationId:'nested',rootCommand:'check',event:async()=>{}};
const identity={session:'session',instance:'nested-command',invocation:'check',script:'test',step:1,directory:'m',
    logPath:'command.log',attribution:{project:'p',module:'m',component:'cli'}};
const candidate:ReadyCandidate={id:'cmd',group:1,rootScript:'check',path:[{script:'test',step:1}],step:1,
    target:{scope:'module',module:'m'},members:['m'],singleton:false,linksOrder:false,
    action:{kind:'ready',executor:'shell',command:'test',directory:'/project/m',stopOnError:true,status:true}};
const request:InstanceRequest={id:identity.instance,path:identity.logPath,directory:candidate.action.directory,exclusive:false,quiet:true};
const report:ReportTarget={directory:'/project/m',ownerDirectory:'m',archiveRoot:'/project',
    identity:{...identity,instance:'report'},definition:{scope:'module',file:'result.json',extractor:'jq',extract:'{status: .ok, errors: .errors}'}};
const bytes=(text:string)=>new TextEncoder().encode(text);

function fixture(executor:Executor){
    const events:string[]=[],output:Uint8Array[]=[],status:StatusRecord[]=[],profiles:ProfileRecord[]=[],messages:string[]=[];
    const files=new Map<string,string>(),capture=createFailureEvidence('check'),failedPackages=new Set<string>();
    const access:ReportAccess={paths:{...posix,windowsIsAbsolute:win32.isAbsolute},
        inspect:async p=>files.has(p)?'file':['/project','/project/m'].includes(p)?'directory':undefined,
        list:async()=>[],mkdir:async()=>{},remove:async p=>{events.push('remove');files.delete(p);},
        copy:async()=>{throw Error('Unexpected archive');},read:async()=>{throw Error('Unexpected read');},
        readText:async p=>{events.push('read report');return files.get(p)!;}};
    const history:ObservationStore={appendStatus:async r=>{events.push('status:'+r.instance);status.push(r);},
        appendProfile:async r=>{events.push('profile:'+r.instance);profiles.push(r);}};
    const logs:InstanceLogStore={acquire:async()=>{events.push('acquire');return {
        write:chunk=>{output.push(chunk);},close:async()=>{events.push('close');},replay:async()=>{events.push('replay');}
    };},project:async()=>{events.push('project');}};
    const services={cleanup:access,executors:valueOrThrow(createExecutorRegistry(posix,new Map([['shell',async(req,sink)=>{
        events.push('dispatch');return executor(req,sink);
    }]]))),error:(s:string)=>{messages.push(s);}};
    let tick=0;
    const context={...defaultExecutionContext(()=>{}),clock:{monotonicNanoseconds:()=>++tick*10,currentTime:()=>new Date(0)}};
    const run={services,context,history,session,canonicalRoot:'/project',verbose:false,capture,failedPackages,recorder:createInstanceRecorder(logs)};
    return {run,events,output,status,profiles,messages,files,capture,failedPackages,logs};
}

test('mandatory log acquisition and report preflight prevent dispatch and observations',async()=>{
    const f=fixture(async()=>{throw Error('unexpected dispatch');});
    const blocked=createInstanceRecorder({...f.logs,acquire:async()=>{throw Error('unavailable');}});
    const result=await runCommandInstance({...f.run,recorder:blocked},candidate,{identity,reports:[report],ownerDirectory:'m'},request,()=> 'test');
    assert.match(result.evidence.join(' '),/Acquire instance log/);
    assert.deepEqual(result.command,errors('Command not executed: mandatory instance log unavailable'));
    assert.deepEqual(f.events,[]);
    const invalid={...report,definition:{...report.definition,file:'../outside.json'}};
    const refused=await runCommandInstance(f.run,candidate,{identity,reports:[invalid],ownerDirectory:'m'},request,()=> 'test');
    assert.ok('errors' in refused.command);
    assert.deepEqual(f.events,['acquire','close','project']);
    assert.equal(f.capture.commandCount,2);
});

test('producer runs after clean, before command and report observations; structured failure suppresses producer tail',async()=>{
    const f=fixture(async(req,sink)=>{
        assert.deepEqual(req.env,sessionEnvironment(session,'/project',identity.instance,false));
        f.files.set('/project/m/result.json','{"ok":false,"errors":["structured cause"]}');
        await sink({channel:'stderr',content:bytes('native failure')});
        return value<ExecutionResult>({kind:'exited',code:7});
    });
    f.files.set('/project/m/result.json','old');
    const cleaned={...report,definition:{...report.definition,clean:{file:'result.json'}}};
    const result=await runCommandInstance(f.run,candidate,{identity,reports:[cleaned],ownerDirectory:'m'},request,()=> 'test');
    assert.deepEqual(result.command,value({kind:'exited',code:7}));
    assert.deepEqual(f.events,['acquire','remove','dispatch','status:nested-command','profile:nested-command','read report','status:report','close','project']);
    assert.deepEqual([...f.failedPackages],['m']);
    assert.equal(f.capture.commands[0]?.structured,true);
    assert.equal(f.capture.commands[0]?.tail,'');
    assert.deepEqual(f.capture.commands[0]?.errors,['Exit code 7']);
    assert.equal(f.capture.failures.length,1);
});

test('missing report is distinct from native failure and split UTF-8 producer output survives tail capture',async()=>{
    const f=fixture(async(_req,sink)=>{
        const text=bytes('x'.repeat(2500)+' failure €');
        await sink({channel:'stdout',content:text.subarray(0,text.length-1)});
        await sink({channel:'stderr',content:text.subarray(text.length-1)});
        return errors('dispatch failed');
    });
    const result=await runCommandInstance(f.run,candidate,{identity,reports:[report],ownerDirectory:'m'},request,()=> 'test');
    assert.deepEqual(result.command,errors('dispatch failed'));
    assert.deepEqual(result.evidence,[]);
    assert.match(f.capture.commands[0]!.tail,/failure €$/);
    assert.equal(f.capture.commands[0]?.tail.length,1600);
    assert.match(f.capture.missing[0]!,/report missing/);
});

test('workspace execution source opts in to status; Git profiling supplies env and operation samples',async()=>{
    const f=fixture(async(req)=>{assert.equal(req.env?.TRACE,'yes');return value<ExecutionResult>({kind:'completed'});});
    const c:ReadyCandidate={...candidate,target:{scope:'workspace',module:null},action:{...candidate.action,status:false,results:[{scope:'workspace',source:'execution'}]}};
    const samples:unknown[]=[];
    const context={...f.run.context,profiling:()=>({enabled:true as const,report:(name:string,ns:number)=>{samples.push([name,ns]);}})};
    const profile={samples:{git:[1,2]},incomplete:1};
    const services={...f.run.services,profileGitProcesses:async<T>(work:(env:Readonly<Record<string,string>>)=>Promise<T>,record:(p:import('@laoban/session').OperationProfile)=>void)=>{
        const result=await work({TRACE:'yes'});record(profile);return result;
    }};
    const result=await runCommandInstance({...f.run,context,services},c,{identity,reports:[],ownerDirectory:'m'},request,()=> 'test');
    assert.deepEqual(result.command,value({kind:'completed'}));
    assert.equal(f.status[0]?.workspaceStep,occurrence(c));
    assert.deepEqual(f.profiles[0]?.operations,profile);
    assert.deepEqual(samples,[['git',1],['git',2]]);
    assert.deepEqual(f.messages,['Git process profile incomplete (1 trace issue(s))\n']);
});

test('disabled command observations and capture do not prevent execution; failed history is evidence not command failure',async()=>{
    const f=fixture(async()=>value<ExecutionResult>({kind:'completed'}));
    const c={...candidate,action:{...candidate.action,status:false}};
    const run={...f.run,capture:undefined,history:{...f.run.history,appendStatus:async()=>{throw Error('status blocked');}}};
    const target={identity,reports:[],ownerDirectory:'m'};
    assert.deepEqual(await runCommandInstance(run,c,target,request,()=> 'test'),{command:value({kind:'completed'}),evidence:[]});
    const result=await runCommandInstance(run,candidate,target,request,()=> 'test');
    assert.deepEqual(result.command,value({kind:'completed'}));
    assert.match(result.evidence.join(' '),/Append status history.*status blocked/);
    assert.equal(f.profiles.length,1);
});

test('report-only failure remains observation evidence even without failure capture, after recorder evidence',async()=>{
    const f=fixture(async()=>value<ExecutionResult>({kind:'completed'}));
    f.files.set('/project/m/result.json','{"ok":false,"errors":["report-only cause"]}');
    const recorder=createInstanceRecorder({...f.logs,project:async()=>{throw Error('projection blocked');}});
    const result=await runCommandInstance({...f.run,recorder,capture:undefined},candidate,{identity,reports:[report],ownerDirectory:'m'},request,()=> 'test');
    assert.deepEqual(result.command,value({kind:'completed'}));
    assert.equal(result.evidence.length,2);
    assert.match(result.evidence[0]!,/Project directory log.*projection blocked/);
    assert.match(result.evidence[1]!,/report indicates failure despite successful command/);
    assert.deepEqual([...f.failedPackages],['m']);
    assert.equal(f.capture.commandCount,0);
});

test('unexpected dispatch exception closes the mandatory log without inventing completion evidence',async()=>{
    const f=fixture(async()=>{throw Error('producer threw');});
    await assert.rejects(runCommandInstance(f.run,candidate,{identity,reports:[report],ownerDirectory:'m'},request,()=> 'test'),/producer threw/);
    assert.deepEqual(f.events,['acquire','dispatch','close']);
    assert.equal(f.capture.commandCount,0);
    assert.deepEqual(f.status,[]);
    assert.deepEqual(f.profiles,[]);
});
