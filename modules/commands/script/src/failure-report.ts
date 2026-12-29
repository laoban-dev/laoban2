import type {Session,StatusRecord} from '@laoban/session';
import {validObservationLogPath,validObservationSession} from '@laoban/session';
import type {RunResult} from '@laoban/script-runner';
import {isErrors} from '@laoban/errors';
import type {GitSnapshot} from '@laoban/module-discovery';

import type {PublicationLifecycle,PublicationScript} from './publication-lifecycle';
import {isPublicationScript} from './publication-lifecycle';
export {isPublicationScript} from './publication-lifecycle';
import type {ScriptInvocationEvidence} from './index';
import {failureLogCommands} from '@laoban/command-support';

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
type DiagnosticScript=ValidationScript|PublicationScript;
const scriptLabel=(script:DiagnosticScript)=>script.charAt(0).toUpperCase()+script.slice(1);
interface FailedReport {
    readonly module:string|null;
    readonly target:string;
    readonly script:string;
    readonly step:number;
    readonly metrics:string;
    readonly errors:readonly string[];
}
interface FailedCommand {
    readonly id:string;
    readonly log:string;
    readonly description:string;
    readonly module:string|null;
    readonly script:string;
    readonly directory:string;
    readonly errors:readonly string[];
    readonly tail:string;
    readonly structured:boolean;
}
const diagnosticLines=(items:readonly string[])=>items.slice(0,8).map(line=>clean(line,1800))
    .concat(items.length>8?['Additional failures omitted; see raw report/log.']:[]);
const reportText=(r:FailedReport)=>[r.target,r.script,'step '+r.step,r.metrics,...r.errors].filter(Boolean).join('\n');
const commandText=(r:FailedCommand,session:string|undefined)=>[r.id,'Session log: '+r.log,
    ...(validObservationSession(session)&&validObservationLogPath(r.log)?['Inspect: laoban admin log --session '+session+' --path "'+r.log+'"']:[]),
    r.description,...r.errors,
    ...(r.tail.trim()?['Output tail (unstructured):',r.tail]:[])].join('\n');
