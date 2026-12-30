import {componentName,perHundred} from '@laoban/code-complexity';
import type {ComplexityGroup,ComplexityMetric} from '@laoban/code-complexity';
import type {ArchitectureModule,ArchitectureReport,Violation} from '@laoban/architecture';
import {configuredMetrics,metricDecisionMessage} from '@laoban/quality-metrics';
import type {MetricsConfig,MetricDecision,Enforcement} from '@laoban/quality-metrics';
import {compileSelection} from '@laoban/module-discovery';
import type {ModuleSelection} from '@laoban/module-discovery';
import {errors} from '@laoban/errors';
import {reportOutcome} from '@laoban/command-support';
import type {ExecutionContext} from '@laoban/observability';
import {architectureModules,collectQuality,loadQualitySettings} from './quality-command';
import type {QualityResult,QualityServices} from './quality-command';
import {selectedComplexityHotspots} from './complexity-report';
import type {complexityReport} from './complexity-report';

export interface QualityStatusOptions {
    readonly directory?:string;readonly component?:string;readonly module?:string;
    readonly top?:string;readonly json?:boolean;readonly color?:boolean;readonly full?:boolean;
}
type Category='production'|'test';
type ComplexityReport=ReturnType<typeof complexityReport>;
interface Column {
    readonly family:string;readonly metric:string;readonly label:string;
    readonly enforcement:Enforcement;readonly category?:Category;
}
type CellState='pass'|'warning'|'error'|'unknown'|'na';
interface Cell {readonly actual?:number;readonly limit?:number;readonly state:CellState}
interface Size {readonly files:number;readonly lines:number;readonly functions:number;readonly ccPer100:number|null}
interface Row {readonly name:string;readonly component?:string;readonly modules:number;readonly cells:readonly Cell[];readonly production:Size|undefined;readonly test:Size|undefined}
const labels:Readonly<Record<string,string>>={
    components:'Deps','publish-dependency':'Publish','no-classes':'Classes','no-implementation-inheritance':'Inheritance',
    membership:'Membership','role-dependency':'Roles',hexagonal:'Hexagonal','language-conformance':'Language','cyclomatic-complexity':'CC excess',
    'if-statements':'IF','switch-statements':'Switch','file-length':'Files >300','function-length':'Fn >10','react-function-length':'React >30'
};
const categories=['production','test'] as const;
const displayLabel=(metric:string)=>labels[metric]??metric;
function columnsFor(config:MetricsConfig,full:boolean):Column[]{
    return configuredMetrics(config).filter(({setting,metric})=>setting.enforcement!=='ignore'&&
        (full||setting.enforcement!=='monitor'||metric==='cyclomatic-complexity')).flatMap(({family,metric,setting})=>{
        const base={family,metric,enforcement:setting.enforcement};
        return family==='architecture'?[{...base,label:displayLabel(metric)}]:
            categories.map(category=>({...base,category,label:(category==='production'?'Prod ':'Test ')+displayLabel(metric)}));
    });
}
const scopeFor=(column:Column,name:string)=>column.category?column.category+':'+name:name;
const sameMetric=(column:Column,decision:MetricDecision)=>column.family===decision.family&&column.metric===decision.metric;
function componentCell(result:QualityResult,column:Column,name:string):Cell{
    if(name==='@workspace'&&column.category)return {state:'na'};
    const decision=result.decisions.find(d=>sameMetric(column,d)&&d.scope===scopeFor(column,name));
    if(!decision||decision.actual===undefined)return {state:'unknown'};
    return {actual:decision.actual,...(column.enforcement==='ratchet'?{limit:decision.limit}:{}),state:decision.status};
}
function moduleCell(result:QualityResult,column:Column,name:string,architecture:ArchitectureReport|undefined,complexity:ComplexityReport|undefined):Cell{
    const measurement=result.measurements[column.family]?.[column.metric];
    if(!measurement||measurement.errors?.length)return {state:'unknown'};
    const actual=column.family==='architecture'?
        architecture?.violations.filter(v=>v.module===name&&v.policy===column.metric&&v.code!=='acquisition-failed').length:
        complexity?.modules.find(g=>g.name===name&&g.category===column.category)?.summary.metrics[column.metric as ComplexityMetric];
    return actual===undefined?{state:'unknown'}:{actual,state:actual===0?'pass':'warning'};
}
function size(groups:readonly ComplexityGroup[]|undefined,name:string,category:Category,ccEnabled:boolean):Size|undefined{
    const summary=groups?.find(g=>g.name===name&&g.category===category)?.summary;
    if(!summary)return undefined;
    return {files:summary.files,lines:summary.lines,functions:summary.functions,
        ccPer100:ccEnabled?perHundred(summary.metrics['cyclomatic-complexity'],summary.functions):null};
}
const selectedName=(pattern:RegExp|undefined,name:string)=>!pattern||pattern.test(name);
const scopeMatches=(selection:ModuleSelection,name:string)=>selectedName(selection.component,name);
function selectedModules(modules:readonly ArchitectureModule[],selection:ModuleSelection):ArchitectureModule[]{
    return modules.filter(m=>scopeMatches(selection,componentName(m.component))&&selectedName(selection.module,m.name));
}
function ratchetImprovements(decisions:readonly MetricDecision[]){
    return decisions.filter(d=>d.enforcement==='ratchet'&&d.actual!==undefined&&d.limit!==undefined&&d.actual<d.limit)
        .map(d=>({family:d.family,metric:d.metric,scope:d.scope!,actual:d.actual!,baseline:d.limit!,improvement:d.limit!-d.actual!}));
}

