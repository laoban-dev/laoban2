// Generic projection: join measurements by complete observation identity, not
// by a directory name or by whichever profile happens to be newest.
import {compareTime,sameIdentity,elapsedProfiles} from './history';
import type {ObservationAttribution,StatusRecord,ProfileRecord} from './observation';

export type MetricScope='module'|'workspace'|'unknown';
export interface MetricRow {
    readonly directory:string;
    readonly script:string;
    readonly attribution?:ObservationAttribution;
    readonly scope:MetricScope;
    readonly kind:'metrics'|'execution';
    readonly succeeded:boolean;
    readonly attempts:number;
    readonly metrics:Readonly<Record<string,number>>;
    /** Null is incomplete timing evidence, not zero elapsed time. */
    readonly durationNs:bigint|null;
}
export interface MetricTotal {
    readonly script:string;
    readonly scope:MetricScope;
    readonly rows:number;
    readonly metrics:Readonly<Record<string,number>>;
    readonly durationNs:bigint|null;
}
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const scope=(r:StatusRecord):MetricScope=>r.attribution===undefined?'unknown':r.attribution.module===null?'workspace':'module';
const key=(r:StatusRecord)=>JSON.stringify([r.directory,r.script,r.attribution?.project,r.attribution?.module,r.attribution?.component,r.metrics===undefined?'execution':'metrics']);
const identity=(r:StatusRecord|ProfileRecord)=>JSON.stringify([r.session,r.instance]);
/** One latest observed session, NEVER one latest session per module. */
export function latestMetricSession(records:readonly StatusRecord[]):string|undefined{
    return records.reduce<StatusRecord|undefined>((latest,r)=>!latest||compareTime(r.finishedAt,latest.finishedAt)>0||
        compareTime(r.finishedAt,latest.finishedAt)===0&&compare(r.session,latest.session)>0?r:latest,undefined)?.session;
}
function sumMetrics(items:readonly Readonly<Record<string,number>>[]):Readonly<Record<string,number>>{
    const sums=new Map<string,number>();
    for(const item of items)for(const [name,n] of Object.entries(item)){
        const next=(sums.get(name)??0)+n;
        if(!Number.isFinite(next))throw RangeError('Metric sum out of range: '+name);
        sums.set(name,next);
    }
    return Object.fromEntries([...sums].sort(([a],[b])=>compare(a,b)));
}
function sumTimes(items:readonly (bigint|null)[]):bigint|null{
    return items.some(x=>x===null)?null:items.reduce<bigint>((sum,x)=>sum+x!,0n);
}
/** The caller selects one session; never mix sessions in a single summary.
 * Execution rows and extracted metrics remain separate to avoid counting the
 * producer's timing a second time as report time. */
export function metricRows(session:string,status:readonly StatusRecord[],profiles:readonly ProfileRecord[]):readonly MetricRow[]{
    const indexed=new Map(profiles.filter(r=>r.session===session).map(r=>[identity(r),r]));
    const groups=new Map<string,StatusRecord[]>();
    for(const r of status.filter(r=>r.session===session).sort((a,b)=>compare(a.instance,b.instance))){
        const id=key(r),existing=groups.get(id);
        if(existing)existing.push(r);else groups.set(id,[r]);
    }
    return [...groups].sort(([a],[b])=>compare(a,b)).map(([,records])=>{
        const first=records[0]!;
        const timings=records.map(r=>{
            const p=indexed.get(identity(r));return p&&sameIdentity(r,p)?p:null;
        });
        return {directory:first.directory,script:first.script,...(first.attribution?{attribution:first.attribution}:{}),
            scope:scope(first),kind:first.metrics===undefined?'execution':'metrics',
            succeeded:records.every(r=>r.succeeded),attempts:records.length,
            metrics:sumMetrics(records.map(r=>r.metrics??{})),
            durationNs:timings.some(p=>p===null)?null:sumTimes(elapsedProfiles(timings.filter(p=>p!==null)).map(p=>p.durationNs))};
    });
}
/** Sum additive metrics only within the same script and ownership granularity.
 * Workspace results may already include the module results; never add them. */
export function metricTotals(rows:readonly MetricRow[]):readonly MetricTotal[]{
    const groups=new Map<string,MetricRow[]>();
    for(const r of rows.filter(r=>r.kind==='metrics')){
        const id=JSON.stringify([r.script,r.scope]),existing=groups.get(id);
        if(existing)existing.push(r);else groups.set(id,[r]);
    }
    return [...groups].sort(([a],[b])=>compare(a,b)).map(([,records])=>({
        script:records[0]!.script,scope:records[0]!.scope,rows:records.length,
        metrics:sumMetrics(records.map(r=>r.metrics)),durationNs:sumTimes(records.map(r=>r.durationNs))
    }));
}
