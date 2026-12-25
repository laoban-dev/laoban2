import {compileSelection,currentModuleDirectory,matchesOwnedModule,moduleContextsMatching,moduleDirectoryAbsolute,rootTemplateContext,versionFileName,encodeVersionState,buildModuleGraph,ownedModules} from '@laoban/module-discovery';
import {resolveProjectDirectory} from '@laoban/config-discovery';
import {prepareUpdates,applyUpdates,captureModuleUpdate,sameObservation} from '@laoban/generation';
import type {UpdateAccess,UpdatePlan,Observation} from '@laoban/generation';
import type {ExecutionContext} from '@laoban/observability';
import {debugMessage,withMetrics,withProfiling} from '@laoban/observability';
import {isValue,errors} from '@laoban/errors';
import {changeVersionState,releaseVersion,releaseStages,setVersionState} from '@laoban/script-config';
import type {ErrorsOr} from '@laoban/errors';
import type {UpdateCommandServices} from './index';
import type {SelectionOptions} from '@laoban/module-discovery';
import type {ListingPresentationOptions} from '@laoban/command-support';
import {reportOutcome} from '@laoban/command-support';

export interface UpdateOptions extends SelectionOptions,ListingPresentationOptions {readonly all?:boolean;readonly dryRun?:boolean;readonly patch?:boolean;readonly minor?:boolean;readonly major?:boolean;readonly alpha?:boolean;readonly beta?:boolean;readonly rc?:boolean;readonly release?:boolean;readonly setVersion?:string}
export const updateView=(plan:UpdatePlan,dryRun:boolean)=>({
    dryRun,modules:plan.modules.map(m=>({name:m.name,directory:m.directory,template:m.template??null,
        files:m.files.map(({target,action,ownership,reason})=>({target,action,ownership,...(reason===undefined?{}:{reason})}))}))
});
export async function updateCommand(context:ExecutionContext,services:UpdateCommandServices,options:UpdateOptions):Promise<void>{
    const report=<T>(r:ErrorsOr<T>)=>reportOutcome(r,services.error);
    const observed=<T>(label:string,action:()=>Promise<ErrorsOr<T>>)=>
        withProfiling(context.clock,context.profiling('update'),label,withMetrics(context.metrics('update'),label,isValue,action))();
    const selection=report(compileSelection(options));
    const bumps=(['patch','minor','major'] as const).filter(k=>options[k]);
    const stages=releaseStages.filter(k=>options[k]);
    const versionChange=bumps.length>0||stages.length>0||!!options.release||options.setVersion!==undefined;
    if(bumps.length>1||stages.length>1||
        (options.setVersion!==undefined&&(bumps.length||stages.length||options.release))||
        (options.release&&(bumps.length||stages.length)))report(errors('Choose at most one numeric bump and one prerelease stage, or --release or --set-version'));
    if(versionChange&&(options.module!==undefined||options.component!==undefined||options.folder!==undefined||options.project!==undefined))
        report(errors('Version changes apply to the whole project; do not combine with selectors'));
    if(options.setVersion!==undefined)report(releaseVersion(options.setVersion));
    const start=report(await resolveProjectDirectory(services.configFiles,options.directory??services.cwd()));
    const loaded=report(await observed('update.load',()=>services.loadWorkspace(start)));
    // Selectors control writes, not the domain in which internal links resolve.
    // Validate the entire graph before planning any generated file or version change.
    report(await observed('update.graph',async()=>buildModuleGraph(services.configFiles.paths,loaded.projects.flatMap(p=>ownedModules(p.key,p.identity,p.modules)))));
    const oldProject=loaded.projects[0];
    const snapshot=oldProject.versionSnapshot;
    const state=versionChange?report(changeVersionState(snapshot?.state??report(setVersionState(oldProject.identity.version??'0.0.0')),{
        ...(bumps.length?{bump:bumps[0]!}:{}),...(stages.length?{stage:stages[0]!}:{}),
        ...(options.release?{release:true}:{}),...(options.setVersion!==undefined?{setVersion:options.setVersion}:{})
    })):snapshot?.state;
    const version=state?.version??oldProject.identity.version;
    const project={...oldProject,identity:{...oldProject.identity,...(version===undefined?{}:{version})}};
    const workspace={...loaded,projects:[project] as const};
    const current=options.all||versionChange?undefined:currentModuleDirectory(services.configFiles.paths,start,workspace);
    const contexts=report(moduleContextsMatching(services.configFiles.paths,(identity,module)=>matchesOwnedModule(selection,identity,module)&&
        (!current||services.configFiles.paths.relative(current,moduleDirectoryAbsolute(services.configFiles.paths,identity,module))===''),workspace));
    const access:UpdateAccess=services.updateAccess(workspace.root);
    const versionAccess=versionChange?services.updateAccess(services.configFiles.paths.join(workspace.root,'.laoban')):undefined;
    const rootContext=!current&&options.module===undefined&&options.component===undefined&&(!selection.folder||selection.folder.test('.'))&&
        (!selection.project||selection.project.test(project.identity.name))?report(rootTemplateContext(services.configFiles.paths,project)):undefined;
    const generated=report(await observed('update.plan',()=>prepareUpdates(services.configFiles,access,rootContext?[rootContext,...contexts]:contexts,{formats:services.formats})));
    let plan=generated;
    if(versionChange){
        const update=report(await captureModuleUpdate(versionAccess!,project.identity.name,'.','version',{
            files:[{target:versionFileName,ownership:'managed',sources:[],bytes:report(encodeVersionState(services.configFiles.paths,state!,services.formats))}],initialise:[]
        }));
        const observations=update.observations;
        const expected:Observation=snapshot?{kind:'file',bytes:snapshot.bytes}:{kind:'missing'};
        if(!sameObservation(observations.get(versionFileName)!,expected))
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
        for(const file of module.files){
            if(file.action!=='create'&&file.action!=='replace')continue;
            context.output(file.action.padEnd(17)+' '+(module.directory==='.'?'':module.directory+'/')+file.target+
                (file.reason?' ('+file.reason+')':'')+'\n');
        }
    }
    const actions=view.modules.flatMap(m=>m.files).map(f=>f.action);
    const counts=['create','replace','unchanged','preserve','skip-initialised'].map(a=>a+': '+actions.filter(x=>x===a).length);
    context.output(counts.join(', ')+'\n');
}
