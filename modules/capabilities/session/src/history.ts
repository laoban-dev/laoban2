// Pure interpretations of completed-command evidence, ported from Haskell
// Laoban.Session.History. No filesystem, configuration or presentation.
import type {Observation,ObservationIdentity,StatusRecord,ProfileRecord} from './observation';

export type NonEmpty<T> = readonly [T,...T[]];
export interface HistoryKey {readonly directory:string;readonly script:string;readonly step?:number}
export interface HistorySample<T> {
    readonly session:string;
    readonly finishedAt:string;
    readonly records:NonEmpty<T>;
}
export interface HistoryEntry<T> {
    readonly key:HistoryKey;
    readonly samples:NonEmpty<HistorySample<T>>;
}
/** Sorted structural-key entries, not a Map keyed by JS object identity. */
export type HistorySeries<T> = readonly HistoryEntry<T>[];
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const compareKey=(a:HistoryKey,b:HistoryKey)=>compare(a.directory,b.directory)||compare(a.script,b.script)||(a.step??0)-(b.step??0);
const scriptKeyOf=(key:HistoryKey)=>JSON.stringify([key.directory,key.script]);
const last=<T>(xs:NonEmpty<T>):T=>xs[xs.length-1]!;
const nonEmpty=<T>(xs:T[]):NonEmpty<T>|undefined=>xs.length?[xs[0]!,...xs.slice(1)]:undefined;

/** Compare validated UTC strings without losing submillisecond precision in
 * legacy Haskell observations. Equal instants may have different padding. */
export function compareTime(a:string,b:string):number {
    const seconds=compare(a.slice(0,19),b.slice(0,19));
    const fraction=(s:string)=>s.slice(19,-1).replace(/^\./,'').replace(/0+$/,'');
    return seconds||compare(fraction(a),fraction(b));
}
function groupByKey<T extends Observation,K>(records:readonly T[],keyFor:(record:T)=>K|undefined,compareKeys:(a:K,b:K)=>number){
    const groups=new Map<string,{key:K;sessions:Map<string,[T,...T[]]>}>();
    for(const record of records){
        const key=keyFor(record);if(key===undefined)continue;
        const id=JSON.stringify(key);
        let group=groups.get(id);
        if(!group){group={key,sessions:new Map()};groups.set(id,group);}
        const attempts=group.sessions.get(record.session);
        if(attempts)attempts.push(record);else group.sessions.set(record.session,[record]);
    }
    return [...groups.values()].sort((a,b)=>compareKeys(a.key,b.key)).map(({key,sessions})=>{
        const samples=[...sessions].map(([session,attempts])=>{
            // Only newly allocated arrays are sorted. Caller records are never mutated.
            attempts.sort((a,b)=>compareTime(a.finishedAt,b.finishedAt)||compare(a.instance,b.instance));
            return {session,finishedAt:last(attempts).finishedAt,records:attempts};
        }).sort((a,b)=>compareTime(a.finishedAt,b.finishedAt)||compare(a.session,b.session));
        return {key,samples:nonEmpty(samples)!}; // each group exists because at least one record was observed
    });
}
export function groupHistory<T extends Observation>(records:readonly T[]):HistorySeries<T>{
    return groupByKey(records,record=>({directory:record.directory,script:record.script}),compareKey);
}
export const statusHistory=(records:readonly StatusRecord[])=>groupHistory(records);
/** Profiles distinguish recorded steps. Status remains a directory/script matrix. */
export const profileHistory=(records:readonly ProfileRecord[]):HistorySeries<ProfileRecord>=>
    groupByKey(records,r=>({directory:r.directory,script:r.script,step:r.step}),compareKey);

/** Most recent observed sessions per series, still in chronological order.
 * Zero and negative limits yield no entries (Haskell take semantics). */
export function recentHistory<T>(count:number,series:HistorySeries<T>):HistorySeries<T>{
    if(!Number.isSafeInteger(count))throw RangeError('History count must be a safe integer');
    if(count<=0)return [];
    return series.map(({key,samples})=>({key,samples:nonEmpty(samples.slice(-count))!}));
}
export type StatusLevel='passed'|'warned'|'failed';
export function sampleStatus(sample:HistorySample<StatusRecord>):StatusLevel{
    if(sample.records.some(r=>!r.succeeded))return 'failed';
    return sample.records.some(r=>r.warnings.length>0)?'warned':'passed';
}
export const failedHistory=(series:HistorySeries<StatusRecord>):HistorySeries<StatusRecord>=>
    series.filter(entry=>sampleStatus(last(entry.samples))==='failed');
export interface ModuleScriptStatusKey {readonly project:string;readonly module:string;readonly script:string}
/** Latest observed session per authored owner and leaf script, across all
 * invocations and working directories. Workspace and unattributed records
 * cannot identify a module to retry. Any failed attempt makes its sample fail. */
