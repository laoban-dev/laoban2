import {isDocumentObject} from '@laoban/config-discovery';
import {isErrors,valueOrThrow} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {validObservationSession,validObservationLogPath} from './observation';
import type {Observation,StatusRecord,ProfileRecord} from './observation';
import {sameIdentity,compareTime} from './history';
import {workspaceExecutions} from './timeline';
import {compileSessionQuery,querySessionHistory,sessionHistoryRow} from './session-query';
import type {SessionHistoryRow,SessionHistoryOptions} from './session-query';
import {decodeSessionHistory} from './session-history';
import type {SessionDataAccess} from './session-history';
import {sessionRecordedLogs,recordedLogFile,sessionFailureReportPaths,observationLogPath} from './session-logs';
import type {SessionLogAccess} from './session-logs';

export type SessionInspectionRow=Pick<SessionHistoryRow,'session'|'commandLine'|'status'|'started'|'completed'|'commandsSucceeded'|'evidenceSucceeded'|'git'|'gitAtEnd'> & {
    /** A retained marker is evidence of membership, not proof of a live process. */
    readonly activeMarker:boolean;
};
export interface SessionInspectionList {
    readonly rows:readonly SessionInspectionRow[];
    readonly warnings:readonly string[];
}
export interface SessionCommandObservation {
    readonly identity:Pick<Observation,'session'|'instance'|'invocation'|'invocationId'|'script'|'step'|'directory'|'attribution'|'finishedAt'|'command'>;
    readonly succeeded:boolean|null;
    readonly durationNs:number|null;
    readonly errors:readonly string[];
    readonly warnings:readonly string[];
    readonly logPath?:string;
}
export interface SessionStageObservation {
    readonly invocation:string;readonly invocationId?:string;
    readonly script:string;readonly step:number;readonly finishedAt:string;
    readonly durationNs:string;readonly succeeded:boolean|null;
    readonly groups:number;readonly missingTimingInstances:readonly string[];
}
export interface SessionInvocationObservation {
    readonly id:string;readonly row:SessionInspectionRow;
}
export interface SessionEventObservation {
    readonly kind:'started'|'completed';readonly instance:string;readonly time:string;
}
export interface SessionInspectionDetail {
    readonly row:SessionInspectionRow;
    readonly invocations:readonly SessionInvocationObservation[];
    readonly stages:readonly SessionStageObservation[];
    readonly commands:readonly SessionCommandObservation[];
    readonly events:readonly SessionEventObservation[];
    readonly logs:readonly string[];
    readonly failureReport:boolean;
    readonly warnings:readonly string[];
}
export type SessionTextObservation={readonly kind:'unavailable';readonly reason:string}|
    {readonly kind:'text';readonly text:string;readonly truncated:boolean};
export interface SessionInspectionQueries {
    readonly list:(options:SessionHistoryOptions)=>Promise<SessionInspectionList>;
    readonly detail:(id:string)=>Promise<SessionInspectionDetail|undefined>;
    readonly log:(id:string,path:string)=>Promise<SessionTextObservation>;
    readonly failure:(id:string)=>Promise<SessionTextObservation>;
}
export interface SessionInspectionAccess extends SessionLogAccess {
    readonly sessionData:SessionDataAccess;
    readonly readTail:(file:string,maxBytes:number)=>Promise<{text:string;truncated:boolean}>;
}

const warningList=<T>(r:ErrorsOr<T>)=>[...r.warnings??[],...(isErrors(r)?r.errors:[])];
const evidence=<T>(r:ErrorsOr<readonly T[]>):readonly T[]=>isErrors(r)?[]:r.value;
function inspectionRow(row:SessionHistoryRow,activeMarker=false):SessionInspectionRow{
    const {session,commandLine,status,started,completed,commandsSucceeded,evidenceSucceeded,git,gitAtEnd}=row;
    return {session,commandLine,status,started,completed,commandsSucceeded,evidenceSucceeded,git,...(gitAtEnd?{gitAtEnd}:{}),activeMarker};
}
const identityKey=(r:Observation)=>JSON.stringify([r.session,r.instance]);
function commandObservation(access:SessionLogAccess,r:Observation,status:StatusRecord|undefined,profile:ProfileRecord|undefined):SessionCommandObservation{
    const logPath=observationLogPath(r,access.logPaths);
    const {session,instance,invocation,invocationId,script,step,directory,attribution,finishedAt,command}=r;
    const identity={session,instance,invocation,script,step,directory,finishedAt,
        ...(invocationId?{invocationId}:{}),...(attribution?{attribution}:{}),...(command?{command}:{})};
    return {identity,succeeded:status?.succeeded??null,durationNs:profile?.durationNs??null,errors:status?.errors??[],warnings:status?.warnings??[],...(validObservationLogPath(logPath)?{logPath}:{})};
}
/** Join through the same complete identity rule as historical metrics, never through current module names. */
export function sessionCommandObservations(access:SessionLogAccess,statuses:readonly StatusRecord[],profiles:readonly ProfileRecord[]):readonly SessionCommandObservation[]{
    const profileById=new Map(profiles.map(r=>[identityKey(r),r]));
    const statusById=new Map(statuses.map(r=>[identityKey(r),r]));
    const matched= (s:StatusRecord,p:ProfileRecord|undefined)=>p&&sameIdentity(s,p)?p:undefined;
    return [...statuses.map(s=>commandObservation(access,s,s,matched(s,profileById.get(identityKey(s))))),
        ...profiles.filter(p=>{const s=statusById.get(identityKey(p));return !s||!sameIdentity(s,p);}).map(p=>commandObservation(access,p,undefined,p))]
        .sort((a,b)=>compareTime(a.identity.finishedAt,b.identity.finishedAt)||a.identity.instance.localeCompare(b.identity.instance));
}
function stageObservations(statuses:readonly StatusRecord[],profiles:readonly ProfileRecord[]):readonly SessionStageObservation[]{
    return workspaceExecutions(profiles,statuses).map(({timing,succeeded,missingTimingInstances})=>{
        const first=timing.records[0];
        return {invocation:first.invocation,...(first.invocationId?{invocationId:first.invocationId}:{}),script:first.script,step:first.step,
            finishedAt:timing.finishedAt,durationNs:String(timing.durationNs),succeeded,groups:timing.records.length,missingTimingInstances};
    });
}
function eventObservations(events:readonly unknown[]):readonly SessionEventObservation[]{
    return events.flatMap(e=>isDocumentObject(e)&&(e.kind==='started'||e.kind==='completed')&&typeof e.instance==='string'&&typeof e.time==='string'?
        [{kind:e.kind,instance:e.instance,time:e.time} satisfies SessionEventObservation]:[]).slice(-30);
}