/** Invocation-local evidence, never a second observation store or a scan of previous sessions. */
export interface FailureEvidence {
    readonly script:DiagnosticScript;
    releaseVersion?:string;
    lifecycle?:PublicationLifecycle;
    root?:string;
    project?:string;
    selection?:string;
    session?:Session;
    start?:GitSnapshot;
    blocked:number;
    summary?:string;
    readonly compilation:{reports:number;passed:number;failed:number;errors:number};
    readonly tests:{reports:number;total:number;passed:number;failed:number;failedSuites:number};
    readonly warnings:string[];
    warningCount:number;
    recording:readonly string[];
    readonly failures:FailedReport[];
    readonly commands:FailedCommand[];
    readonly missing:string[];
    failureCount:number;
    commandCount:number;
    missingCount:number;
    omitted:number;
    status(record:StatusRecord):void;
    incomplete(message:string):void;
    command(id:string,log:string,description:string,errors:readonly string[],tail:string,module:string|null,structured:boolean,script:string,directory:string):void;
}
export function createFailureEvidence(script:DiagnosticScript):FailureEvidence {
    const add=<T>(list:T[],item:T)=>{
        if(list.length<limit)list.push(item);else evidence.omitted++;
    };
    const evidence:FailureEvidence={
        script,blocked:0,compilation:{reports:0,passed:0,failed:0,errors:0},tests:{reports:0,total:0,passed:0,failed:0,failedSuites:0},warnings:[],warningCount:0,recording:[],failures:[],commands:[],missing:[],failureCount:0,commandCount:0,missingCount:0,omitted:0,
        status(record){
            const {tests,passed,failed,compileErrors,failedSuites}=record.metrics??{};
            if(record.script==='compile'&&record.attribution?.module&&compileErrors!==undefined){
                evidence.compilation.reports++;
                if(record.succeeded)evidence.compilation.passed++;else evidence.compilation.failed++;
                evidence.compilation.errors+=compileErrors;
            }
            if(record.script==='test'&&record.attribution?.module&&tests!==undefined&&passed!==undefined&&failed!==undefined){
                evidence.tests.reports++;
                evidence.tests.total+=tests;evidence.tests.passed+=passed;evidence.tests.failed+=failed;
                evidence.tests.failedSuites+=failedSuites??0;
            }
            for(const warning of record.warnings){
                evidence.warningCount++;
                if(evidence.warnings.length<5)evidence.warnings.push(clean(warning,300).replace(/\n/g,' '));
            }
            if(record.succeeded)return;
            const count=record.metrics?Object.entries(record.metrics).map(([key,value])=>key+'='+value).join(', '):'';
            evidence.failureCount++;
            add(evidence.failures,{module:record.attribution?.module??null,target:clean(record.attribution?.module??record.directory),
                script:record.script,step:record.step,metrics:count,errors:diagnosticLines(record.errors)});
        },
        incomplete(message){evidence.missingCount++;add(evidence.missing,clean(message,2500));},
        command(id,log,description,errors,tail,module,structured,script,directory){
            evidence.commandCount++;
            add(evidence.commands,{id,log,description:clean(description),module,script,directory,errors:diagnosticLines(errors),
                tail:clean(tail.slice(-1600),1600),structured});
        }
    };
    return evidence;
}
const git=(snapshot:GitSnapshot|undefined)=>snapshot?.kind==='repository'?(snapshot.commitSha??'(no commit)')+(snapshot.dirty?' [dirty]':''):'unavailable';
export function renderFailureReport(e:FailureEvidence,error:unknown,end:GitSnapshot,delivery?:ScriptInvocationEvidence['delivery']):string{
    const lines=['# Laoban '+e.script+' failure','','Session: '+e.session?.id,
        ...(e.project?['Project: '+e.project]:[]),...(e.selection?['Selection: '+e.selection]:[]),
        ...(e.session?.invocationId?['Invocation: '+e.session.invocationId]:[]),
        'Git at '+e.script+' start: '+git(e.start),'Git at report creation: '+git(end)];
    if(delivery)lines.push('Patch: '+delivery.filename,'Integrated revision: '+delivery.revision,'Commit: '+delivery.subject,
        ...(delivery.thread?['Thread: '+delivery.thread+' / '+delivery.change+' (attempt '+delivery.attempt+')']:[]));
    if(delivery?.batch?.length)lines.push('Shared local check includes:',...delivery.batch.map(m=>'- '+m.filename+' @ '+m.revision),'No individual patch is established as the cause.');
    if(e.start?.kind==='repository'&&end.kind==='repository'&&e.start.commitSha!==end.commitSha||
        delivery&&end.kind==='repository'&&delivery.revision!==end.commitSha)
        lines.push('HEAD changed; this result does not establish the quality of a single revision.');
    lines.push('','The '+e.script+' failed. Diagnose with the evidence below'+(delivery?'; this does not establish that the delivered change caused the failure.':'.'));
    if(isPublicationScript(e.script)){
        if(e.lifecycle?.operations.length)lines.push('','## Release operations (this invocation)',...e.lifecycle.operations.map(bullet));
        lines.push('','## Before retrying',
            ...(e.releaseVersion?['Configured release version: '+e.releaseVersion]:[]),
            'A failed publication can leave committed source, Git tags or uploaded packages. Do not assume that a failed exit code means nothing changed.',
            'From the project directory, inspect Git state with git status --short and inspect the recorded session before making further changes.',
            ...(e.releaseVersion?['Check registry visibility without publishing: laoban verifyPublish --version '+e.releaseVersion]:[]),
            'Do not repeat publish or upload commands until the actual state has been checked.',
            ...(e.lifecycle?.recovery??[]));
    }
    const section=(title:string,items:readonly string[])=>{
        if(items.length)lines.push('','## '+title,...unique(items).slice(0,limit).map(bullet));
    };
    section('Reported failures',e.failures.map(reportText));
    section('Failed commands',e.commands.map(r=>commandText(r,e.session?.id)));
    section('Missing or incomplete evidence ('+(isPublicationScript(e.script)?'not confirmed publication failures':e.script==='compile'?'not compilation failures':'not test failures')+')',e.missing);
    section('Recording or reporting errors',e.recording);
    if(e.blocked)lines.push('',e.blocked+' command(s) blocked by failed prerequisites.');
    if(!e.commands.length&&!e.failures.length&&!e.recording.length)section(scriptLabel(e.script)+' error',exceptionDetails(error));
    if(e.omitted)lines.push('',e.omitted+' additional entries omitted.');
    lines.push('','Full evidence remains in this session. From the project directory'+(e.root?' ('+e.root+')':'')+', use laoban admin log --session '+e.session?.id+'.');
    const report=lines.join('\n')+'\n';
    return report.length<=24000?report:report.slice(0,24000)+'\n\n[Report truncated; consult full session evidence.]\n';
}

// Project the same lifecycle advice used by the full failure report.
// Planning failures have no executed release to inspect.
export function renderPublicationNextSteps(e:FailureEvidence,hadExecutionSession:boolean):string{
    const advice=hadExecutionSession?[
        ...(e.lifecycle?.recovery??['Inspect the recorded operations and actual release state before retrying.']),
        'Inspect Git: git status --short',
        ...(e.releaseVersion?['Check registry visibility (read only): laoban verifyPublish --version '+e.releaseVersion]:[])
    ]:['Correct the reported error before retrying. No release commands were started.'];
    return ['Next steps:',...advice.map(line=>'  '+line)].join('\n')+'\n';
}

/** Console status is independent of report counts: missing evidence and
 * command failures must not be mistaken for successful validation. */
