// Completed-command history, independent of scheduling and physical storage.
import {errors,value,isErrors,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutionResult} from '@laoban/execution';
import {combineValidators} from '@laoban/validate';
import type {Validator} from '@laoban/validate';

export interface ObservationAttribution {
    readonly project:string;
    readonly module:string|null;
    readonly component:string|null;
}
export interface ObservationIdentity {
    readonly session:string;
    readonly instance:string;
    readonly invocation:string;
    readonly invocationId?:string;
    readonly script:string;
    /** Versioned check contract (v2 module report) or exact execution definition (v1). */
    readonly checkDefinition?:string;
    /** Rendered producer command, for diagnosis rather than verification identity. */
    readonly command?:string;
    readonly step:number;
    /** Logical workspace step occurrence; scoped to this session and invocation. */
    readonly workspaceStep?:string;
    readonly directory:string;
    /** Actual relative log path, independent of filename conventions. */
    readonly logPath?:string;
    readonly attribution?:ObservationAttribution;
    readonly reportSource?:{readonly instance:string;readonly project:string;readonly module:string|null;readonly file:string;readonly archive?:string};
}
export interface Observation extends ObservationIdentity {
    readonly schemaVersion:1;
    readonly finishedAt:string;
}
export interface StatusRecord extends Observation {
    readonly succeeded:boolean;
    readonly exitCode:number|null;
    readonly errors:readonly string[];
    readonly warnings:readonly string[];
    readonly metrics?:Readonly<Record<string,number>>;
}
export interface OperationProfile {
    readonly samples:Readonly<Record<string,readonly number[]>>;
    readonly incomplete:number;
}
export interface ProfileRecord extends Observation {
    readonly operations?:OperationProfile;
    readonly durationNs:number;
    /** Process-local monotonic start, present only for workspace step producers. */
    readonly startedNs?:number;
}
export interface ObservationStore {
    appendStatus(record:StatusRecord,ownerDirectory?:string):Promise<void>;
    appendProfile(record:ProfileRecord,ownerDirectory?:string):Promise<void>;
}
export interface ObservationSource {
    readStatus():Promise<ErrorsOr<readonly StatusRecord[]>>;
    readProfile():Promise<ErrorsOr<readonly ProfileRecord[]>>;
}
export interface ObservationClock {
    currentTime():Date;
    monotonicNanoseconds():number;
}
export interface ObservedExecution {
    readonly command:ErrorsOr<ExecutionResult>;
    readonly evidence:readonly string[];
}
export function statusRecord(identity:ObservationIdentity,finishedAt:string,command:ErrorsOr<ExecutionResult>):StatusRecord{
    const exitCode=!isErrors(command)&&command.value.kind==='exited'?command.value.code:null;
    const problems=isErrors(command)?command.errors:exitCode!==null&&exitCode!==0?['Process exited with code '+exitCode]:[];
    return {...identity,schemaVersion:1,finishedAt,succeeded:!isErrors(command)&&(exitCode===null||exitCode===0),
        exitCode,errors:[...problems],warnings:[...command.warnings??[]]};
}
/** Decorate dispatch only, after acquiring the mandatory log. A failed
 * observation never replaces the actual command outcome. Exceptions from
 * dispatch escape without fabricated completion. Disabled means no clocks or IO. */
export async function observeExecution(store:ObservationStore,clock:ObservationClock,enabled:boolean,identity:ObservationIdentity,
                                      action:()=>Promise<ErrorsOr<ExecutionResult>>,ownerDirectory?:string,operations?:()=>OperationProfile|undefined):Promise<ObservedExecution>{
    if(!enabled)return {command:await action(),evidence:[]};
    const evidence:string[]=[];
    const note=(label:string,e:unknown)=>evidence.push(...makeErrorFromException(identity.instance+': '+label,e).errors);
    const readClock=<T>(label:string,read:()=>T):T|undefined=>{
        try{return read();}catch(e){note(label,e);return undefined;}
    };
    const started=readClock('Read observation start clock',()=>clock.monotonicNanoseconds());
    const command=await action();
    const ended=readClock('Read observation end clock',()=>clock.monotonicNanoseconds());
    const finishedAt=readClock('Read observation completion time',()=>clock.currentTime().toISOString());
    const attempt=async(label:string,work:()=>Promise<void>)=>{
        try{await work();}catch(e){note(label,e);}
    };
    if(finishedAt!==undefined){
        await attempt('Append status history',()=>store.appendStatus(statusRecord(identity,finishedAt,command),ownerDirectory));
        if(started!==undefined&&ended!==undefined){
            const startedNs=Math.round(started),endedNs=Math.round(ended);
            const durationNs=identity.workspaceStep===undefined?Math.round(ended-started):endedNs-startedNs;
            if(ended<started||!Number.isSafeInteger(durationNs)||identity.workspaceStep!==undefined&&(!Number.isSafeInteger(startedNs)||startedNs<0||!Number.isSafeInteger(endedNs)))evidence.push(identity.instance+': Invalid observation monotonic duration (clock moved backwards or out of range)');
            else await attempt('Append profile history',()=>{
                const profile=operations?.();
                return store.appendProfile({...identity,schemaVersion:1,finishedAt,durationNs,...(identity.workspaceStep===undefined?{}:{startedNs}),...(profile?{operations:profile}:{})},ownerDirectory);
            });
        }
    }
    return {command,evidence};
}

