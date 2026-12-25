// Historical execution intervals, not a reconstruction of dependency order.
import type {Observation, ProfileRecord, StatusRecord} from './observation';
import {elapsedProfiles, sameIdentity, workspaceStepKey} from './history';
import type {ElapsedProfile} from './history';

const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const compareNs=(a:bigint,b:bigint)=>a<b?-1:a>b?1:0;
const identityKey=(r:Observation)=>JSON.stringify([r.session,r.instance]);

export interface WorkspaceExecution {
    readonly timing:ElapsedProfile;
    readonly succeeded:boolean|null;
    readonly missingTimingInstances:readonly string[];
}

/** Preserve the entire logical step: a successful group cannot hide a failed or
 * unmeasured sibling. Legacy attempts remain independent. */
export function workspaceExecutions(profiles:readonly ProfileRecord[],statuses:readonly StatusRecord[]):readonly WorkspaceExecution[]{
    const byId=new Map(statuses.map(r=>[identityKey(r),r]));
    return elapsedProfiles(profiles.filter(r=>r.attribution?.module===null&&!r.reportSource)).map(timing=>{
        const batch=workspaceStepKey(timing.records[0]);
        const associated=batch===undefined?[]:statuses.filter(r=>workspaceStepKey(r)===batch);
        const matched=timing.records.map(r=>{
            const status=byId.get(identityKey(r));
            return status&&sameIdentity(status,r)?status.succeeded:null;
        });
        const timed=new Set(timing.records.map(identityKey));
        const missingTimingInstances=associated.filter(r=>!timed.has(identityKey(r))).map(r=>r.instance).sort(compare);
        const succeeded=matched.includes(false)||associated.some(r=>!r.succeeded)?false:
            matched.includes(null)||missingTimingInstances.length>0?null:true;
        return {timing,succeeded,missingTimingInstances};
    });
}

export interface TimelineGroup {
    readonly instance:string;
    readonly startNs:bigint;
    readonly finishNs:bigint;
    readonly durationNs:bigint;
    readonly succeeded:boolean|null;
    /** Observed report owners only; no inference from today's graph. */
    readonly modules:readonly string[];
}
export interface WorkspaceTimeline {
    readonly session:string;
    readonly invocation:string;
    readonly invocationId?:string;
    readonly script:string;
    readonly step:number;
    readonly workspaceStep:string;
    readonly directory:string;
    readonly project:string;
    readonly durationNs:bigint;
    readonly peakConcurrency:number;
    readonly succeeded:boolean|null;
    readonly missingTimingInstances:readonly string[];
    readonly groups:readonly TimelineGroup[];
}

/** Monotonic offsets are comparable only within one invocation/step.
 * A half-open interval [start, finish) means touching intervals and zero-length
 * commands do not increase concurrency. All arithmetic is exact. */
export function workspaceTimeline(execution:WorkspaceExecution,profiles:readonly ProfileRecord[],statuses:readonly StatusRecord[]):WorkspaceTimeline|undefined{
    const {timing,succeeded,missingTimingInstances}=execution;
    const first=timing.records[0];
    const key=workspaceStepKey(first);
    if(key===undefined||timing.records.some(r=>workspaceStepKey(r)!==key||r.startedNs===undefined))return undefined;
    const origin=timing.records.reduce((min,r)=>BigInt(r.startedNs!)<min?BigInt(r.startedNs!):min,BigInt(first.startedNs!));
    const byId=new Map(statuses.map(r=>[identityKey(r),r]));
    const reports=[...profiles,...statuses];
    const groups=timing.records.map(r=>{
        const startNs=BigInt(r.startedNs!)-origin,durationNs=BigInt(r.durationNs);
        const status=byId.get(identityKey(r));
        const modules=[...new Set(reports.filter(report=>report.session===r.session&&report.invocation===r.invocation&&
            report.invocationId===r.invocationId&&report.script===r.script&&report.step===r.step&&
            report.reportSource?.instance===r.instance&&report.reportSource.project===r.attribution!.project&&
            report.reportSource.module===null&&report.attribution?.project===r.attribution!.project&&report.attribution.module!==null)
            .map(report=>report.attribution!.module!))].sort(compare);
        return {instance:r.instance,startNs,finishNs:startNs+durationNs,durationNs,
            succeeded:status&&sameIdentity(status,r)?status.succeeded:null,modules};
    }).sort((a,b)=>compareNs(a.startNs,b.startNs)||compare(a.instance,b.instance));
    const edges=groups.flatMap(g=>g.durationNs===0n?[]:[{at:g.startNs,delta:1},{at:g.finishNs,delta:-1}])
        .sort((a,b)=>compareNs(a.at,b.at)||a.delta-b.delta);
    let active=0,peakConcurrency=0;
    for(const {delta} of edges){active+=delta;peakConcurrency=Math.max(peakConcurrency,active);}
    return {session:first.session,invocation:first.invocation,...(first.invocationId===undefined?{}:{invocationId:first.invocationId}),
        script:first.script,step:first.step,workspaceStep:first.workspaceStep!,directory:first.directory,project:first.attribution!.project,
        durationNs:timing.durationNs,peakConcurrency,succeeded,missingTimingInstances,groups};
}
