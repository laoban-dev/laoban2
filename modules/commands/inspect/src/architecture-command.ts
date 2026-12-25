import {acquireAndCheckArchitecture,parseArchitectureConfig} from '@laoban/architecture';
import type {ArchitectureModule,ArchitectureReport,LanguageAcquirer,ArchitectureSources} from '@laoban/architecture';
import type {LoadedWorkspace} from '@laoban/module-discovery';
import {errors,isValue,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutionContext,Output} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import type {LoadWorkspace} from './module-knowledge';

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
                                          sources:ArchitectureSources,languages:()=>ReadonlyMap<string,LanguageAcquirer>,options:{directory?:string;json?:boolean}):Promise<void>{
    const workspace=reportOutcome(await load(options.directory??cwd()),errorOutput);
    const report=reportOutcome(await checkArchitecture(workspace,sources,languages()),errorOutput);
    if(options.json)context.output(JSON.stringify(report)+'\n');
    else if(!report.policies.length)context.output('Architecture checks disabled\n');
    else context.output('Architecture: '+report.violations.length+' violation(s) across '+report.moduleCount+' module(s)\n'+
        report.violations.map(v=>'['+v.policy+'/'+v.code+'] '+(v.file?v.file+(v.line?':'+v.line:'')+': ':'')+v.message+'\n').join('')+
        report.exceptions.map(e=>'Approved ['+e.policy+'] '+e.file+' '+e.name+': '+e.why+'\n').join(''));
    if(report.violations.length)reportOutcome(errors('Architecture check failed: '+report.violations.length+' violation(s)'),errorOutput);
}
