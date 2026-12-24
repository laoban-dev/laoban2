import {relative,join} from 'node:path';
import {compileSelection,currentModuleDirectory,matchesOwnedModule,moduleContextsMatching,moduleDirectoryAbsolute,rootTemplateContext} from '@laoban/module-discovery';
import {resolveProjectDirectory} from '@laoban/config-discovery';
import {prepareUpdates,applyUpdates,captureModuleUpdate} from '@laoban/generation';
import type {UpdateAccess,UpdatePlan} from '@laoban/generation';
import type {ExecutionContext} from '@laoban/observability';
import {debugMessage,withMetrics,withProfiling} from '@laoban/observability';
import {isValue,errors} from '@laoban/errors';
import {bumpVersion,releaseVersion} from '@laoban/script-config';
import type {ErrorsOr} from '@laoban/errors';
import type {CommandServices} from './commands';
import type {ListingOptions} from './module-listing';
import {reportOutcome} from './diagnostics';

export interface UpdateOptions extends ListingOptions {readonly all?:boolean;readonly dryRun?:boolean;readonly patch?:boolean;readonly minor?:boolean;readonly major?:boolean;readonly setVersion?:string}
export const updateView=(plan:UpdatePlan,dryRun:boolean)=>({
    dryRun,modules:plan.modules.map(m=>({name:m.name,directory:m.directory,template:m.template??null,
        files:m.files.map(({target,action,ownership,reason})=>({target,action,ownership,...(reason===undefined?{}:{reason})}))}))
});
export async function updateCommand(context:ExecutionContext,services:CommandServices,options:UpdateOptions):Promise<void>{
    const report=<T>(r:ErrorsOr<T>)=>reportOutcome(r,services.error);
    const observed=<T>(label:string,action:()=>Promise<ErrorsOr<T>>)=>
        withProfiling(context.clock,context.profiling('update'),label,withMetrics(context.metrics('update'),label,isValue,action))();
    const selection=report(compileSelection(options));
    const bumps=(['patch','minor','major'] as const).filter(k=>options[k]);
    const versionChange=bumps.length>0||options.setVersion!==undefined;
    if(bumps.length+Number(options.setVersion!==undefined)>1)report(errors('Choose only one version option'));
    if(versionChange&&(options.module!==undefined||options.component!==undefined||options.folder!==undefined||options.project!==undefined))
        report(errors('Version changes apply to the whole project; do not combine with selectors'));
    if(options.setVersion!==undefined)report(releaseVersion(options.setVersion));
    const start=report(await resolveProjectDirectory(services.configFiles,options.directory??services.cwd()));
    const loaded=report(await observed('update.load',()=>services.loadWorkspace(start)));
    const oldProject=loaded.projects[0];
    const version=options.setVersion??(bumps.length?report(bumpVersion(oldProject.identity.version??'0.0.0',bumps[0]!)):oldProject.identity.version);
    const project={...oldProject,identity:{...oldProject.identity,...(version===undefined?{}:{version})}};
    const workspace={...loaded,projects:[project] as const};
    const current=options.all||versionChange?undefined:currentModuleDirectory(start,workspace);
    const contexts=report(moduleContextsMatching((identity,module)=>matchesOwnedModule(selection,identity,module)&&
        (!current||relative(current,moduleDirectoryAbsolute(identity,module))===''),workspace));
    const access:UpdateAccess=services.updateAccess(workspace.root);
    const versionAccess=versionChange?services.updateAccess(join(workspace.root,'.laoban')):undefined;
    const rootContext=!current&&options.module===undefined&&options.component===undefined&&(!selection.folder||selection.folder.test('.'))&&
        (!selection.project||selection.project.test(project.identity.name))?report(rootTemplateContext(project)):undefined;
    const generated=report(await observed('update.plan',()=>prepareUpdates(services.configFiles,access,rootContext?[rootContext,...contexts]:contexts)));
    let plan=generated;
    if(versionChange){
        const update=report(await captureModuleUpdate(versionAccess!,project.identity.name,'.','version',{
            files:[{target:'version.txt',ownership:'managed',sources:[],bytes:new TextEncoder().encode(version+'\n')}],initialise:[]
        }));
        const previous=update.observations.get('version.txt');
        if((previous?.kind==='file'?new TextDecoder().decode(previous.bytes).trim():undefined)!==oldProject.identity.version)
            report(errors('Version changed while planning; retry update'));
        plan={modules:[...generated.modules,{...update,directory:'.laoban'}]};
    }
    const combined:UpdateAccess={
        observe:(dir,target)=>dir==='.laoban'&&versionAccess?versionAccess.observe('.',target):access.observe(dir,target),
        write:(dir,target,bytes,expected)=>dir==='.laoban'&&versionAccess?versionAccess.write('.',target,bytes,expected):access.write(dir,target,bytes,expected)
    };
    debugMessage(context,'update',()=> 'Planned '+plan.modules.length+' modules');
    if(!options.dryRun)report(await observed('update.apply',()=>applyUpdates(combined,plan)));
    const view={...updateView(plan,!!options.dryRun),...(versionChange?{version:{from:oldProject.identity.version??null,to:version}}:{})};
    if(options.json){context.output(JSON.stringify(view)+'\n');return;}
    if(versionChange)context.output('Version: '+(oldProject.identity.version??'(missing)')+' -> '+version+'\n');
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