async function invocationObservations(data:SessionDataAccess,root:string,session:string){
    const ids=await data.invocationIds(root,session);
    return Promise.all([...ids].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true})).map(async id=>{
        const [metadata,result]=await Promise.all([data.invocationMetadata(root,session,id),data.result(root,session,id)]);
        // Do not attribute evidence belonging to another child invocation.
        const own=(doc:unknown)=>isDocumentObject(doc)&&doc.invocationId===id?doc:undefined;
        const row=sessionHistoryRow(valueOrThrow(decodeSessionHistory(session,own(metadata),own(result))));
        return {id,row:inspectionRow(row)};
    }));
}

const selectExact=async(data:SessionDataAccess,root:string,id:string)=>{
    if(!validObservationSession(id))return undefined;
    const query=valueOrThrow(compileSessionQuery({session:id,last:'1'}));
    const result=await querySessionHistory(data,root,query);
    return {row:valueOrThrow(result)[0],warnings:warningList(result)};
};
const unavailable=(reason:string):SessionTextObservation=>({kind:'unavailable',reason});
const maxLogBytes=65536;

/** Compose existing read ports. It is safe to use the CLI's history snapshot
 * cache; no authoritative session, status, profile or log evidence is written. */
export function sessionInspectionQueries(access:SessionInspectionAccess,root:string):SessionInspectionQueries{
    const data=access.sessionData;
    return {
        list:async options=>{
            const result=await querySessionHistory(data,root,valueOrThrow(compileSessionQuery(options)));
            const rows=await Promise.all(valueOrThrow(result).map(async row=>inspectionRow(row,
                row.status==='unknown'&&(await data.activity(root,row.session,true,false)).active)));
            return {rows,warnings:warningList(result)};
        },
        detail:id=>sessionDetail(access,root,id),
        log:async(id,path)=>{
            if(!validObservationSession(id)||!validObservationLogPath(path))return unavailable('Invalid session or log path');
            const file=await recordedLogFile(access,root,id,path);
            return file?{kind:'text',...await access.readTail(file,maxLogBytes)}:unavailable('Recorded log unavailable');
        },
        failure:async id=>{
            if(!validObservationSession(id))return unavailable('Invalid session identifier');
            const paths=await sessionFailureReportPaths(access,root,id);
            if(!paths.length)return unavailable('No recorded failure report');
            const reports=await Promise.all(paths.map(path=>access.readTail(path,Math.max(1,Math.floor(maxLogBytes/paths.length)))));
            return {kind:'text',text:reports.map(r=>r.text).join('\n\n---\n\n'),truncated:reports.some(r=>r.truncated)};
        }
    };
}
async function sessionDetail(access:SessionInspectionAccess,root:string,id:string):Promise<SessionInspectionDetail|undefined>{
    const selection=await selectExact(access.sessionData,root,id);
    if(!selection?.row)return undefined;
    const {row}=selection,data=access.sessionData,source=access.observationSource(access.configFiles.paths.join(root,'.laoban'));
    const warnings=[...selection.warnings];
    const files=async<T>(read:()=>Promise<T>,fallback:T):Promise<T>=>{
        try{return await read();}catch{warnings.push('Some recorded log or failure report evidence is unavailable');return fallback;}
    };
    const [status,profile,activity,invocations,logs,reports]=await Promise.all([
        source.readStatus(),source.readProfile(),data.activity(root,id,true),invocationObservations(data,root,id),
        files(()=>sessionRecordedLogs(access,root,id,{},w=>warnings.push(w)),[] as readonly string[]),
        files(()=>sessionFailureReportPaths(access,root,id),[] as readonly string[])]);
    const statuses=evidence(status).filter(r=>r.session===id),profiles=evidence(profile).filter(r=>r.session===id);
    return {row:inspectionRow(row,activity.active&&row.status==='unknown'),invocations,
        stages:stageObservations(statuses,profiles),commands:sessionCommandObservations(access,statuses,profiles),
        events:eventObservations(activity.events),logs,failureReport:reports.length>0,warnings:[...warnings,...warningList(status),...warningList(profile)]};
}
