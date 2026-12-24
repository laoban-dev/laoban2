import {resolve} from 'node:path';
import {errors} from '@laoban/errors';
import {initialisationPlan,validProjectName} from '@laoban/init';
import type {DemoSource,InstallationPlan,ExistingFilePolicy} from '@laoban/init';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutionContext,Output} from '@laoban/observability';
import {reportOutcome} from './diagnostics';

export interface InitOptions {readonly directory?:string;readonly demo?:string;readonly demoRoot?:string;readonly demoTypescript?:boolean;readonly list?:boolean;readonly force?:boolean}
export interface InitServices {
    source(root:string|undefined):DemoSource;
    install(directory:string,plan:InstallationPlan,policy:ExistingFilePolicy):Promise<ErrorsOr<{directory:string;files:readonly string[]}>>;
}
export async function initCommand(context:ExecutionContext,error:Output,cwd:string,services:InitServices,options:InitOptions,projectName?:string):Promise<void>{
    const report=<T>(result:ErrorsOr<T>)=>reportOutcome(result,error);
    if(options.list&&(projectName!==undefined||options.demo!==undefined||options.demoTypescript||options.directory!==undefined||options.force))
        report(errors('--list cannot be combined with project name, demo selection, --directory or --force'));
    if(options.demo!==undefined&&options.demoTypescript)report(errors('Choose --demo or --demo-typescript, not both'));
    const source=services.source(options.demoRoot===undefined?undefined:resolve(cwd,options.demoRoot));
    if(options.list){for(const name of report(await source.listDemos()))context.output(name+'\n');return;}
    const demo=options.demo??'typescript';
    const name=projectName??demo;
    if(!validProjectName(name))report(errors('Expected a portable project directory name or ".": '+name));
    const directory=resolve(cwd,options.directory??'.',name);
    const plan=report(await initialisationPlan(source,demo));
    const result=report(await services.install(directory,plan,options.force?'replace':'reject'));
    context.output('Initialised '+demo+' in '+result.directory+'\n');
    for(const file of result.files)context.output('  '+file+'\n');
}