export function failingModuleScripts(records:readonly StatusRecord[]):readonly ModuleScriptStatusKey[]{
    const series=groupByKey(records,(r):ModuleScriptStatusKey|undefined=>
        r.attribution?.module==null?undefined:{project:r.attribution.project,module:r.attribution.module,script:r.script},
    (a,b)=>compare(a.project,b.project)||compare(a.module,b.module)||compare(a.script,b.script));
    return series.filter(e=>sampleStatus(last(e.samples))==='failed').map(e=>e.key);
}
export const statusColumns=<T>(series:HistorySeries<T>):readonly string[]=>
    [...new Set(series.map(e=>e.key.script))].sort(compare);
export interface StatusRow<T> {
    readonly directory:string;
    readonly cells:readonly (NonEmpty<HistorySample<T>>|null)[];
}
/** Keep absent cells null, not a fabricated success or failure. */
export function statusRows<T>(columns:readonly string[],series:HistorySeries<T>):readonly StatusRow<T>[]{
    const indexed=new Map(series.map(e=>[scriptKeyOf(e.key),e.samples]));
    return [...new Set(series.map(e=>e.key.directory))].sort(compare).map(directory=>({
        directory,cells:columns.map(script=>indexed.get(scriptKeyOf({directory,script}))??null)
    }));
}

export function sameIdentity(a:ObservationIdentity,b:ObservationIdentity):boolean{
    return a.session===b.session&&a.instance===b.instance&&a.invocation===b.invocation&&a.invocationId===b.invocationId&&
        a.script===b.script&&a.step===b.step&&a.directory===b.directory&&a.workspaceStep===b.workspaceStep&&
        a.attribution?.project===b.attribution?.project&&a.attribution?.module===b.attribution?.module&&
        a.attribution?.component===b.attribution?.component;
}
/** Require the same observed instance set, with the same identity metadata,
 * and no failing status in the sample. Warnings count as success. An incomplete
 * sample says nothing about steps that were never observed in either stream. */
export function successfulProfiles(statuses:HistorySeries<StatusRecord>,profiles:HistorySeries<ProfileRecord>):HistorySeries<ProfileRecord>{
    const indexed=new Map(statuses.map(e=>[scriptKeyOf(e.key),new Map(e.samples.map(s=>[s.session,s]))]));
    // Preserve the existing whole-script/session success contract, even though
    // profiles are now presented per step. A failed or missing sibling must not
    // turn an unsuccessful session into a successful one.
    const byScript=groupHistory(profiles.flatMap(e=>e.samples.flatMap(s=>s.records)));
    const eligible=byScript.flatMap(({key,samples})=>{
        const bySession=indexed.get(scriptKeyOf(key));
        const selected=samples.filter(profile=>{
            const status=bySession?.get(profile.session);
            if(!status||sampleStatus(status)==='failed'||status.records.length!==profile.records.length)return false;
            const attempts=new Map(status.records.map(r=>[r.instance,r]));
            // Source rejects duplicates; also fail closed for callers constructing
            // the pure projection directly, rather than silently collapsing them.
            if(attempts.size!==status.records.length||new Set(profile.records.map(r=>r.instance)).size!==profile.records.length)return false;
            return profile.records.every(r=>{
                const match=attempts.get(r.instance);
                return match!==undefined&&sameIdentity(match,r);
            });
        });
        const retained=nonEmpty(selected);
        return retained?[{key,samples:retained}]:[];
    });
    return profileHistory(eligible.flatMap(e=>e.samples.flatMap(s=>s.records)));
}

/** Exact cumulative work, not elapsed time. Retained for callers explicitly
 * analysing work. Normal profiling never uses this sum. */
export const sampleWorkDuration=(sample:HistorySample<ProfileRecord>):bigint=>
    sample.records.reduce((sum,record)=>sum+BigInt(record.durationNs),0n);
/** @deprecated Use sampleWorkDuration for cumulative work, not elapsed time. */
export const sampleDuration=sampleWorkDuration;
export interface Rational {readonly numerator:bigint;readonly denominator:bigint}
export interface ProfileSummary {
    readonly lastNs:bigint;
    readonly meanNs:Rational;
    readonly minNs:bigint;
    readonly maxNs:bigint;
    readonly samples:number;
}
function gcd(a:bigint,b:bigint):bigint{
    while(b!==0n){const r=a%b;a=b;b=r;}
    return a;
}
function rational(numerator:bigint,denominator:bigint):Rational{
    const divisor=gcd(numerator,denominator);
    return {numerator:numerator/divisor,denominator:denominator/divisor};
}
/** Monotonic clocks are comparable only inside the same invocation and
 * logical workspace step. Legacy and module records are independent attempts. */
