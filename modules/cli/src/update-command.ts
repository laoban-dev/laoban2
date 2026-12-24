import {relative} from 'node:path';
import {compileSelection,currentModuleDirectory,matchesOwnedModule,moduleContextsMatching,moduleDirectoryAbsolute} from '@laoban/module-discovery';
import {resolveProjectDirectory} from '@laoban/config-discovery';
import {prepareUpdates,applyUpdates} from '@laoban/generation';
import type {UpdateAccess,UpdatePlan} from '@laoban/generation';
import type {ExecutionContext} from '@laoban/observability';
import {debugMessage,withMetrics,withProfiling} from '@laoban/observability';
import {isValue} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {CommandServices} from './commands';
import type {ListingOptions} from './module-listing';
import {reportOutcome} from './diagnostics';

export interface UpdateOptions extends ListingOptions {readonly all?:boolean;readonly dryRun?:boolean}
export const updateView=(plan:UpdatePlan,dryRun:boolean)=>({
    dryRun,modules:plan.modules.map(m=>({name:m.name,directory:m.directory,template:m.template??null,
        files:m.files.map(({target,action,ownership,reason})=>({target,action,ownership,...(reason===undefined?{}:{reason})}))}))
});
export async function updateCommand(context:ExecutionContext,services:CommandServices,options:UpdateOptions):Promise<void>{
    const report=<T>(r:ErrorsOr<T>)=>reportOutcome(r,services.error);
    const observed=<T>(label:string,action:()=>Promise<ErrorsOr<T>>)=>
        withProfiling(context.clock,context.profiling('update'),label,withMetrics(context.metrics('update'),label,isValue,action))();
    const selection=report(compileSelection(options));
    const start=report(await resolveProjectDirectory(services.configFiles,options.directory??services.cwd()));
    const workspace=report(await observed('update.load',()=>services.loadWorkspace(start)));
    const current=options.all?undefined:currentModuleDirectory(start,workspace);
    const contexts=report(moduleContextsMatching((identity,module)=>matchesOwnedModule(selection,identity,module)&&
        (!current||relative(current,moduleDirectoryAbsolute(identity,module))===''),workspace));
    const access:UpdateAccess=services.updateAccess(workspace.root);
    const plan=report(await observed('update.plan',()=>prepareUpdates(services.configFiles,access,contexts)));
    debugMessage(context,'update',()=> 'Planned '+plan.modules.length+' modules');
    if(!options.dryRun)report(await observed('update.apply',()=>applyUpdates(access,plan)));
    const view=updateView(plan,!!options.dryRun);
    if(options.json){context.output(JSON.stringify(view)+'\n');return;}
    if(options.dryRun)context.output('Dry run: no files written\n');
    for(const module of view.modules){
        if(module.template===null){context.output(module.directory+': no template (skipped)\n');continue;}
        for(const file of module.files)context.output(file.action.padEnd(17)+' '+(module.directory==='.'?'':module.directory+'/')+file.target+
            (file.reason?' ('+file.reason+')':'')+'\n');
    }
    const actions=view.modules.flatMap(m=>m.files).map(f=>f.action);
    const counts=['create','replace','unchanged','preserve','skip-initialised'].map(a=>a+': '+actions.filter(x=>x===a).length);
    context.output(counts.join(', ')+'\n');
}