/** Projection only. All evidence is produced by the existing workspace collector;
 * module counts are observations, never invented module enforcement budgets. */
export function projectQualityStatus(result:QualityResult,config:MetricsConfig,modules:readonly ArchitectureModule[],
                                     declared:readonly string[],selection:ModuleSelection,top:number,full=false){
    // These two evidence values are produced by collectQuality's family collectors,
    // not loaded from external JSON. Missing families have no evidence.
    const architecture=result.evidence.architecture as ArchitectureReport|undefined;
    const complexity=result.evidence.complexity as ComplexityReport|undefined;
    const completeComplexity=complexity?.errors.length?undefined:complexity;
    const columns=columnsFor(config,full);
    const ccEnabled=columns.some(c=>c.metric==='cyclomatic-complexity');
    const selected=selectedModules(modules,selection),names=new Set(selected.map(m=>m.name));
    const detail=selection.component!==undefined||selection.module!==undefined;
    const componentNames=new Set([...declared.map(componentName),...modules.map(m=>componentName(m.component)),
        ...Object.keys(result.measurements.architecture??{}).flatMap(metric=>Object.keys(result.measurements.architecture![metric]!.values))]);
    if(!componentNames.size&&complexity)componentNames.add('@unassigned');
    const componentRows:Row[]=[...componentNames].sort().filter(name=>scopeMatches(selection,name)&&
        (!selection.module||selected.some(m=>componentName(m.component)===name))).map(name=>({
        name,modules:modules.filter(m=>componentName(m.component)===name).length,
        cells:columns.map(c=>componentCell(result,c,name)),
        production:size(completeComplexity?.components,name,'production',ccEnabled),
        test:size(completeComplexity?.components,name,'test',ccEnabled)
    }));
    const moduleRows:Row[]=detail?selected.map(m=>({
        name:m.name,component:componentName(m.component),modules:1,
        cells:columns.map(c=>moduleCell(result,c,m.name,architecture,complexity)),
        production:size(completeComplexity?.modules,m.name,'production',ccEnabled),
        test:size(completeComplexity?.modules,m.name,'test',ccEnabled)
    })): [];
    const hotspotMetrics=(['cyclomatic-complexity','file-length','function-length'] as const).filter(metric=>
        config.complexity?.[metric]!==undefined&&config.complexity[metric]!.enforcement!=='ignore');
    const decisionWarnings=new Set(result.decisions.filter(d=>d.status==='warning'||d.reason!==undefined).map(metricDecisionMessage));
    const acquisitionWarnings=result.warnings.filter(w=>!decisionWarnings.has(w));
    const findings=(architecture?.violations??[]).filter(v=>v.module===undefined?scopeMatches(selection,'@workspace')&&!selection.module:names.has(v.module));
    return {status:result.status,columns,components:componentRows,modules:moduleRows,detail,
        improvements:ratchetImprovements(result.decisions),
        problems:result.decisions.filter(d=>d.status==='error'||d.reason!==undefined),
        warnings:result.warnings,acquisitionWarnings,errors:result.errors,
        hotspots:detail?selectedComplexityHotspots((complexity?.files??[]).filter(f=>names.has(f.module)),hotspotMetrics,top):[],
        findings:detail?findings.slice(0,top):[], findingCount:detail?findings.length:0};
}
type Status=ReturnType<typeof projectQualityStatus>;
const shown=(cell:Cell)=>cell.actual===undefined?(cell.state==='na'?'—':'?'):
    String(cell.actual)+(cell.limit===undefined?'':'/'+cell.limit)+(cell.state==='error'?'!':'');