export function workspaceStepKey(r:ObservationIdentity):string|undefined{
    return r.workspaceStep===undefined?undefined:JSON.stringify([r.session,r.invocation,r.invocationId,r.attribution?.project,
        r.directory,r.script,r.step,r.workspaceStep]);
}
export interface ElapsedProfile {
    readonly records:NonEmpty<ProfileRecord>;
    readonly durationNs:bigint;
    readonly finishedAt:string;
}
/** Keep the original producers for log/status/report correlation. Elapsed
 * time includes any gaps between dispatched producers, never their sum. */
export function elapsedProfiles(records:readonly ProfileRecord[]):readonly ElapsedProfile[]{
    const groups=new Map<string,[ProfileRecord,...ProfileRecord[]]>();
    const independent:[ProfileRecord,...ProfileRecord[]][]=[];
    for(const r of records){
        const batch=workspaceStepKey(r);
        if(batch===undefined){independent.push([r]);continue;}
        const existing=groups.get(batch);
        if(existing)existing.push(r);else groups.set(batch,[r]);
    }
    return [...independent,...groups.values()].map(records=>{
        records.sort((a,b)=>compareTime(a.finishedAt,b.finishedAt)||compare(a.instance,b.instance));
        let durationNs=BigInt(records[0].durationNs);
        if(records[0].workspaceStep!==undefined){
            let start=BigInt(records[0].startedNs!),end=start+durationNs;
            for(const r of records){
                const s=BigInt(r.startedNs!),e=s+BigInt(r.durationNs);
                if(s<start)start=s;if(e>end)end=e;
            }
            durationNs=end-start;
        }
        return {records,durationNs,finishedAt:last(records).finishedAt};
    }).sort((a,b)=>compareTime(a.finishedAt,b.finishedAt)||compare(last(a.records).session,last(b.records).session)||compare(last(a.records).instance,last(b.records).instance));
}
export function summariseProfile(samples:NonEmpty<HistorySample<ProfileRecord>>):ProfileSummary{
    const timings=samples.flatMap(s=>elapsedProfiles(s.records));
    const first=timings[0]!.durationNs;
    let minNs=first,maxNs=first,lastNs=first,total=0n,count=0;
    for(const timing of timings){
        lastNs=timing.durationNs;total+=lastNs;count++;
        if(lastNs<minNs)minNs=lastNs;if(lastNs>maxNs)maxNs=lastNs;
    }
    return {lastNs,meanNs:rational(total,BigInt(count)),minNs,maxNs,samples:count};
}
export type ProfileSort='directory'|'last'|'mean'|'min'|'max';
export interface ProfileRow {readonly key:HistoryKey;readonly summary:ProfileSummary}
const compareBig=(a:bigint,b:bigint)=>a<b?-1:a>b?1:0;
function compareSummary(order:ProfileSort,a:ProfileSummary,b:ProfileSummary):number{
    switch(order){
        case 'directory':return 0;
        case 'last':return compareBig(b.lastNs,a.lastNs);
        case 'min':return compareBig(b.minNs,a.minNs);
        case 'max':return compareBig(b.maxNs,a.maxNs);
        case 'mean':return compareBig(b.meanNs.numerator*a.meanNs.denominator,a.meanNs.numerator*b.meanNs.denominator);
    }
}
export function profileRows(order:ProfileSort,series:HistorySeries<ProfileRecord>):readonly ProfileRow[]{
    return series.map(({key,samples})=>({key,summary:summariseProfile(samples)}))
        .sort((a,b)=>compareSummary(order,a.summary,b.summary)||compareKey(a.key,b.key));
}

/** Recent per-module timings; project, script and step are independent series.
 * Workspace executions and legacy observations without ownership are not estimates. */
export function moduleProfileEstimates(records:readonly ProfileRecord[]):readonly {project:string;module:string;script:string;step:number;durationMs:number}[]{
    const series=new Map<string,ProfileRecord[]>();
    for(const r of records){
        const a=r.attribution;
        if(!a?.module||!Number.isFinite(r.durationNs)||r.durationNs<0)continue;
        const key=JSON.stringify([a.project,a.module,r.script,r.step]);
        const group=series.get(key)??[];group.push(r);series.set(key,group);
    }
    return [...series].sort(([a],[b])=>compare(a,b)).map(([,group])=>{
        group.sort((a,b)=>compareTime(a.finishedAt,b.finishedAt)||compare(a.session,b.session)||compare(a.instance,b.instance));
        const latest=group.at(-1)!;
        const times=group.slice(-5).map(r=>r.durationNs/1e6).sort((a,b)=>a-b);
        const mid=Math.floor(times.length/2),durationMs=times.length%2?times[mid]!:(times[mid-1]!+times[mid]!)/2;
        return {project:latest.attribution!.project,module:latest.attribution!.module!,script:latest.script,step:latest.step,durationMs};
    });
}
