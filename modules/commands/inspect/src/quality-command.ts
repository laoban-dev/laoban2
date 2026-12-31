import {acquireComplexity,complexityDefinitions,complexityMeasurements} from '@laoban/code-complexity';
import type {ComplexityMetric} from '@laoban/code-complexity';
import {complexityReport,renderComplexityReport,complexityContextMetrics,complexityPresentation} from './complexity-report';
import type {ComplexityReportOptions,ComplexityPresentation} from './complexity-report';
import {acquireAndCheckArchitecture,architectureMeasurements,architectureMetricDefinitions,parseArchitectureConfig,requiresArchitectureSources,validateArchitecturePolicies} from '@laoban/architecture';
import type {ArchitectureModule,ArchitectureReport,Policy,PolicyConfig,ArchitectureSources,LanguageAcquirer} from '@laoban/architecture';
import {configuredMetrics,evaluateMetrics,metricDecisionMessage,parseMetricsConfig,updateRatchets} from '@laoban/quality-metrics';
import type {MetricMeasurements,MetricsConfig,MetricDecision,RatchetOperation,MetricDefinition,MetricMeasurement} from '@laoban/quality-metrics';
import {decodeDocument,editDocumentFields,isDocumentObject,workspaceMarker} from '@laoban/config-discovery';
import {errors,isValue,makeErrorFromException,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {LoadedWorkspace} from '@laoban/module-discovery';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import type {InspectCommandServices} from './index';
import {renderQualityArchitectureReport} from './architecture-report';

export interface QualityOptions extends ComplexityReportOptions {readonly directory?:string;readonly json?:boolean;readonly record?:boolean}
export interface RatchetOptions {readonly directory?:string;readonly initial?:boolean;readonly tighten?:boolean;readonly force?:boolean}
export interface QualitySettings {
    readonly config:MetricsConfig;
    readonly architecture:PolicyConfig;
    readonly file:string;
    readonly bytes?:Uint8Array;
}
export type QualityServices=Pick<InspectCommandServices,'cwd'|'error'|'configFiles'|'formats'|'loadWorkspace'|'architectureSources'|'architectureLanguages'|'complexityLanguages'|'replaceQualityFile'|'createQualityReport'>;
const scopes={links:'production',peerLinks:'peer',devLinks:'development'} as const;
export function architectureModules(workspace:LoadedWorkspace):ArchitectureModule[]{
    return workspace.projects.flatMap(project=>project.modules.map(module=>({
        name:module.name,file:module.file,directory:module.directory,component:module.component,language:module.language,
        role:module.role,resolved:module.resolved,
        links:(Object.keys(scopes) as (keyof typeof scopes)[]).flatMap(kind=>
            [...module.dependencies[kind]].map(name=>({name,scope:scopes[kind]})))
    })));
}
/** Existing projects without metrics.yaml keep their explicit gate. The new
 * file owns enforcement; legacy whitelist metadata can still be authored
 * without a policies field. Never silently combine competing policy lists. */
export async function loadQualitySettings(workspace:LoadedWorkspace,services:QualityServices):Promise<ErrorsOr<QualitySettings>>{
    const file=workspaceMarker(services.configFiles.paths,workspace.root,'metrics.yaml');
    const raw=workspace.projects[0].architecture;
    const declared=architectureComponentDefinitions(workspace);
    try{
        const kind=await (services.configFiles.inspectEntry??services.configFiles.inspect)(file);
        if(kind===undefined){
            const parsed=parseArchitectureConfig(raw);
            if(!isValue(parsed))return parsed;
            const validated=validateArchitecturePolicies(parsed.value,parsed.value.policies,declared);
            if(!isValue(validated))return validated;
            return value({file,architecture:validated.value,config:{architecture:Object.fromEntries(
                parsed.value.policies.map(policy=>[policy,{enforcement:'gate' as const}]))}});
        }
        if(kind!=='file')return errors(file+': expected an ordinary file');
        if(isDocumentObject(raw)&&Object.hasOwn(raw,'policies'))
            return errors('Move architecture.policies from laoban.yaml to metrics.yaml; do not configure both');
        const acquisition=parseArchitectureConfig(isDocumentObject(raw)?{...raw,policies:[]}:raw);
        if(!isValue(acquisition))return acquisition;
        const bytes=new Uint8Array(await services.configFiles.readBytes(file));
        const decoded=decodeDocument(services.configFiles.paths,file,bytes,services.formats);
        if(!isValue(decoded))return decoded;
        const config=parseMetricsConfig(decoded.value,definitions);
        if(!isValue(config))return config;
        const active=configuredMetrics(config.value).filter(x=>x.family==='architecture'&&x.setting.enforcement!=='ignore');
        const validated=validateArchitecturePolicies(acquisition.value,active.map(x=>x.metric),declared);
        return isValue(validated)?value({file,bytes,config:config.value,architecture:validated.value}):validated;
    }catch(e){return makeErrorFromException('Read '+file,e);}
}

export const architectureComponentDefinitions=(workspace:LoadedWorkspace)=>
    new Map([...workspace.projects[0].componentDefinitions].map(([name,def])=>[name,def.authored]));

export function acquireArchitecture(workspace:LoadedWorkspace,settings:PolicyConfig,sources:ArchitectureSources,
                                    languages:ReadonlyMap<string,LanguageAcquirer>):Promise<ArchitectureReport>{
    const declared=architectureComponentDefinitions(workspace);
    return acquireAndCheckArchitecture(settings,workspace.root,architectureModules(workspace),declared,sources,languages);
}

interface QualityFamilyCollection {
    readonly measurements:Readonly<Record<string,MetricMeasurement>>;
    readonly evidence:unknown;
    readonly summary:string;
    readonly warnings?:readonly string[];
    readonly contextMetrics?:Readonly<Record<string,number>>;
}
interface QualityCollector {
    readonly definitions:Readonly<Record<string,MetricDefinition>>;
    readonly collect:(workspace:LoadedWorkspace,enabled:readonly string[],settings:QualitySettings,services:QualityServices,presentation?:ComplexityPresentation)=>Promise<QualityFamilyCollection>;
}
/** One registration per family. The collector only knows what to measure;
 * evaluation, baseline maintenance and publication are shared. */
const qualityCollectors:Readonly<Record<string,QualityCollector>>={
    architecture:{
        definitions:architectureMetricDefinitions.architecture!,
        async collect(workspace,enabled,settings,services){
            const policies=enabled as readonly Policy[];
            const architecture=await acquireArchitecture(workspace,{...settings.architecture,policies},
                services.architectureSources??{list:async()=>errors('No architecture source acquisition configured'),read:async()=>errors('No architecture source acquisition configured')},
                policies.some(requiresArchitectureSources)?services.architectureLanguages?.()??new Map():new Map());
            const modules=architectureModules(workspace);
            return {measurements:architectureMeasurements(architecture,modules,workspace.projects[0].componentDefinitions.keys()).architecture!,
                evidence:architecture,summary:renderQualityArchitectureReport(architecture,modules)};
        }
    },
    complexity:{
        definitions:complexityDefinitions,
        async collect(workspace,enabled,_settings,services,presentation){
            const metrics=enabled as readonly ComplexityMetric[];
            const modules=architectureModules(workspace);
            const declared=[...workspace.projects[0].componentDefinitions.keys()];
            const evidence=await acquireComplexity(workspace.root,modules,
                services.architectureSources??{list:async()=>errors('No source acquisition configured'),read:async()=>errors('No source acquisition configured')},
                services.complexityLanguages?.()??new Map());
            const report=complexityReport(evidence,modules,declared);
            return {measurements:complexityMeasurements(evidence,modules,declared,metrics),
                evidence:report,summary:renderComplexityReport(report,metrics,presentation,modules),warnings:evidence.warnings,contextMetrics:complexityContextMetrics(report)};
        }
    }
};
const definitions=Object.fromEntries(Object.entries(qualityCollectors).map(([family,collector])=>[family,collector.definitions]));
export interface QualityResult {
    readonly evidence:Readonly<Record<string,unknown>>;
    readonly measurements:MetricMeasurements;
    readonly decisions:readonly MetricDecision[];
    readonly status:boolean;
    readonly errors:readonly string[];
    readonly warnings:readonly string[];
    /** The observation store already accepts flat numeric measurements. */
    readonly metrics:Readonly<Record<string,number>>;
}
export interface CollectedQuality {readonly result:QualityResult;readonly summaries:readonly string[]}
export async function collectQuality(workspace:LoadedWorkspace,config:MetricsConfig,settings:QualitySettings,
                                     services:QualityServices,presentation?:ComplexityPresentation):Promise<CollectedQuality>{
    const active=configuredMetrics(config).filter(x=>x.setting.enforcement!=='ignore');
    const entries=await Promise.all(Object.entries(qualityCollectors).filter(([family])=>family==='architecture'||Object.hasOwn(config,family)).map(async ([family,collector])=>{
        const enabled=active.filter(x=>x.family===family).map(x=>x.metric);
        // No collector runs for an absent/ignored family, including its language adapters.
        if(!enabled.length)return [family,undefined] as const;
        try{return [family,await collector.collect(workspace,enabled,settings,services,presentation)] as const;}
        catch(e){
            const problems=makeErrorFromException('Acquire '+family+' metrics',e).errors;
            return [family,{measurements:Object.fromEntries(enabled.map(name=>[name,{values:{},errors:problems}])),
                evidence:undefined,warnings:[],contextMetrics:{},summary:family+' measurement failed: '+problems.join('; ')+'\n'}] as const;
        }
    }));
    const measurements:MetricMeasurements=Object.fromEntries(entries.map(([family,measured])=>[family,measured?.measurements??{}]));
    const evidence=Object.fromEntries(entries.flatMap(([family,measured])=>measured?[[family,measured.evidence]]:[]));
    const decisions=evaluateMetrics(config,definitions,measurements);
    const problems=decisions.filter(d=>d.status==='error').map(metricDecisionMessage);
    const warnings=[...decisions.filter(d=>d.status==='warning').map(metricDecisionMessage),...entries.flatMap(([,measured])=>measured?.warnings??[])];
    // Retain partial values in the structured result, but do not publish them
    // as complete numeric observations in history.
    const metrics=Object.fromEntries([
        ...Object.entries(measurements).flatMap(([family,group])=>
            Object.entries(group).flatMap(([metric,m])=>m.errors?.length?[]:
                Object.entries(m.values).map(([scope,n])=>[family+'.'+metric+'.'+scope,n]))),
        ...entries.flatMap(([,measured])=>Object.entries(measured?.contextMetrics??{}))
    ]);
    return {result:{evidence,measurements,decisions,status:!problems.length,errors:problems,warnings,metrics},
        summaries:entries.flatMap(([,measured])=>measured?[measured.summary]:[])};
}
export function publishQualityOutcome(result:QualityResult,services:QualityServices,publicationErrors:readonly string[]=[]):void{
    const failures=[...(!result.status?['Quality metrics check failed',...result.errors]:[]),...publicationErrors];
    reportOutcome(failures.length?{...errors(...failures),warnings:[...result.warnings]}:
        {value:undefined,warnings:[...result.warnings]},services.error);
}
export async function qualityCheckCommand(context:ExecutionContext,services:QualityServices,options:QualityOptions):Promise<void>{
    const get=<T>(r:ErrorsOr<T>)=>reportOutcome(r,services.error);
    const workspace=get(await services.loadWorkspace(options.directory??services.cwd()));
    const settings=get(await loadQualitySettings(workspace,services));
    const presentation=get(complexityPresentation(options));
    const {result,summaries}=await collectQuality(workspace,settings.config,settings,services,presentation);
    const text=options.json?JSON.stringify(result)+'\n':summaries.length?summaries.join(''):'Quality metrics disabled\n';
    context.output(text);
    // The check script's existing report acquisition publishes the numeric
    // values and verdict, archives the raw structured evidence and preserves
    // both even if enforcement fails. Ordinary admin inspection is read-only.
    const publicationErrors:string[]=[];
    if(options.record){
        const path=workspaceMarker(services.configFiles.paths,workspace.root,'metrics-result.json');
        try{
            if(!services.createQualityReport)throw Error('No quality report writer configured');
            await services.createQualityReport(path,JSON.stringify(result,null,2)+'\n');
        }catch(e){publicationErrors.push(...makeErrorFromException('Publish quality report '+path,e).errors);}
    }
    publishQualityOutcome(result,services,publicationErrors);
}
export function ratchetOperation(options:RatchetOptions):ErrorsOr<RatchetOperation>{
    const chosen=(['initial','tighten','force'] as const).filter(name=>options[name]);
    return chosen.length===1?value(chosen[0]!):errors('Choose exactly one of --initial, --tighten or --force');
}
export async function ratchetCommand(context:ExecutionContext,services:QualityServices,options:RatchetOptions):Promise<void>{
    const get=<T>(r:ErrorsOr<T>)=>reportOutcome(r,services.error);
    const operation=get(ratchetOperation(options));
    const workspace=get(await services.loadWorkspace(options.directory??services.cwd()));
    const settings=get(await loadQualitySettings(workspace,services));
    if(!settings.bytes)get(errors('Configure ratchets in .laoban/metrics.yaml first'));
    // Gate/warning/ignore policies are not measured or mutated by maintenance.
    const targets:MetricsConfig=Object.fromEntries(Object.entries(settings.config).map(([family,group])=>[family,
        Object.fromEntries(Object.entries(group).filter(([,s])=>s.enforcement==='ratchet'&&(operation!=='initial'||s.values===undefined)))]));
    if(!configuredMetrics(targets).length){context.output('No ratchet baselines to '+operation+'\n');return;}
    const {result:measured}=await collectQuality(workspace,targets,settings,services);
    const update=get(updateRatchets(settings.config,definitions,measured.measurements,operation));
    if(operation==='tighten')for(const decision of measured.decisions.filter(d=>d.status==='error'))
        services.error('Warning: Regression not accepted: '+metricDecisionMessage(decision)+'\n');
    if(!update.changes.length){context.output('Ratchet baselines unchanged\n');return;}
    if(!services.replaceQualityFile)get(errors('No ratchet configuration writer configured'));
    const encoded=get(editDocumentFields(services.configFiles.paths,settings.file,settings.bytes!,update.changes.map(c=>({
        path:[c.family,c.metric,'values',c.scope],value:c.next})),services.formats));
    // Verify alias/codec behaviour did not alter other authored settings.
    const decoded=get(decodeDocument(services.configFiles.paths,settings.file,encoded,services.formats));
    const rewritten=get(parseMetricsConfig(decoded,definitions));
    const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
    const canonical=(c:MetricsConfig)=>JSON.stringify(configuredMetrics(c).sort((a,b)=>
        compare(a.family+'\0'+a.metric,b.family+'\0'+b.metric)).map(({family,metric,setting})=>[
        family,metric,setting.enforcement,setting.values===undefined?null:Object.entries(setting.values).sort(([a],[b])=>compare(a,b))]));
    if(canonical(rewritten)!==canonical(update.config))get(errors('Scoped YAML edit did not preserve the intended ratchet configuration'));
    try{
        const original=await services.configFiles.readBytes(settings.file);
        if(original.length!==settings.bytes!.length||original.some((b,i)=>b!==settings.bytes![i]))
            get(errors('metrics.yaml changed during measurement; rerun the ratchet command'));
        await services.replaceQualityFile!(settings.file,new TextDecoder().decode(encoded));
    }catch(e){get(makeErrorFromException('Update ratchets in '+settings.file,e));}
    context.output('Ratchet '+operation+': '+update.changes.length+' baseline change(s)\n');
    for(const c of update.changes)context.output(c.family+'.'+c.metric+' ['+c.scope+']: '+(c.previous??'uninitialised')+' -> '+c.next+
        (c.regression?' (REGRESSION ACCEPTED)':'')+'\n');
}