const rate=(s:Size|undefined)=>s?.ccPer100==null?'—':s.ccPer100.toFixed(2);
const count=(n:number|undefined)=>n===undefined?'—':String(n);
const colors:Record<CellState,string>={pass:'32',warning:'33',error:'31',unknown:'35',na:'90'};
const paint=(text:string,state:CellState|undefined,enabled:boolean)=>enabled&&state?'\u001b['+colors[state]+'m'+text+'\u001b[0m':text;
interface TextCell {readonly text:string;readonly state?:CellState}
const plain=(text:string):TextCell=>({text});
function table(rows:readonly TextCell[][],color:boolean):string{
    const widths=rows[0]!.map((_,i)=>Math.max(...rows.map(row=>row[i]!.text.length)));
    return rows.map(row=>row.map((cell,i)=>paint(i===0?cell.text.padEnd(widths[i]!):cell.text.padStart(widths[i]!),
        cell.state,color)).join('  ').trimEnd()).join('\n');
}
function matrix(rows:readonly Row[],columns:readonly Column[],detail:boolean,color:boolean):string{
    return table([
        [plain(detail?'MODULE':'COMPONENT'),plain(detail?'COMPONENT':'MODULES'),...columns.map(c=>plain(c.label))],
        ...rows.map(row=>[plain(row.name),plain(detail?row.component!:String(row.modules)),
            ...row.cells.map((c,i)=>({text:shown(c),state:columns[i]!.enforcement==='monitor'&&c.state==='pass'?'na' as const:c.state}))])
    ],color);
}
function densityTable(rows:readonly Row[]):string{
    return table([
        ['NAME','PROD FILES','PROD LINES','PROD FN','PROD CC/100 FN','TEST FILES','TEST LINES','TEST FN','TEST CC/100 FN'].map(plain),
        ...rows.map(r=>[r.name,count(r.production?.files),count(r.production?.lines),count(r.production?.functions),rate(r.production),
            count(r.test?.files),count(r.test?.lines),count(r.test?.functions),rate(r.test)].map(plain))
    ],false);
}
const location=(v:Violation)=>[v.file,v.line].filter(x=>x!==undefined).join(':');
export function renderQualityStatus(view:Status,color=false):string{
    const rows=view.detail?view.modules:view.components;
    const lines=['Quality status: '+(view.status?'PASS':'FAIL')+' (whole workspace)'];
    if(!view.columns.length)lines.push('No active quality debt metrics configured.');
    else lines.push('',matrix(view.components,view.columns,false,color),
        'Ratchets shown as actual/limit; ! regression or gate failure; ? unavailable; — not applicable.');
    if(view.detail)lines.push('',rows.length?matrix(rows,view.columns,true,color):'No modules match the selection.',
        'Module counts are observations; component limits remain authoritative.');
    if(rows.some(r=>r.production||r.test))lines.push('','Size and complexity density',densityTable(rows));
    if(view.improvements.length)lines.push('','Ratchet improvements available (whole workspace):',
        ...view.improvements.map(x=>'  '+x.metric+' ['+x.scope+']: '+x.baseline+' -> '+x.actual));
    if(view.problems.length)lines.push('','Quality issues:',...view.problems.map(p=>'  '+metricDecisionMessage(p)));
    if(view.acquisitionWarnings.length)lines.push('','Acquisition warnings:',...view.acquisitionWarnings.map(w=>'  '+w));
    if(view.detail&&view.hotspots.length)lines.push('','Complexity hotspots (observed):',
        ...view.hotspots.map(h=>'  '+h.category+'  '+h.label+': '+h.value+'  '+h.location));
    if(view.detail&&view.findings.length)lines.push('','Architecture findings (showing '+view.findings.length+' of '+view.findingCount+'):',
        ...view.findings.map(v=>'  '+v.policy+'/'+v.code+' '+location(v)+' '+v.message));
    if(!view.detail){
        const examples=view.components.filter(row=>row.modules>0&&/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(row.name));
        const example=examples.find(row=>row.name==='cli')??examples[0];
        lines.push('',example?'Inspect a component: laoban admin quality status --component '+example.name:
            'Inspect a component with: laoban admin quality status --component <pattern>');
    }
    return lines.join('\n')+'\n';
}
export async function qualityStatusCommand(context:ExecutionContext,services:QualityServices,options:QualityStatusOptions):Promise<void>{
    const selection=reportOutcome(compileSelection(options),services.error);
    const top=options.top===undefined?5:Number(options.top);
    if(!Number.isSafeInteger(top)||top<0||options.top!==undefined&&!/^\d+$/.test(options.top))
        reportOutcome(errors('Expected a nonnegative integer for --top'),services.error);
    const workspace=reportOutcome(await services.loadWorkspace(options.directory??services.cwd()),services.error);
    const settings=reportOutcome(await loadQualitySettings(workspace,services),services.error);
    const {result}=await collectQuality(workspace,settings.config,settings,services);
    const view=projectQualityStatus(result,settings.config,architectureModules(workspace),[...workspace.projects[0].componentDefinitions.keys()],selection,top,options.full);
    context.output(options.json?JSON.stringify(view)+'\n':renderQualityStatus(view,options.color));
    if(!result.status)reportOutcome(errors('Quality status: workspace check failed'),services.error);
}
