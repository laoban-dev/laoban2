import {bandLabels,fileBandLabels,categories,componentName,groupComplexity,lengthThresholds,summarizeComplexity} from '@laoban/code-complexity';
import type {ComplexityEvidence,ComplexityMetric,ComplexityModule,MeasuredFile} from '@laoban/code-complexity';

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
const labels:Record<ComplexityMetric,string>={
    'if-statements':'IF','switch-statements':'SWITCH','file-length':'FILES >300',
    'function-length':'FN >10','react-function-length':'REACT >30'
};
function table(rows:readonly string[][]):string{
    const widths=rows[0]!.map((_,i)=>Math.max(...rows.map(r=>r[i]!.length)));
    return rows.map(row=>row.map((cell,i)=>i===0?cell.padEnd(widths[i]!):cell.padStart(widths[i]!)).join('  ')).join('\n');
}
interface Hotspot {readonly value:number;readonly location:string}
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
function top(items:readonly Hotspot[],threshold:number):string{
    return [...items].filter(x=>x.value>threshold).sort((a,b)=>b.value-a.value||compare(a.location,b.location))
        .slice(0,5).map(x=>'  '+x.value+'  '+x.location).join('\n')||'  none';
}
const fileHotspots=(files:readonly MeasuredFile[],field:'lines'|'ifStatements'|'switchStatements',threshold:number)=>
    top(files.map(f=>({value:f[field],location:f.file})),threshold);
const functionHotspots=(files:readonly MeasuredFile[],react:boolean)=>
    top(files.flatMap(f=>f.functions.filter(fn=>fn.react===react).map(fn=>({
        value:fn.lines,location:f.file+':'+fn.line+':'+fn.column+' '+fn.name
    }))),react?lengthThresholds.react:lengthThresholds.function);
const hotspots:Record<ComplexityMetric,(files:readonly MeasuredFile[])=>string>={
    'if-statements':files=>fileHotspots(files,'ifStatements',0),
    'switch-statements':files=>fileHotspots(files,'switchStatements',0),
    'file-length':files=>fileHotspots(files,'lines',lengthThresholds.file),
    'function-length':files=>functionHotspots(files,false),
    'react-function-length':files=>functionHotspots(files,true)
};
export function renderComplexityReport(report:Report,enabled:readonly ComplexityMetric[]):string{
    const out=['Complexity measurements (length indicators; not an enforcement verdict)'];
    if(report.errors.length)out.push('Incomplete acquisition: '+report.errors.length+' error(s); observed values only.');
    for(const category of categories){
        const files=report.files.filter(f=>f.category===category);
        const groups=report.components.filter(g=>g.category===category);
        const total=report.workspace.find(g=>g.category===category)!;
        out.push('',category.toUpperCase(),table([
            ['COMPONENT','FILES','LINES','FUNCTIONS',...enabled.map(m=>labels[m])],
            ...[...groups,{...total,name:'TOTAL'}].map(({name,summary:s})=>[name,String(s.files),String(s.lines),String(s.functions),...enabled.map(m=>String(s.metrics[m]))])
        ]));
        if(enabled.includes('file-length'))
            out.push('File length bands: '+fileBandLabels.map((label,i)=>label+': '+total.summary.fileBands[i]).join('  '));
        if(enabled.includes('function-length')||enabled.includes('react-function-length'))
            out.push('Function length bands (all functions): '+bandLabels.map((label,i)=>label+': '+total.summary.functionBands[i]).join('  '));
        for(const metric of enabled)out.push('Top 5 '+labels[metric]+':',hotspots[metric](files));
    }
    return out.join('\n')+'\n';
}
