import type {ArchitectureReport,ArchitectureSources,LanguageAcquirer} from '@laoban/architecture';
import {parseArchitectureConfig,validateArchitecturePolicies} from '@laoban/architecture';
import type {LoadedWorkspace} from '@laoban/module-discovery';
import {errors,isValue,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import {architectureGrouping,renderArchitectureReport} from './architecture-report';
import type {ArchitectureOptions} from './architecture-report';
import {acquireArchitecture,architectureComponentDefinitions,architectureModules,loadQualitySettings,collectQuality,publishQualityOutcome} from './quality-command';
import type {QualityServices} from './quality-command';

/** Legacy programmatic collector; no enforcement. */
export async function checkArchitecture(workspace:LoadedWorkspace,sources:ArchitectureSources,
                                        languages:ReadonlyMap<string,LanguageAcquirer>):Promise<ErrorsOr<ArchitectureReport>>{
    const project=workspace.projects[0];
    const parsed=parseArchitectureConfig(project.architecture);
    if(!isValue(parsed))return parsed;
    const validated=validateArchitecturePolicies(parsed.value,parsed.value.policies,architectureComponentDefinitions(workspace));
    if(!isValue(validated))return validated;
    return value(await acquireArchitecture(workspace,validated.value,sources,languages));
}
export async function architectureCommand(context:ExecutionContext,services:QualityServices,options:ArchitectureOptions):Promise<void>{
    const get=<T>(r:ErrorsOr<T>)=>reportOutcome(r,services.error);
    const by=get(architectureGrouping(options));
    const workspace=get(await services.loadWorkspace(options.directory??services.cwd()));
    const settings=get(await loadQualitySettings(workspace,services));
    const {result}=await collectQuality(workspace,{architecture:settings.config.architecture??{}},settings,services);
    const report=(result.evidence.architecture as ArchitectureReport|undefined)??{
        policies:Object.keys(result.measurements.architecture??{}) as ArchitectureReport['policies'],
        moduleCount:architectureModules(workspace).length,
        violations:Object.entries(result.measurements.architecture??{}).flatMap(([policy,m])=>
            (m.errors??[]).map(message=>({policy:policy as ArchitectureReport['policies'][number],code:'acquisition-failed',message}))),
        exceptions:[]
    };
    if(options.json)context.output(JSON.stringify(settings.bytes?{...report,measurements:result.measurements,decisions:result.decisions,
        status:result.status,errors:result.errors,warnings:result.warnings}:report)+'\n');
    else{
        context.output(renderArchitectureReport(report,architectureModules(workspace),by,options.summary));
        if(settings.bytes&&result.decisions.length)context.output('Enforcement: '+(result.status?'passed':'failed')+
            ' ('+result.decisions.filter(d=>d.status==='warning').length+' warning(s), '+result.errors.length+' error(s))\n');
    }
    if(!settings.bytes&&!result.status)get(errors('Architecture check failed: '+report.violations.length+' violation(s)',...result.errors));
    publishQualityOutcome(result,services);
}
