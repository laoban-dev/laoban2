import {buildModuleGraph,ownedModules,moduleContextsMatching,rootTemplateContext} from '@laoban/module-discovery';
import type {LoadedWorkspace,ModuleContext} from '@laoban/module-discovery';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {prepareUpdates,validateProjectFiles,standardCompileRule} from '@laoban/generation';
import type {UpdateAccess,UpdatePlan,ValidationRead} from '@laoban/generation';
import {errors,isErrors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ReadinessEvidence,MigrationReadiness} from './migration-readiness-rules';
import {blocked,incomplete,readinessFromInventory,readinessFromPlan,readinessFromValidation,readinessFromDevelopment} from './migration-readiness-rules';

import {inspectDevelopment} from './migration-development-evidence';

export type {MigrationReadiness} from './migration-readiness-rules';

function generationContexts(paths:LocalFileAccess['paths'],workspace:LoadedWorkspace):ErrorsOr<{root:ModuleContext;modules:readonly ModuleContext[]}>{
    const graph=buildModuleGraph(paths,workspace.projects.flatMap(p=>ownedModules(p.key,p.identity,p.modules)));
    const modules=moduleContextsMatching(paths,()=>true,workspace);
    const root=rootTemplateContext(paths,workspace.projects[0]);
    return isErrors(graph)||isErrors(modules)||isErrors(root)||!root.value?
        errors('Resolve the V2 module graph and template contexts.'):value({root:root.value,modules:modules.value});
}

/** Proposed managed bytes are authoritative for validation, except for files
 * preserved by the ordinary update planner. Use the actual observation then. */
export function proposedManifestRead(plan:UpdatePlan,access:Pick<UpdateAccess,'observe'>):ValidationRead{
    return async (context,file)=>{
        const module=plan.modules.find(m=>m.name===context.module.name&&m.directory===context.module.directory);
        const generated=module?.files.find(f=>f.target===file);
        if(generated&&['create','replace','unchanged'].includes(generated.action))return generated.bytes;
        const existing=await access.observe(context.module.directory,file);
        if(existing.kind==='directory')throw Error('Expected ordinary file: '+file);
        return existing.kind==='file'?existing.bytes:undefined;
    };
}

async function verifyGeneration(inventory:ReadinessEvidence,files:LocalFileAccess,formats:StructuredFileFormats,
    workspace:LoadedWorkspace,access:Pick<UpdateAccess,'observe'>):Promise<MigrationReadiness|undefined>{
    const contexts=generationContexts(files.paths,workspace);
    if(isErrors(contexts))return blocked(...contexts.errors);
    const {root,modules}=contexts.value;
    const plan=await prepareUpdates(files,{observe:access.observe,write:async()=>{throw Error('Readiness preview is read-only');}},
        [root,...modules],{formats});
    if(isErrors(plan))return blocked('Resolve managed file generation errors; run laoban admin update --dry-run for details.');
    const decision=readinessFromPlan(inventory,plan.value);
    if(decision)return decision;
    const validation=await validateProjectFiles(files.paths,formats,modules,proposedManifestRead(plan.value,access),[standardCompileRule(files.paths)]);
    return readinessFromValidation(inventory,plan.value,validation);
}

/** Readiness is current evidence, not a persisted migration flag or proof of a
 * successful install/build/test. Only the ordinary update planner decides drift. */
export async function assessMigrationReadiness(inventory:ReadinessEvidence,files:LocalFileAccess,formats:StructuredFileFormats,
    workspace:LoadedWorkspace|undefined,access?:Pick<UpdateAccess,'observe'>):Promise<MigrationReadiness>{
    const decision=readinessFromInventory(inventory);
    if(decision)return decision;
    if(!workspace||!access)return incomplete('Managed file generation has not been verified.');
    try{
        const generation=await verifyGeneration(inventory,files,formats,workspace,access);
        return generation??readinessFromDevelopment(await inspectDevelopment(files,inventory.root,formats,inventory.project.current.name));
    }
    catch{return blocked('Could not verify managed file generation; run laoban admin update --dry-run for details.');}
}