const object=(x:unknown):x is Record<string,unknown>=>typeof x==='object'&&x!==null&&!Array.isArray(x);
const text=(x:unknown):x is string=>typeof x==='string';
const texts=(x:unknown):x is string[]=>Array.isArray(x)&&x.every(text);
// Existing TS session IDs contain uppercase letters; Haskell's lowercase IDs remain valid.
export const validObservationLogPath=(x:unknown):x is string=>typeof x==='string'&&/^logs\/(?:module|project)-[A-Za-z0-9@._~%-]+\/[A-Za-z0-9@._~%-]+[.]log$(?![\s\S])/.test(x)&&!x.split('/')[1]!.endsWith('.');
export const validObservationSession=(x:unknown):x is string=>typeof x==='string'&&/^[0-9][A-Za-z0-9_-]{0,99}$/.test(x);
const nullableText=(x:unknown):x is string|null=>x===null||text(x);
type RawObservation=Readonly<Record<string,unknown>>;
type LegacyAttribution=Pick<ObservationAttribution,'project'>&Partial<Omit<ObservationAttribution,'project'>>;
type ValidatedObservation=Omit<Observation,'attribution'>&{readonly attribution?:LegacyAttribution|null};

const validAttribution=(x:unknown):boolean=>object(x)&&text(x.project)&&
    (x.module===undefined||nullableText(x.module))&&(x.component===undefined||nullableText(x.component));
const validStep=(x:unknown)=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=1;
const validFinishedAt=(x:unknown)=>text(x)&&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(x)&&Number.isFinite(Date.parse(x))&&
    new Date(x).toISOString().slice(0,19)===x.slice(0,19);
const validIdentity=(r:RawObservation)=>validObservationSession(r.session)&&text(r.instance)&&text(r.invocation)&&
    text(r.script)&&validStep(r.step)&&text(r.directory)&&validFinishedAt(r.finishedAt);
const validInvocationId=(x:unknown)=>text(x)&&/^\d+-[A-Za-z0-9_-]+$/.test(x);
const validCheckDefinition=(x:unknown)=>text(x)&&/^v[12]:[a-f0-9]{64}$/.test(x);
const validWorkspaceStep=(r:RawObservation)=>text(r.workspaceStep)&&!!r.workspaceStep&&
    object(r.attribution)&&r.attribution.module===null&&r.reportSource===undefined;
const validReportSource=(x:unknown)=>object(x)&&text(x.instance)&&text(x.project)&&
    nullableText(x.module)&&text(x.file)&&(x.archive===undefined||text(x.archive));

const observationRule=(valid:(r:RawObservation)=>boolean,message:string):Validator<RawObservation>=>
    ()=>r=>valid(r)?[]:[message];
const optionalObservationField=(field:keyof Observation,valid:(value:unknown)=>boolean,message:string)=>
    observationRule(r=>r[field]===undefined||valid(r[field]),message);

