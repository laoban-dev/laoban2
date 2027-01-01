import {complexityRates,perHundred} from '@laoban/code-complexity';
import {isDocumentObject} from '@laoban/config-discovery';
import type {LocalFileAccess} from '@laoban/config-discovery';
import {errors,isValue,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {formatGitSnapshot,isGitSnapshot} from '@laoban/module-discovery';
import type {GitSnapshot} from '@laoban/module-discovery';
import {compareTime,latestMetricSession,readSessionRecord} from '@laoban/session';
import type {SessionHistoryRecord,StatusRecord} from '@laoban/session';
import {invocationGit} from './session-git';
import {historyTable} from './history-format';

type Counts=Readonly<Record<string,number>>;
interface QualitySample {
    readonly session:string;readonly invocationId?:string;readonly project:string|null;readonly finishedAt:string;
    readonly metrics:Counts;readonly succeeded:boolean;readonly git:GitSnapshot|null;readonly endGit:GitSnapshot|null;
    readonly verifiedRevision:string|null;
}
interface ComparisonRow {readonly metric:string;readonly previous:number|null;readonly current:number|null;readonly delta:number|null}
export interface QualityComparison {
    readonly current:QualitySample;
    readonly previous:QualitySample|null;
    readonly counts:readonly ComparisonRow[];
    readonly rates:readonly ComparisonRow[];
    readonly reason?:string;
}
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const recorded=(metrics:Counts,key:string)=>Object.hasOwn(metrics,key)?metrics[key]!:null;
const cleanRevision=(git:GitSnapshot|null)=>git?.kind==='repository'&&!git.dirty?git.commitSha:null;
function endGit(record:SessionHistoryRecord|null):GitSnapshot|null{
    const end=record?.completionMetadata;
    return isDocumentObject(end)&&isGitSnapshot(end.git)?end.git:null;
}
function sampleOf(record:StatusRecord,outer:SessionHistoryRecord|null,invocation:SessionHistoryRecord|null):QualitySample{
    const git=invocationGit(invocation?.invocation)??null,end=endGit(invocation)??endGit(outer);
    const revision=cleanRevision(git);
    const verifiedRevision=record.succeeded&&outer?.succeeded===true&&invocation?.succeeded===true&&revision!==null&&revision===cleanRevision(end)?revision:null;
    return {session:record.session,...(record.invocationId===undefined?{}:{invocationId:record.invocationId}),
        project:record.attribution?.project??null,finishedAt:record.finishedAt,metrics:record.metrics??{},succeeded:record.succeeded,git,endGit:end,verifiedRevision};
}
function qualityRecords(statuses:readonly StatusRecord[]):readonly StatusRecord[]{
    return statuses.filter(r=>r.metrics!==undefined&&r.attribution?.module===null);
}
async function readSample(files:LocalFileAccess,root:string,record:StatusRecord):Promise<QualitySample>{
    const access={paths:files.paths,inspect:files.inspectEntry??files.inspect,readBytes:files.readBytes};
    const read=async(id?:string)=>{
        const result=await readSessionRecord(access,root,record.session,id);
        return isValue(result)?result.value:null;
    };
    const outer=await read();
    const invocation=record.invocationId===undefined?outer:await read(record.invocationId);
    return sampleOf(record,outer,invocation);
}
const metricKeys=(a:Counts,b:Counts)=>[...new Set([...Object.keys(a),...Object.keys(b)])].sort(compare);
const row=(metric:string,previous:number|null,current:number|null):ComparisonRow=>({
    metric,previous,current,delta:previous===null||current===null?null:current-previous
});
/** Derived display totals only when both samples cover the same disjoint
 * component scopes for that metric. Never add workspace rollups to history. */
function commonTotals(previous:Counts,current:Counts):[Counts,Counts]{
    const groups=new Map<string,string[]>();
    for(const key of metricKeys(previous,current)){
        const match=/^(complexity(?:-size)?\.[^.]+\.(?:production|test):).+$/.exec(key);
        if(!match)continue;
        const prefix=match[1]!,members=groups.get(prefix)??[];
        members.push(key);groups.set(prefix,members);
    }
    const totals=(sample:Counts)=>Object.fromEntries([...groups].flatMap(([prefix,keys])=>
        keys.every(key=>Object.hasOwn(previous,key)&&Object.hasOwn(current,key))?
            [[prefix+'@workspace-total',keys.reduce((sum,key)=>sum+sample[key]!,0)]]:[]));
    return [{...previous,...totals(previous)},{...current,...totals(current)}];
}
/** Compare disjoint scopes as recorded. Missing evidence is not zero, and
 * rates are calculated from each side's own additive denominators. */
export function compareQualityCounts(previous:Counts,current:Counts):{counts:ComparisonRow[];rates:ComparisonRow[]}{
    const [a,b]=commonTotals(previous,current),keys=metricKeys(a,b);
    const counts=keys.map(key=>row(key,recorded(a,key),recorded(b,key)));
    const rates=keys.flatMap(key=>complexityRates.flatMap(rate=>{
        const prefix='complexity.'+rate.name+'.',denominator='complexity-size.'+rate.denominator+'.'+key.slice(prefix.length);
        if(!key.startsWith(prefix))return [];
        const total=key.endsWith(':@workspace-total');
        const scopes=(m:Counts,p:string)=>Object.keys(m).filter(k=>k.startsWith(p)).map(k=>k.slice(p.length)).sort(compare).join('\0');
        const category=key.slice(prefix.length).split(':',1)[0]!;
        const sameCoverage=!total||[previous,current].every(m=>scopes(m,prefix+category+':')===scopes(m,'complexity-size.'+rate.denominator+'.'+category+':'));
        return [row(key+' '+rate.unit,sameCoverage?perHundred(a[key],a[denominator]):null,sameCoverage?perHundred(b[key],b[denominator]):null)];
    }));
    return {counts,rates};
}
/** Select the same single measurement for history comparison and read-only
 * health summaries; do not scan earlier sessions or run a new measurement. */
export async function latestQualitySample(files:LocalFileAccess,root:string,statuses:readonly StatusRecord[],session?:string):Promise<ErrorsOr<QualitySample>>{
    const id=session??latestMetricSession(statuses);
    const candidates=qualityRecords(statuses).filter(r=>r.session===id);
    if(candidates.length!==1)return errors((id??'No session')+': expected exactly one workspace quality measurement; found '+candidates.length);
    return value(await readSample(files,root,candidates[0]!));
}
/** One observed quality report per session. Summing repeated workspace
 * snapshots would fabricate a regression. Automatic baselines require a
 * successful, clean, unchanged recorded revision, not just a commit label. */
export async function compareQualityHistory(files:LocalFileAccess,root:string,statuses:readonly StatusRecord[],
                                            session?:string,against?:string):Promise<ErrorsOr<QualityComparison>>{
    const selected=await latestQualitySample(files,root,statuses,session);
    if(!isValue(selected))return selected;
    const current=selected.value,id=current.session,records=qualityRecords(statuses);
    const older=records.filter(r=>r.session!==id&&r.attribution?.project===current.project&&compareTime(r.finishedAt,current.finishedAt)<0)
        .sort((a,b)=>compareTime(b.finishedAt,a.finishedAt)||compare(b.session,a.session));
    if(against!==undefined){
        const matching=older.filter(r=>r.session===against);
        if(matching.length!==1||records.filter(r=>r.session===against).length!==1)return errors(against+': expected exactly one earlier workspace quality measurement in the same project; found '+matching.length);
        const previous=await readSample(files,root,matching[0]!);
        return value({current,previous,...compareQualityCounts(previous.metrics,current.metrics)});
    }
    const duplicates=new Map<string,number>();
    for(const record of records)duplicates.set(record.session,(duplicates.get(record.session)??0)+1);
    for(const record of older.filter(r=>duplicates.get(r.session)===1)){
        const previous=await readSample(files,root,record);
        if(previous.verifiedRevision!==null&&previous.verifiedRevision!==cleanRevision(current.git))
            return value({current,previous,...compareQualityCounts(previous.metrics,current.metrics)});
    }
    return value({current,previous:null,counts:[],rates:[],reason:'No earlier distinct verified revision with a single recorded quality measurement. Use --against to compare an explicit earlier session.'});
}
const decimal=(n:number|null,places:number)=>n===null?'—':places?n.toFixed(places):String(n);
const delta=(n:number|null,places:number)=>n===null?'—':(n>0?'+':'')+decimal(n,places);
function comparisonTable(rows:readonly ComparisonRow[],places:number):string{
    return historyTable([['METRIC / SCOPE','PREVIOUS','CURRENT','CHANGE'],
        ...rows.map(r=>[r.metric,decimal(r.previous,places),decimal(r.current,places),delta(r.delta,places)])],i=>i>0);
}
function describe(label:string,s:QualitySample):string{
    return label+': '+s.session+(s.invocationId?' / '+s.invocationId:'')+'\n'
        +(s.git?formatGitSnapshot(s.git):'Git: not recorded')+'\n'
        +'Revision evidence: '+(s.verifiedRevision?'verified '+s.verifiedRevision.slice(0,12):'not verified')+
        '; quality measurement '+(s.succeeded?'passed':'failed')+'\n';
}
export function renderQualityComparison(root:string,result:QualityComparison,json:boolean):string{
    if(json)return JSON.stringify({root,...result})+'\n';
    const title=describe('Current',result.current);
    if(!result.previous)return title+result.reason+'\n';
    return title+describe('Previous',result.previous)+'\nCounts (— = missing evidence)\n'+comparisonTable(result.counts,0)
        +(result.rates.length?'\nRates (change in rate units; — = missing or zero denominator)\n'+comparisonTable(result.rates,2):'');
}
