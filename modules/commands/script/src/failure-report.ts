import type {Session,StatusRecord} from '@laoban/session';
import type {RunResult} from '@laoban/script-runner';
import {isErrors} from '@laoban/errors';
import type {GitSnapshot} from '@laoban/module-discovery';

export interface CheckFailureContext {
    readonly delivery?:{filename:string;revision:string;subject:string;thread?:string;change?:string;attempt?:number};
    readonly onWorkerDispatch?:()=>void;
    readonly onWorkerRevision?:(sha:string)=>void;
    readonly onReport?:(path:string)=>void;
}
const limit=30;
const clean=(text:string,max=2000)=>text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').replace(/\r\n/g,'\n').trim().slice(0,max)+(text.length>max?' … [truncated]':'');
const bullet=(text:string)=>'- '+clean(text).replace(/\n/g,'\n  ');
const unique=(items:readonly string[])=>[...new Set(items)];
export const exceptionDetails=(error:unknown):string[]=>{
    if(error&&typeof error==='object'&&'errors' in error&&Array.isArray(error.errors))return error.errors.map(String);
    return [error instanceof Error?error.message:String(error)];
};
export type ValidationScript = 'check'|'compile'|'test';
export const isValidationScript=(name:string|undefined):name is ValidationScript=>name==='check'||name==='compile'||name==='test';
const scriptLabel=(script:ValidationScript)=>script.charAt(0).toUpperCase()+script.slice(1);
/** Invocation-local evidence, never a second observation store or a scan of previous sessions. */
export interface FailureEvidence {
    readonly script:ValidationScript;
    root?:string;
    project?:string;
    selection?:string;
    session?:Session;
    start?:GitSnapshot;
    blocked:number;
    summary?:string;
    readonly compilation:{reports:number;passed:number;failed:number;errors:number};
    readonly tests:{reports:number;total:number;passed:number;failed:number};
    readonly warnings:string[];
    warningCount:number;
    recording:readonly string[];
    readonly failures:string[];
    readonly commands:string[];
    readonly missing:string[];
    omitted:number;
    status(record:StatusRecord):void;
    incomplete(message:string):void;
    command(id:string,log:string,description:string,errors:readonly string[],tail:string):void;
}
export function createFailureEvidence(script:ValidationScript):FailureEvidence {
    const add=(list:string[],text:string)=>{
        if(list.length<limit)list.push(clean(text,2500));else evidence.omitted++;
    };
    const evidence:FailureEvidence={
        script,blocked:0,compilation:{reports:0,passed:0,failed:0,errors:0},tests:{reports:0,total:0,passed:0,failed:0},warnings:[],warningCount:0,recording:[],failures:[],commands:[],missing:[],omitted:0,
        status(record){
            const {tests,passed,failed,compileErrors}=record.metrics??{};
            if(record.script==='compile'&&record.attribution?.module&&compileErrors!==undefined){
                evidence.compilation.reports++;
                if(record.succeeded)evidence.compilation.passed++;else evidence.compilation.failed++;
                evidence.compilation.errors+=compileErrors;
            }
            if(record.script==='test'&&record.attribution?.module&&tests!==undefined&&passed!==undefined&&failed!==undefined){
                evidence.tests.reports++;
                evidence.tests.total+=tests;evidence.tests.passed+=passed;evidence.tests.failed+=failed;
            }
            for(const warning of record.warnings){
                evidence.warningCount++;
                if(evidence.warnings.length<5)evidence.warnings.push(clean(warning,300).replace(/\n/g,' '));
            }
            if(record.succeeded)return;
            const count=record.metrics?Object.entries(record.metrics).map(([key,value])=>key+'='+value).join(', '):'';
            add(evidence.failures,[record.attribution?.module??record.directory,record.script,'step '+record.step,
                count,...record.errors.slice(0,8),...(record.errors.length>8?['Additional failures omitted; see raw report/log.']:[])].filter(Boolean).join('\n'));
        },
        incomplete(message){add(evidence.missing,message);},
        command(id,log,description,errors,tail){
            add(evidence.commands,[id,description,...errors,'Session log: '+log,...(tail.trim()?['Output tail (unstructured):',clean(tail.slice(-1600),1600)]:[])].join('\n'));
        }
    };
    return evidence;
}
const git=(snapshot:GitSnapshot|undefined)=>snapshot?.kind==='repository'?(snapshot.commitSha??'(no commit)')+(snapshot.dirty?' [dirty]':''):'unavailable';
export function renderFailureReport(e:FailureEvidence,error:unknown,end:GitSnapshot,delivery?:CheckFailureContext['delivery']):string{
    const lines=['# Laoban '+e.script+' failure','','Session: '+e.session?.id,
        ...(e.project?['Project: '+e.project]:[]),...(e.selection?['Selection: '+e.selection]:[]),
        ...(e.session?.invocationId?['Invocation: '+e.session.invocationId]:[]),
        'Git at '+e.script+' start: '+git(e.start),'Git at report creation: '+git(end)];
    if(delivery)lines.push('Patch: '+delivery.filename,'Integrated revision: '+delivery.revision,'Commit: '+delivery.subject,
        ...(delivery.thread?['Thread: '+delivery.thread+' / '+delivery.change+' (attempt '+delivery.attempt+')']:[]));
    if(e.start?.kind==='repository'&&end.kind==='repository'&&e.start.commitSha!==end.commitSha||
        delivery&&end.kind==='repository'&&delivery.revision!==end.commitSha)
        lines.push('HEAD changed; this result does not establish the quality of a single revision.');
    lines.push('','The '+e.script+' failed. Diagnose with the evidence below'+(delivery?'; this does not establish that the delivered change caused the failure.':'.'));
    const section=(title:string,items:readonly string[])=>{
        if(items.length)lines.push('','## '+title,...unique(items).slice(0,limit).map(bullet));
    };
    section('Reported failures',e.failures);
    section('Failed commands',e.commands);
    section('Missing or incomplete evidence ('+(e.script==='compile'?'not compilation failures':'not test failures')+')',e.missing);
    section('Recording or reporting errors',e.recording);
    if(e.blocked)lines.push('',e.blocked+' command(s) blocked by failed prerequisites.');
    if(!e.commands.length&&!e.failures.length&&!e.recording.length)section(scriptLabel(e.script)+' error',exceptionDetails(error));
    if(e.omitted)lines.push('',e.omitted+' additional entries omitted.');
    lines.push('','Full evidence remains in this session. From the project directory'+(e.root?' ('+e.root+')':'')+', use laoban log --session '+e.session?.id+'.');
    const report=lines.join('\n')+'\n';
    return report.length<=24000?report:report.slice(0,24000)+'\n\n[Report truncated; consult full session evidence.]\n';
}