// Preserve the decoder's diagnostic priority. In particular a workspace step
// requires explicit project ownership and cannot also be a module report.
const commonRules=combineValidators(
    observationRule(validIdentity,'Invalid observation identity or finishedAt'),
    optionalObservationField('invocationId',validInvocationId,'Invalid observation invocation ID'),
    observationRule(r=>r.workspaceStep===undefined||validWorkspaceStep(r),'Invalid workspace step identity'),
    optionalObservationField('checkDefinition',validCheckDefinition,'Invalid check definition identity'),
    optionalObservationField('command',text,'Invalid observation command'),
    optionalObservationField('logPath',validObservationLogPath,'Invalid observation log path'),
    observationRule(r=>r.attribution==null||validAttribution(r.attribution),'Invalid observation attribution'),
    optionalObservationField('reportSource',validReportSource,'Invalid report source')
)('observation');

/** Project the validated fields only; legacy attribution omissions become null.
 * Report source is retained as recorded, including any extra fields. */
function observationFromValidated(r:ValidatedObservation):Observation{
    const {session,instance,invocation,script,step,directory,finishedAt,attribution,command,checkDefinition,workspaceStep,invocationId,logPath,reportSource}=r;
    return {...(command===undefined?{}:{command}),...(checkDefinition===undefined?{}:{checkDefinition}),
        ...(workspaceStep===undefined?{}:{workspaceStep}),...(invocationId===undefined?{}:{invocationId}),
        ...(logPath===undefined?{}:{logPath}),...(reportSource===undefined?{}:{reportSource}),
        schemaVersion:1,session,instance,invocation,script,step,directory,finishedAt,
        ...(attribution==null?{}:{attribution:{project:attribution.project,module:attribution.module??null,component:attribution.component??null}})};
}

function decodeCommon(input:unknown):ErrorsOr<Observation>{
    if(!object(input))return errors('Expected observation object');
    if(input.schemaVersion!==1)return errors('Unsupported observation schemaVersion '+String(input.schemaVersion));
    const first=commonRules(input)[0];
    if(first!==undefined)return errors(first);
    // All fields of this shape are established by the schema and rules above.
    return value(observationFromValidated(input as RawObservation&ValidatedObservation));
}
export function decodeStatus(input:unknown):ErrorsOr<StatusRecord>{
    const decoded=decodeCommon(input);if(isErrors(decoded))return decoded;
    const {succeeded,exitCode,errors:problems,warnings}=input as Record<string,unknown>;
    if(typeof succeeded!=='boolean'||!(exitCode===null||typeof exitCode==='number'&&Number.isSafeInteger(exitCode))||!texts(problems)||!texts(warnings))
        return errors('Invalid status outcome');
    if(succeeded&&(problems.length>0||exitCode!==null&&exitCode!==0))return errors('Successful status has errors or a nonzero exit code');
    const metrics=(input as Record<string,unknown>).metrics;
    if(metrics!==undefined&&(!object(metrics)||!Object.values(metrics).every(v=>typeof v==='number'&&Number.isFinite(v))))return errors('Invalid status metrics');
    return value({...decoded.value,succeeded,exitCode,errors:problems,warnings,...(metrics===undefined?{}:{metrics:metrics as Record<string,number>})});
}
export function decodeProfile(input:unknown):ErrorsOr<ProfileRecord>{
    const decoded=decodeCommon(input);if(isErrors(decoded))return decoded;
    const {durationNs,startedNs,operations}=input as Record<string,unknown>;
    if(operations!==undefined&&!validOperationProfile(operations))return errors('Invalid operation profile');
    const extra=operations===undefined?{}:{operations:operations as OperationProfile};
    if(typeof durationNs==='number'&&Number.isSafeInteger(durationNs)&&durationNs>=0){
        if(decoded.value.workspaceStep!==undefined){
            if(typeof startedNs!=='number'||!Number.isSafeInteger(startedNs)||startedNs<0||!Number.isSafeInteger(startedNs+durationNs))
                return errors('Invalid workspace step monotonic interval');
            return value({...decoded.value,durationNs,startedNs,...extra});
        }
        if(startedNs!==undefined)return errors('Monotonic start requires workspace step identity');
        return value({...decoded.value,durationNs,...extra});
    }
    return errors('Invalid profile durationNs (expected nonnegative safe integer)');
}

function validOperationProfile(input:unknown):input is OperationProfile{
    if(!object(input)||typeof input.incomplete!=='number'||!Number.isSafeInteger(input.incomplete)||input.incomplete<0||!object(input.samples))return false;
    return Object.entries(input.samples).every(([name,values])=>/^git\.[a-z][a-z0-9-]{0,40}$/.test(name)&&Array.isArray(values)&&values.length>0&&
        values.every((n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0));
}
