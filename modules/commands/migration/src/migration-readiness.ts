import {buildModuleGraph,ownedModules,moduleContextsMatching,rootTemplateContext} from '@laoban/module-discovery';
import type {LoadedWorkspace} from '@laoban/module-discovery';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {prepareUpdates,validateProjectFiles,standardCompileRule,validationGroups} from '@laoban/generation';
import type {UpdateAccess,ValidationResult} from '@laoban/generation';
import {isErrors} from '@laoban/errors';
import type {MigrationInventory} from './migration-inventory';
import {inspectDevelopment} from './migration-development-evidence';
import {pinnedPnpm} from './migration-pnpm-version';

export interface MigrationReadiness {
    readonly state:'not-started'|'incomplete'|'blocked'|'ready-for-verification'|'not-applicable';
    readonly reasons:readonly string[];
    readonly pendingFiles:readonly string[];
    readonly validation?:ValidationResult;
}
type Evidence=Omit<MigrationInventory,'readiness'>;

/** Readiness is current evidence, not a persisted migration flag or proof of a
 * successful install/build/test. Only the ordinary update planner decides drift. */
export async function assessMigrationReadiness(inventory:Evidence,files:LocalFileAccess,formats:StructuredFileFormats,
    workspace:LoadedWorkspace|undefined,access?:Pick<UpdateAccess,'observe'>):Promise<MigrationReadiness>{
    const result=(state:MigrationReadiness['state'],reasons:readonly string[]=[],pendingFiles:readonly string[]=[])=>
        ({state,reasons,pendingFiles});
    if(inventory.status==='new-only')return result('not-applicable');
    if(inventory.summary.errors)return result('blocked',['Resolve migration errors.']);
    if(inventory.status==='not-started')return result('not-started',['Convert the legacy project.']);
    if(inventory.version.state==='conflict'||inventory.project.state==='conflict'||inventory.modules.some(m=>m.state==='conflict'))
        return result('blocked',['Reconcile conflicting legacy and current metadata.']);
    const reasons:string[]=[];
    if(inventory.project.current.state!=='valid')reasons.push('Convert the project configuration.');
    if(inventory.version.state==='legacy-only')reasons.push('Convert the legacy version configuration.');
    if(inventory.modules.some(m=>m.current.state!=='valid'))reasons.push('Convert all legacy module descriptors.');
    const validCurrent=new Set(inventory.templates.current.filter(t=>t.state==='valid').map(t=>t.name));
    if(!inventory.templates.currentComplete||inventory.templates.legacy.some(t=>t.state!=='valid'||!validCurrent.has(t.name)))
        reasons.push('Convert and resolve all legacy templates.');
    const pm=inventory.packageManager;
    if(!pm||pm.rootFiles.manifest!=='managed'||pm.rootFiles.workspace!=='managed')
        reasons.push('Register the managed workspace root using admin migration package-manager.');
    if(reasons.length)return result('incomplete',reasons);
    if(!workspace||!access)return result('incomplete',['Managed file generation has not been verified.']);
    try{
        const graph=buildModuleGraph(files.paths,workspace.projects.flatMap(p=>ownedModules(p.key,p.identity,p.modules)));
        const contexts=moduleContextsMatching(files.paths,()=>true,workspace),rootContext=rootTemplateContext(files.paths,workspace.projects[0]);
        if(isErrors(graph)||isErrors(contexts)||isErrors(rootContext)||!rootContext.value)
            return result('blocked',['Resolve the V2 module graph and template contexts.']);
        const plan=await prepareUpdates(files,{observe:access.observe,write:async()=>{throw Error('Readiness preview is read-only');}},
            [rootContext.value,...contexts.value],{formats});
        if(isErrors(plan))return result('blocked',['Resolve managed file generation errors; run laoban update --dry-run for details.']);
        const included=new Set(plan.value.modules.filter(m=>m.template!==undefined).map(m=>m.directory));
        const omitted=inventory.modules.filter(m=>m.current.state==='valid'&&!included.has(m.directory));
        if(omitted.length)return result('blocked',['Modules excluded from generation or missing a template: '+omitted.map(m=>m.directory).join(', ')]);
        const validation=await validateProjectFiles(files.paths,formats,contexts.value,async (context,file)=>{
            const module=plan.value.modules.find(m=>m.name===context.module.name&&m.directory===context.module.directory);
            const generated=module?.files.find(f=>f.target===file);
            if(generated&&['create','replace','unchanged'].includes(generated.action))return generated.bytes;
            const existing=await access.observe(context.module.directory,file);
            if(existing.kind==='directory')throw Error('Expected ordinary file: '+file);
            return existing.kind==='file'?existing.bytes:undefined;
        },[standardCompileRule(files.paths)]);
        if(validation.findings.length)return {...result('blocked',[
            ...validationGroups(validation).map(g=>g.message+' ('+g.count+' affected).'),
            'Run laoban admin migration status --full for proposed-manifest details.']),validation};
        const pending=plan.value.modules.flatMap(m=>m.files.filter(f=>f.action==='create'||f.action==='replace')
            .map(f=>m.directory==='.'?f.target:m.directory+'/'+f.target)).sort();
        if(pending.length)return result('incomplete',['Run laoban update to generate or refresh planned files.'],pending);
        if(!pm?.declared||!pinnedPnpm.test(pm.declared)||pm.manifest!=='valid'||pm.workspace!=='valid')
            return result('blocked',['Review the managed workspace root template; expected an exact pnpm pin and valid root files.']);
        const development=await inspectDevelopment(files,inventory.root,formats,inventory.project.current.name);
        if(development.errors.length)return result('blocked',development.errors);
        if(development.missing.length)return result('incomplete',[...development.missing,'Run laoban admin migration development to supply missing development configuration.']);
        return result('ready-for-verification');
    }catch{
        return result('blocked',['Could not verify managed file generation; run laoban update --dry-run for details.']);
    }
}
