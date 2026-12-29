import {isErrors} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {dispatch} from '@laoban/execution';
import type {ExecutionResult,OutputSink} from '@laoban/execution';
import {commandFailed,occurrence} from '@laoban/script-runner';
import type {ReadyCandidate} from '@laoban/script-runner';
import {observeExecution,sessionEnvironment} from '@laoban/session';
import type {InstanceRecorder,InstanceRequest,ObservationStore,OperationProfile,RecordedInstance,Session,StatusRecord} from '@laoban/session';
import type {ExecutionContext} from '@laoban/observability';
import type {ScriptCommandServices} from './index';
import type {observationTargets} from './observation-identity';
import type {FailureEvidence} from './failure-report';
import {prepareReports,collectReports} from './script-results';

type Targets=ReturnType<typeof observationTargets>;
type ExecutionServices=Pick<ScriptCommandServices,'cleanup'|'executors'|'profileGitProcesses'|'error'>;

interface CommandExecution {
    readonly context:ExecutionContext;
    readonly services:ExecutionServices;
    readonly history:ObservationStore;
    readonly session:Session;
    readonly canonicalRoot:string;
    readonly verbose:boolean|undefined;
}

interface CommandRecording extends CommandExecution {
    readonly recorder:InstanceRecorder;
    readonly capture:FailureEvidence|undefined;
    readonly failedPackages:Set<string>;
}

const observesCommand=(candidate:ReadyCandidate):boolean=>
    candidate.action.status||!!candidate.action.results?.some(r=>'source' in r);

const executionIdentity=(candidate:ReadyCandidate,identity:Targets['identity'])=>
    candidate.target.scope==='workspace'?{...identity,workspaceStep:occurrence(candidate)}:identity;

/** Wrap only the producer, not the report diagnostics, in the bounded tail. */
function commandTail(enabled:boolean){
    const decoder=enabled?new TextDecoder():undefined;
    let tail='';
    return {
        sink:(sink:OutputSink):OutputSink=>decoder?async chunk=>{
            tail=(tail+decoder.decode(chunk.content,{stream:true})).slice(-2400);
            await sink(chunk);
        }:sink,
        finish:()=>tail+(decoder?.decode()??'')
    };
}

function profiledDispatch(run:CommandExecution,candidate:ReadyCandidate,instance:string,sink:OutputSink){
    const {context,services,session,canonicalRoot,verbose}=run;
    const gitProfile=context.profiling('git');
    let operations:OperationProfile|undefined;
    const execute=(env:Readonly<Record<string,string>>={})=>dispatch(services.executors,candidate.action.executor,
        {...candidate.action,env:{...sessionEnvironment(session,canonicalRoot,instance,verbose),...env}},sink);
    const profiled=()=>gitProfile.enabled&&services.profileGitProcesses?services.profileGitProcesses(execute,profile=>{
        operations=profile;
        for(const [name,samples] of Object.entries(profile.samples))for(const ns of samples)gitProfile.report(name,ns);
        if(profile.incomplete)services.error('Git process profile incomplete ('+profile.incomplete+' trace issue(s))\n');
    }):execute();
    return {execute:profiled,operations:()=>operations};
}

async function executeAndCollect(run:CommandExecution,candidate:ReadyCandidate,targets:Targets,sink:OutputSink,
    tail:ReturnType<typeof commandTail>,evidence:string[],onStatus:(status:StatusRecord)=>void,onIncomplete:((message:string)=>void)|undefined){
    const {services,context,history}=run;
    const prepared=await prepareReports(services.cleanup,targets.reports);
    if(isErrors(prepared))return prepared;
    const producer=profiledDispatch(run,candidate,targets.identity.instance,tail.sink(sink));
    const observed=await observeExecution(history,context.clock,observesCommand(candidate),executionIdentity(candidate,targets.identity),
        producer.execute,targets.ownerDirectory,producer.operations);
    evidence.push(...observed.evidence,...await collectReports(services.cleanup,history,context.clock,targets.reports,
        observed.command,sink,onStatus,onIncomplete));
    return observed.command;
}

const failureMessages=(command:ErrorsOr<ExecutionResult>):readonly string[]=>
    isErrors(command)?command.errors:['Exit code '+(command.value.kind==='exited'?command.value.code:'unknown')];

/** The recorder owns mandatory log admission and lifecycle. Capture only
 * actual report observations and keep diagnostic failures separate from the
 * dispatch outcome used by the scheduler. */
export async function runCommandInstance(run:CommandRecording,candidate:ReadyCandidate,targets:Targets,request:InstanceRequest,
    describe:()=>string):Promise<RecordedInstance>{
    const {capture,recorder,session,failedPackages}=run;
    const observations:string[]=[],tail=commandTail(!!capture);
    let structured=false;
    const onStatus=(status:StatusRecord)=>{
        if(!status.succeeded&&status.attribution?.module)failedPackages.add(status.attribution.module);
        if(capture){capture.status(status);if(!status.succeeded)structured ||= status.errors.length>0;}
    };
    const result=await recorder.run(session,request,sink=>executeAndCollect(run,candidate,targets,sink,tail,observations,
        onStatus,capture?message=>capture.incomplete(message):undefined));
    if(capture&&commandFailed(result.command)){
        const {identity}=targets;
        capture.command(candidate.id,identity.logPath,describe(),failureMessages(result.command),structured?'':tail.finish(),
            identity.attribution.module,structured,identity.script,identity.directory);
    }
    return {command:result.command,evidence:[...result.evidence,...observations]};
}
