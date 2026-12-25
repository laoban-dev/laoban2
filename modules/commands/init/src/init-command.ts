import {resolve} from 'node:path';
import {errors} from '@laoban/errors';
import {initialisationPlan,initialisationPlanAll,validProjectName} from '@laoban/init';
import type {DemoSource,InstallationPlan,ExistingFilePolicy} from '@laoban/init';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutionContext,Output} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';

export interface InitOptions {readonly directory?:string;readonly demo?:string;readonly demoRoot?:string;readonly demoTypescript?:boolean;readonly list?:boolean;readonly all?:boolean;readonly force?:boolean;readonly nuke?:boolean}
export interface InitServices {
    source(root:string|undefined):DemoSource;
    nuke(directory:string,plan:InstallationPlan,demoRoot:string|undefined):Promise<ErrorsOr<{directory:string;files:readonly string[]}>>;
    install(directory:string,plan:InstallationPlan,policy:ExistingFilePolicy):Promise<ErrorsOr<{directory:string;files:readonly string[]}>>;
}
export async function initCommand(context:ExecutionContext,error:Output,cwd:string,services:InitServices,options:InitOptions,projectName?:string):Promise<void>{
    const report=<T>(result:ErrorsOr<T>)=>reportOutcome(result,error);
    if(options.list&&(options.all||projectName!==undefined||options.demo!==undefined||options.demoTypescript||options.directory!==undefined||options.force||options.nuke))
        report(errors('--list cannot be combined with --all, project name, demo selection, --directory, --force or --nuke'));
    if(options.all&&(projectName!==undefined||options.demo!==undefined||options.demoTypescript))
        report(errors('--all cannot be combined with a project name or demo selection'));
    if(options.demo!==undefined&&options.demoTypescript)report(errors('Choose --demo or --demo-typescript, not both'));
    if(options.nuke&&(!options.force||options.directory===undefined||!options.directory.trim()))
        report(errors('--nuke requires both --force and an explicit --directory'));
    const demoRoot=options.demoRoot===undefined?undefined:resolve(cwd,options.demoRoot);
    const source=services.source(demoRoot);
    if(options.list){for(const name of report(await source.listDemos()))context.output(name+'\n');return;}
    const demo=options.demo??'typescript';
    const name=projectName??demo;
    if(!options.all&&!validProjectName(name))report(errors('Expected a portable project directory name or ".": '+name));
    const parent=resolve(cwd,options.directory??'.');
    const directory=options.all?parent:resolve(parent,name);
    const plan=report(await (options.all?initialisationPlanAll(source):initialisationPlan(source,demo)));
    const result=report(await (options.nuke?services.nuke(directory,plan,demoRoot):services.install(directory,plan,options.force?'replace':'reject')));
    context.output('Initialised '+(options.all?'all demos':demo)+' in '+result.directory+'\n');
    for(const file of result.files)context.output('  '+file+'\n');
    context.output('Next: run laoban update in '+(options.all?'each project':'the project')+' to generate managed files, as described in its README.\n');
}