export function renderValidationSummary(result:RunResult,e:FailureEvidence,firstScript:string|undefined):string {
    const failed=result.results.filter(r=>r.kind==='failed');
    const first=failed[0];
    const detail=first?.kind==='failed'?(isErrors(first.outcome)?first.outcome.errors[0]:'exit code '+(first.outcome.value.kind==='exited'?first.outcome.value.code:'unknown')):undefined;
    const problems=[
        ...(detail&&!e.failureCount&&!e.commandCount?[(firstScript??'Command')+': '+clean(detail,160).replace(/\n/g,' ')]:[]),
        ...(e.blocked?[e.blocked+' command(s) blocked']:[]),
        ...(e.recording.length?[e.recording.length+' recording/reporting error(s)']:[])
    ];
    return scriptLabel(e.script)+' '+(result.succeeded&&!e.recording.length?'PASSED':'FAILED')+(problems.length?' — '+problems.join('; '):'');
}
export function renderValidationObservations(e:FailureEvidence):string {
    const lines:string[]=[];
    if(e.compilation.reports)lines.push('Compilation: '+e.compilation.passed+'/'+e.compilation.reports+' observed reports passed'+(e.compilation.errors?', '+e.compilation.errors+' compiler error(s)':'')+'.');
    if(e.tests.reports){
        const other=e.tests.total-e.tests.passed-e.tests.failed;
        lines.push('Tests: '+e.tests.passed+' passed, '+e.tests.failed+' failed'+(other>0?', '+other+' other outcomes':'')+' ('+e.tests.total+' total; '+e.tests.reports+' observed report(s)).'+(e.tests.failedSuites?' '+e.tests.failedSuites+' failed test suite(s).':''));
    }
    for(const warning of e.warnings)lines.push('Warning: '+warning);
    if(e.warningCount>e.warnings.length)lines.push((e.warningCount-e.warnings.length)+' additional warning(s); see session evidence.');
    return lines.length?lines.join('\n')+'\n':'';
}

/** Shorten only the project path, leaving external paths and the original report intact. */
function relativeDiagnostic(text:string,root:string|undefined):string {
    if(!root)return text;
    const prefix=root.replace(/\\/g,'/').replace(/\/$/,'')+'/';
    const escaped=prefix.split('/').map(part=>part.replace(/[.*+?^$\{\}()|[\]\\]/g,'\\$&')).join('[/\\\\]');
    return text.replace(new RegExp(escaped,/^[A-Za-z]:\//.test(prefix)?'gi':'g'),'');
}

/** A preview rather than a second diagnostic report. Keep the first cause and
 * useful assertion diff lines, excluding stack frames and limiting line lengths. */
function diagnosticPreview(text:string,root:string|undefined):string {
    const lines=relativeDiagnostic(text,root).split('\n').map(line=>line.trim())
        .filter(line=>line&&!/^at\s/.test(line));
    const first=lines.slice(0,2);
    const diff=lines.slice(2).filter(line=>/^[+-]\s/.test(line)&&!/^\+ actual|^- expected/.test(line)).slice(0,2);
    return [...first,...(diff.length?diff:lines.slice(2,3))].map(line=>clean(line,180)).join('\n');
}

/** A bounded projection of the same invocation evidence retained in the report.
 * Native output is a fallback, not a competing diagnosis for a structured failure. */
export function renderValidationFailureDetails(e:FailureEvidence):string {
    const lines:string[]=[];
    const section=(title:string,items:readonly string[],total:number,max:number)=>{
        if(!total)return;
        lines.push(title+' ('+total+'):',...items.slice(0,max).map(text=>'  '+text.replace(/\n/g,'\n  ')));
        if(total>max)lines.push('  '+(total-max)+' more; see session evidence.');
    };
    const displayed=e.failures.slice(0,3);
    section('Reported failures',displayed.map(r=>clean(r.target+' — '+r.script,180)+'\n'+
        (r.errors.length?diagnosticPreview(r.errors[0]!,e.root):'Report indicates failure without diagnostic details.')+
        (r.errors.length>1?'\nMore diagnostics in session.':'')),e.failureCount,3);
    const commands=e.commands.filter(r=>!r.structured);
    section('Failed commands without structured diagnostics',commands.map(r=>[
        clean((r.module??'Workspace ('+r.directory+')')+' — '+r.script,180),diagnosticPreview(r.errors[0]??'Command failed',e.root),
        ...(r.tail?['Output tail (unstructured):',...relativeDiagnostic(r.tail,e.root).split('\n').filter(line=>line.trim()).slice(-2).map(line=>clean(line,180))]:[])
    ].join('\n')),commands.length,2);
    if(e.commandCount>e.commands.length)lines.push((e.commandCount-e.commands.length)+' additional failed commands; see session evidence.');
    section('Missing or incomplete reports (not confirmed failures)',e.missing.map(s=>clean(relativeDiagnostic(s,e.root),180)),e.missingCount,1);
    section('Recording or reporting errors',e.recording.map(s=>diagnosticPreview(s,e.root)),e.recording.length,1);
    if(e.session){
        const packages=[...displayed.map(r=>r.module),...commands.slice(0,2).map(r=>r.module)]
            .filter((name):name is string=>name!==null);
        const focused=failureLogCommands(e.session.id,packages);
        if(e.failureCount||e.commandCount||e.recording.length||e.missingCount)
            lines.push('Inspect: '+(e.failureCount+commands.length===1&&focused.length===2?focused[0]:focused.at(-1)));
    }
    return lines.length?lines.join('\n')+'\n':'';
}
