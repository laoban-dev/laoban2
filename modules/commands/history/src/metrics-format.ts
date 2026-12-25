import type {MetricRow,MetricTotal} from '@laoban/session';
import {historyTable,formatHistoryDuration} from './history-format';

type NumericMetrics=Readonly<Record<string,number>>;
const preferred=['tests','passed','failed','skipped','todo','cancelled','suites'];
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const rank=(k:string)=>preferred.includes(k)?preferred.indexOf(k):preferred.length;
const columnsOf=(metrics:readonly NumericMetrics[])=>[...new Set(metrics.flatMap(m=>Object.keys(m)))];
const cell=(metrics:NumericMetrics,key:string)=>Object.hasOwn(metrics,key)?String(metrics[key]):'';
const time=(ns:bigint|null)=>ns===null?'':formatHistoryDuration(ns);

// Quality measurements use family.metric.scope. Split only the first two
// separators: component and module names may themselves contain dots.
function scopedKey(key:string):readonly [string,string,string]|undefined{
    const match=/^([^.]+)\.([^.]+)\.(.+)$/.exec(key);
    return match?[match[1]!,match[2]!,match[3]!]:undefined;
}

function scopedTables(title:string,metrics:NumericMetrics):string[]{
    const families=new Map<string,Map<string,Map<string,number>>>();
    for(const [key,value] of Object.entries(metrics)){
        const parsed=scopedKey(key);
        if(!parsed)continue;
        const [family,metric,scope]=parsed;
        let scopes=families.get(family);
        if(!scopes){scopes=new Map();families.set(family,scopes);}
        let measurements=scopes.get(scope);
        if(!measurements){measurements=new Map();scopes.set(scope,measurements);}
        measurements.set(metric,value);
    }
    return [...families].sort(([a],[b])=>compare(a,b)).map(([family,scopes])=>{
        const columns=[...new Set([...scopes.values()].flatMap(m=>[...m.keys()]))].sort(compare);
        return historyTable([[title+' — '+family]])+historyTable([
            ['SCOPE',...columns],
            ...[...scopes].sort(([a],[b])=>compare(a,b)).map(([scope,m])=>[
                scope,...columns.map(k=>m.has(k)?String(m.get(k)):'')
            ])
        ],column=>column>0);
    });
}

/** Keep independent script schemas out of each other's tables. Scoped
 * families are transposed for readability; this never changes aggregation
 * or the underlying recorded numeric values. */
export function renderMetricTables(rows:readonly MetricRow[],totals:readonly MetricTotal[]):string{
    const scripts=[...new Set(rows.map(r=>r.script))].sort(compare);
    return scripts.flatMap(script=>{
        const selected=rows.filter(r=>r.script===script),sums=totals.filter(r=>r.script===script);
        const columns=columnsOf(selected.map(r=>r.metrics)).filter(k=>!scopedKey(k)).sort((a,b)=>rank(a)-rank(b)||compare(a,b));
        const cells=(metrics:NumericMetrics)=>columns.map(k=>cell(metrics,k));
        const labels=['DIRECTORY','SCRIPT','SCOPE','KIND','STATUS'];
        const table=historyTable([
            [...labels,...columns,'TIME'],
            ...selected.map(r=>[r.directory,r.script,r.scope,r.kind,r.succeeded?'passed':'failed',...cells(r.metrics),time(r.durationNs)]),
            ...sums.map(r=>['TOTAL ('+r.rows+')',r.script,r.scope,'cumulative','',...cells(r.metrics),time(r.durationNs)])
        ],column=>column>=labels.length);
        const details=selected.flatMap(r=>{
            const total=sums.find(t=>t.scope===r.scope&&t.rows===1);
            const sameTotal=r.kind==='metrics'&&total!==undefined?' (also TOTAL (1))':'';
            return scopedTables(r.script+' / '+r.scope+' / '+r.directory+sameTotal,r.metrics);
        });
        // One recorded metrics row already is its total; don't print an
        // identical matrix twice. Multi-row totals remain visible separately.
        const cumulative=sums.filter(r=>r.rows>1).flatMap(r=>scopedTables(
            r.script+' / '+r.scope+' / TOTAL ('+r.rows+')',r.metrics));
        return [table,...details,...cumulative];
    }).join('\n');
}
