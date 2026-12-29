import {bandLabels,fileBandLabels,categories,componentName,groupComplexity,lengthThresholds,summarizeComplexity,
    complexitySize,complexityRates,perHundred,cyclomaticThreshold} from '@laoban/code-complexity';
import type {ComplexityEvidence,ComplexityMetric,ComplexityModule,MeasuredFile,ComplexitySummary} from '@laoban/code-complexity';
import {compileSelection,matchesSelectionFields} from '@laoban/module-discovery';
import type {ModuleSelection} from '@laoban/module-discovery';
import {errors,mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';

export function complexityReport(evidence:ComplexityEvidence,modules:readonly ComplexityModule[],declared:readonly string[]){
    const components=new Set([...declared.map(componentName),...modules.map(m=>componentName(m.component))]);
    if(!components.size)components.add('@unassigned');
    return {...evidence,
        components:groupComplexity(evidence.files,f=>componentName(f.component),components),
        modules:groupComplexity(evidence.files,f=>f.module,modules.map(m=>m.name)),
        workspace:categories.map(category=>({category,name:'workspace',summary:summarizeComplexity(evidence.files.filter(f=>f.category===category))}))
    };
}
type Report=ReturnType<typeof complexityReport>;
export interface ComplexityReportOptions {readonly by?:string;readonly top?:string;readonly component?:string;readonly module?:string;readonly json?:boolean}
export interface ComplexityPresentation {readonly by:'component'|'module';readonly top:number;readonly selection:ModuleSelection}
export function complexityPresentation(options:ComplexityReportOptions):ErrorsOr<ComplexityPresentation>{
    const by=options.by??'component',top=options.top===undefined?5:Number(options.top);
    if(by!=='component'&&by!=='module')return errors('Expected component or module for --by');
    if(options.top!==undefined&&(!/^\d+$/.test(options.top)||!Number.isSafeInteger(top)))return errors('Expected a nonnegative integer for --top');
    if(options.json&&[options.by,options.top,options.module,options.component].some(x=>x!==undefined))
        return errors('--by, --top, --module and --component are text presentation options; --json always includes complete evidence');
    return mapErrorsOr(compileSelection(options),selection=>({by,top,selection}));
}
const defaultPresentation:ComplexityPresentation={by:'component',top:5,selection:{module:undefined,component:undefined,project:undefined,folder:undefined}};
const labels:Record<ComplexityMetric,string>={
    'if-statements':'IF','switch-statements':'SWITCH','file-length':'FILES >300',
    'function-length':'FN >10','react-function-length':'REACT >30','cyclomatic-complexity':'CC EXCESS >10'
};
function table(rows:readonly string[][]):string{
    const widths=rows[0]!.map((_,i)=>Math.max(...rows.map(r=>r[i]!.length)));
    return rows.map(row=>row.map((cell,i)=>i===0?cell.padEnd(widths[i]!):cell.padStart(widths[i]!)).join('  ')).join('\n');
}
interface Hotspot {readonly value:number;readonly location:string}
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
function rankedHotspots(items:readonly Hotspot[],threshold:number,count:number):Hotspot[]{
    return [...items].filter(x=>x.value>threshold).sort((a,b)=>b.value-a.value||compare(a.location,b.location)).slice(0,count);
}
function top(items:readonly Hotspot[],threshold:number,count:number):string{
    return rankedHotspots(items,threshold,count).map(x=>'  '+x.value+'  '+x.location).join('\n')||'  none';
}
const fileHotspots=(files:readonly MeasuredFile[],field:'lines'|'ifStatements'|'switchStatements')=>
    files.map(f=>({value:f[field],location:f.file}));
const functionHotspots=(files:readonly MeasuredFile[],field:'lines'|'ifStatements'|'switchStatements'|'cyclomaticComplexity',react?:boolean)=>
    files.flatMap(f=>f.functions.filter(fn=>react===undefined||fn.react===react).map(fn=>({
        value:fn[field],location:f.file+':'+fn.line+':'+fn.column+' '+fn.name
    })));
interface HotspotList {readonly label:string;readonly threshold:number;readonly items:readonly Hotspot[]}
function hotspots(files:readonly MeasuredFile[],metric:ComplexityMetric):readonly HotspotList[]{
    const branch=(field:'ifStatements'|'switchStatements')=>[
        {label:labels[metric]+' by file',threshold:0,items:fileHotspots(files,field)},
        {label:labels[metric]+' by function (direct)',threshold:0,items:functionHotspots(files,field)}
    ];
    const lists:Record<ComplexityMetric,()=>readonly HotspotList[]>={
        'if-statements':()=>branch('ifStatements'),
        'switch-statements':()=>branch('switchStatements'),
        'file-length':()=>[{label:labels[metric],threshold:lengthThresholds.file,items:fileHotspots(files,'lines')}],
        'function-length':()=>[{label:labels[metric],threshold:lengthThresholds.function,items:functionHotspots(files,'lines',false)}],
        'react-function-length':()=>[{label:labels[metric],threshold:lengthThresholds.react,items:functionHotspots(files,'lines',true)}],
        'cyclomatic-complexity':()=>[{label:'cyclomatic complexity >'+cyclomaticThreshold+' by function',threshold:cyclomaticThreshold,items:functionHotspots(files,'cyclomaticComplexity')}]
    };
    return lists[metric]();
}
export function selectedComplexityHotspots(files:readonly MeasuredFile[],enabled:readonly ComplexityMetric[],count:number){
    return categories.flatMap(category=>enabled.flatMap(metric=>hotspots(files.filter(f=>f.category===category),metric)
        .flatMap(list=>rankedHotspots(list.items,list.threshold,count).map(item=>({...item,category,metric,label:list.label})))));
}
const formatRate=(n:number|null)=>n===null?'—':n.toFixed(2);
function rateCells(s:ComplexitySummary,enabled:readonly ComplexityMetric[]):string[]{
    const size=complexitySize(s);
    return complexityRates.filter(r=>enabled.includes(r.name)).map(r=>formatRate(perHundred(s.metrics[r.name],size[r.denominator])));
}

/** Publish sizes, not ratios or duplicate workspace totals. No new policies. */
export function complexityContextMetrics(report:Report):Readonly<Record<string,number>>{
    return report.errors.length?{}:Object.fromEntries(report.components.flatMap(g=>
        Object.entries(complexitySize(g.summary)).map(([name,n])=>['complexity-size.'+name+'.'+g.category+':'+g.name,n])));
}
export function renderComplexityReport(report:Report,enabled:readonly ComplexityMetric[],
                                       presentation:ComplexityPresentation=defaultPresentation,modules:readonly ComplexityModule[]=[]):string{
    const {by,top:count,selection}=presentation;
    const filtered=selection.module!==undefined||selection.component!==undefined;
    const selected=modules.filter(m=>matchesSelectionFields(selection,m.name,m.component,null,m.directory));
    const names=new Set(selected.map(m=>m.name));
    const files=filtered?report.files.filter(f=>names.has(f.module)):report.files;
    const groups=filtered?groupComplexity(files,by==='module'?f=>f.module:f=>componentName(f.component),
        selected.map(m=>by==='module'?m.name:componentName(m.component))):by==='module'?report.modules:report.components;
    const out=['Complexity measurements (source indicators; not an enforcement verdict)'];
    const showCyclomatic=enabled.includes('cyclomatic-complexity');
    if(filtered)out.push('Selected complexity presentation only; enforcement and recording cover the complete workspace.',
        ...(selected.length?[]:['No modules match the selection.']));
    if(report.errors.length)out.push('Incomplete acquisition: '+report.errors.length+' error(s); observed values only.');
    for(const category of categories){
        const members=files.filter(f=>f.category===category),total=summarizeComplexity(members);
        const rows=[...groups.filter(g=>g.category===category),{name:filtered?'SELECTED TOTAL':'TOTAL',summary:total}];
        out.push('',category.toUpperCase(),table([
            [by.toUpperCase(),'FILES','LINES','FUNCTIONS',...enabled.map(m=>labels[m]),...(showCyclomatic?['FN CC >'+cyclomaticThreshold]:[])],
            ...rows.map(({name,summary:s})=>[name,String(s.files),String(s.lines),String(s.functions),...enabled.map(m=>String(s.metrics[m])),...(showCyclomatic?[String(s.cyclomaticOverThreshold)]:[])])
        ]),table([
            [by.toUpperCase(),...complexityRates.filter(r=>enabled.includes(r.name)).map(r=>r.label)],
            ...rows.map(({name,summary:s})=>[name,...rateCells(s,enabled)])
        ]));
        if(enabled.includes('file-length'))
            out.push('File length bands: '+fileBandLabels.map((label,i)=>label+': '+total.fileBands[i]).join('  '));
        if(enabled.includes('function-length')||enabled.includes('react-function-length'))
            out.push('Function length bands (all functions): '+bandLabels.map((label,i)=>label+': '+total.functionBands[i]).join('  '));
        if(count)for(const metric of enabled)for(const list of hotspots(members,metric))
            out.push('Top '+count+' '+list.label+':',top(list.items,list.threshold,count));
    }
    return out.join('\n')+'\n';
}
