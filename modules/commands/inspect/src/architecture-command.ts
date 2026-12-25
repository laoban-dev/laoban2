import {acquireAndCheckArchitecture,parseArchitectureConfig} from '@laoban/architecture';
import type {ArchitectureModule,ArchitectureReport,LanguageAcquirer,ArchitectureSources} from '@laoban/architecture';
import type {LoadedWorkspace} from '@laoban/module-discovery';
import {errors,isValue,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutionContext,Output} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import type {LoadWorkspace} from './module-knowledge';
import {architectureGrouping,renderArchitectureReport} from './architecture-report';
import type {ArchitectureOptions} from './architecture-report';

const scopes={links:'production',peerLinks:'peer',devLinks:'development'} as const;
function modulesFor(workspace:LoadedWorkspace):ArchitectureModule[]{
    return workspace.projects.flatMap(project=>project.modules.map(module=>({
        name:module.name,file:module.file,directory:module.directory,component:module.component,language:module.language,
        roles:module.authored.roles,authored:module.authored,
        links:(Object.keys(scopes) as (keyof typeof scopes)[]).flatMap(kind=>
            [...module.dependencies[kind]].map(name=>({name,scope:scopes[kind]})))
    })));
}
export async function checkArchitecture(workspace:LoadedWorkspace,sources:ArchitectureSources,
                                        languages:ReadonlyMap<string,LanguageAcquirer>):Promise<ErrorsOr<ArchitectureReport>>{
    const project=workspace.projects[0];
    const parsed=parseArchitectureConfig(project.architecture);
    if(!isValue(parsed))return parsed;
    const definitions=new Map([...project.componentDefinitions].map(([name,def])=>[name,def.authored]));
    return value(await acquireAndCheckArchitecture(parsed.value,workspace.root,modulesFor(workspace),definitions,sources,languages));
}
export async function architectureCommand(context:ExecutionContext,errorOutput:Output,load:LoadWorkspace,cwd:()=>string,
                                          sources:ArchitectureSources,languages:()=>ReadonlyMap<string,LanguageAcquirer>,options:ArchitectureOptions):Promise<void>{
    const by=reportOutcome(architectureGrouping(options),errorOutput);
    const workspace=reportOutcome(await load(options.directory??cwd()),errorOutput);
    const report=reportOutcome(await checkArchitecture(workspace,sources,languages()),errorOutput);
    if(options.json)context.output(JSON.stringify(report)+'\n');
    else context.output(renderArchitectureReport(report,workspace.projects.flatMap(project=>project.modules),by,options.summary));
    if(report.violations.length)reportOutcome(errors('Architecture check failed: '+report.violations.length+' violation(s)'),errorOutput);
}
