import {isValue,value} from '@laoban/errors';
import {acquireSourceEvidence,discoverModuleSources,readSourceFacts} from '@laoban/source-analysis';
import type {ComplexityLanguage,FileComplexity,SourceCategory,SourceFiles,SourceOwner} from '@laoban/source-analysis';
import type {MetricDefinition,MetricMeasurement} from '@laoban/quality-metrics';

export const lengthThresholds={file:300,function:10,react:30} as const;
export const cyclomaticThreshold=10;
const count:MetricDefinition={direction:'lower',target:0,kind:'count'};
export const complexityDefinitions={
    'if-statements':count,'switch-statements':count,'file-length':count,'function-length':count,'react-function-length':count,
    'cyclomatic-complexity':count
};
export type ComplexityMetric=keyof typeof complexityDefinitions;
export interface ComplexityModule extends SourceOwner {readonly component:string|null;readonly language:string|null}
export interface MeasuredFile extends FileComplexity {
    readonly module:string;readonly component:string|null;readonly category:SourceCategory;
}
export interface ComplexityEvidence {
    readonly thresholds:typeof lengthThresholds;
    readonly cyclomaticThreshold:typeof cyclomaticThreshold;
    readonly files:readonly MeasuredFile[];
    readonly errors:readonly string[];
    readonly warnings:readonly string[];
}
export async function acquireComplexity(root:string,modules:readonly ComplexityModule[],sources:SourceFiles,
                                        languages:ReadonlyMap<string,ComplexityLanguage>):Promise<ComplexityEvidence>{
    const files:MeasuredFile[]=[],problems:string[]=[],warnings:string[]=[];
    const discovered=await discoverModuleSources(root,modules,sources);
    warnings.push(...discovered.warnings??[]);
    if(!isValue(discovered))return {thresholds:lengthThresholds,cyclomaticThreshold,files,errors:discovered.errors,warnings};
    for(const module of modules){
        const language=module.language===null?undefined:languages.get(module.language);
        if(!language){problems.push('No complexity acquisition for '+module.name+' ('+(module.language??'<unknown>')+')');continue;}
        for(const {file,relativeFile} of discovered.value.get(module.name)??[]){
            const category=await acquireSourceEvidence('Classify '+file,()=>value(language.classify(relativeFile)));
            if(!isValue(category)){problems.push(...category.errors);continue;}
            if(category.value===undefined)continue;
            const facts=await readSourceFacts(root,file,sources,source=>language.source(source));
            warnings.push(...facts.warnings??[]);
            if(isValue(facts))files.push({...facts.value,module:module.name,component:module.component,category:category.value});
            else problems.push(...facts.errors.map(message=>file+': '+message));
        }
    }
    return {thresholds:lengthThresholds,cyclomaticThreshold,files,errors:problems,warnings};
}

export interface ComplexitySummary {
    readonly files:number;readonly functions:number;readonly reactFunctions:number;readonly lines:number;
    readonly cyclomaticOverThreshold:number;
    readonly metrics:Readonly<Record<ComplexityMetric,number>>;
    readonly functionBands:readonly number[];
    readonly fileBands:readonly number[];
}
export const bandLabels=['1–10','11–20','21–30','31–50','51–100','101+'] as const;
export const fileBandLabels=['0–100','101–200','201–300','301–500','501+'] as const;
const bandLimits=[10,20,30,50,100,Infinity];
const fileBandLimits=[100,200,300,500,Infinity];
function distribution(lengths:readonly number[],limits:readonly number[]):number[]{
    const bands=limits.map(()=>0);
    for(const length of lengths){const i=limits.findIndex(limit=>length<=limit);bands[i]=(bands[i]??0)+1;}
    return bands;
}
export function summarizeComplexity(files:readonly MeasuredFile[]):ComplexitySummary{
    const functions=files.flatMap(f=>f.functions),normal=functions.filter(f=>!f.react),react=functions.filter(f=>f.react);
    const sum=(field:'lines'|'ifStatements'|'switchStatements')=>files.reduce((n,f)=>n+f[field],0);
    return {files:files.length,functions:functions.length,reactFunctions:react.length,lines:sum('lines'),
        cyclomaticOverThreshold:functions.filter(f=>f.cyclomaticComplexity>cyclomaticThreshold).length,metrics:{
        'if-statements':sum('ifStatements'),'switch-statements':sum('switchStatements'),
        'file-length':files.filter(f=>f.lines>lengthThresholds.file).length,
        'function-length':normal.filter(f=>f.lines>lengthThresholds.function).length,
        'react-function-length':react.filter(f=>f.lines>lengthThresholds.react).length,
        'cyclomatic-complexity':functions.reduce((n,f)=>n+Math.max(0,f.cyclomaticComplexity-cyclomaticThreshold),0)
    },functionBands:distribution(functions.map(f=>f.lines),bandLimits),fileBands:distribution(files.map(f=>f.lines),fileBandLimits)};
}
export const categories=['production','test'] as const;
export const componentName=(component:string|null)=>component===null?'@unassigned':component.startsWith('@')?'@component:'+component:component;
export interface ComplexityGroup {
    readonly category:SourceCategory;
    readonly name:string;
    readonly summary:ComplexitySummary;
}
export function groupComplexity(files:readonly MeasuredFile[],key:(file:MeasuredFile)=>string,names:Iterable<string>):ComplexityGroup[]{
    const scopes=[...new Set(names)].sort();
    return categories.flatMap(category=>scopes.map(name=>({category,name,
        summary:summarizeComplexity(files.filter(f=>f.category===category&&key(f)===name))})));
}
/** Only additive, disjoint component/category values enter historical numeric
 * metrics. Raw lengths, bands, module and workspace rollups remain evidence. */
export function complexityMeasurements(evidence:ComplexityEvidence,modules:readonly ComplexityModule[],declared:Iterable<string>,
                                       enabled:readonly ComplexityMetric[]):Readonly<Record<string,MetricMeasurement>>{
    const names=new Set([...Array.from(declared,componentName),...modules.map(m=>componentName(m.component))]);
    if(!names.size)names.add('@unassigned');
    const groups=groupComplexity(evidence.files,f=>componentName(f.component),names);
    return Object.fromEntries(enabled.map(metric=>[metric,{
        values:Object.fromEntries(groups.map(g=>[g.category+':'+g.name,g.summary.metrics[metric]])),
        ...(evidence.errors.length?{errors:evidence.errors}:{})
    }]));
}

export * from './rates';