/** Compact console presentation, based only on this invocation. Counts refer
 * to commands, not inferred module outcomes. Compilation and test totals cover observed reports. */
export function renderValidationSummary(result:RunResult,e:FailureEvidence,firstScript:string|undefined):string {
    const failed=result.results.filter(r=>r.kind==='failed');
    const passed=result.results.filter(r=>r.kind==='success').length;
    const first=failed[0];
    const detail=first?.kind==='failed'?(isErrors(first.outcome)?first.outcome.errors[0]:'exit code '+(first.outcome.value.kind==='exited'?first.outcome.value.code:'unknown')):undefined;
    const summary=scriptLabel(e.script)+' '+(result.succeeded&&!e.recording.length?'PASSED':'FAILED')+': '+passed+' command(s) passed, '+failed.length+' failed, '+e.blocked+' blocked'
        +(e.recording.length?'; '+e.recording.length+' recording/reporting error(s)':'')+'.';
    const problem=detail??e.recording[0];
    return summary+(problem?' First '+(detail?'failed command'+(firstScript?' ('+firstScript+')':''):'reporting error')+': '+clean(problem,240).replace(/\n/g,' '):'');
}
export function renderValidationObservations(e:FailureEvidence):string {
    const lines:string[]=[];
    if(e.compilation.reports)lines.push('Observed compilation ('+e.compilation.reports+' report(s)): '+e.compilation.passed+' passed, '+e.compilation.failed+' failed, '+e.compilation.errors+' compiler error(s).');
    if(e.tests.reports)lines.push('Observed tests ('+e.tests.reports+' report(s)): '+e.tests.passed+' passed, '+e.tests.failed+' failed, '+e.tests.total+' total.');
    for(const warning of e.warnings)lines.push('Warning: '+warning);
    if(e.warningCount>e.warnings.length)lines.push((e.warningCount-e.warnings.length)+' additional warning(s); see session evidence.');
    return lines.length?lines.join('\n')+'\n':'';
}
