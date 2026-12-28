import {decodeDocument,isDocumentObject} from '@laoban/config-discovery';
import type {LocalFileAccess} from '@laoban/config-discovery';
import {valueOrThrow} from '@laoban/errors';
import type {ExecutionContext} from '@laoban/observability';
import type {UpdateAccess,Observation} from '@laoban/generation';
import {discoverMigration} from './migration-inventory';
import type {MigrationInventory} from './migration-evidence';
import {findMigrationRoot,migrationSourceAccess} from './migration-source-access';
import {assessMigrationReadiness} from './migration-readiness';
import {captureMigrationFiles} from './migration-snapshot';
import {sameObservation} from './migration-convert';
import {proposedProjectFiles} from './migration-proposed-files';
import {planCompletion} from './migration-complete-plan';
import type {MigrationCommandServices} from './index';

export interface MigrationCompleteOptions {
    readonly directory?:string;readonly dryRun?:boolean;readonly json?:boolean;
}

async function remainingReferences(files:LocalFileAccess,root:string,services:MigrationCommandServices):Promise<string[]>{
    const warnings:string[]=[],{paths}=files;
    for(const name of ['.yarnrc.yml','.yarn'])
        if(await (files.inspectEntry??files.inspect)(paths.join(root,name))!==undefined)
            warnings.push('Retained '+name+'; review package manager settings and registry/authentication configuration.');
    const manifest=valueOrThrow(decodeDocument(paths,'package.json',await files.readBytes(paths.join(root,'package.json')),services.formats));
    if(!isDocumentObject(manifest))throw Error('Expected root package.json object');
    const scripts=isDocumentObject(manifest.scripts)?Object.entries(manifest.scripts)
        .filter(([name,v])=>name==='laoban'||typeof v==='string'&&/\byarn(?:\b|\.cmd)|\blaoban\b|laoban\.json|package\.details\.json|version\.txt/.test(v)).map(([key])=>key).sort():[];
    if(scripts.length)warnings.push('Review retained root scripts for Yarn/legacy Laoban references (edit their managed template source): '+scripts.join(', '));
    const deps=new Set<string>();
    for(const name of ['dependencies','devDependencies','optionalDependencies','peerDependencies']){
        const field=manifest[name];
        if(isDocumentObject(field))for(const key of Object.keys(field))
            if(key==='laoban'||key.startsWith('@laoban/'))deps.add(key);
    }
    if(deps.size)warnings.push('Review retained Laoban dependencies (edit their managed template source): '+[...deps].sort().join(', '));
    return warnings;
}

/** Validate the post-removal view with the ordinary workspace loader and
 * generation readiness. The pre-removal inventory supplies the conversion
 * evidence; deleting the old root marker must not bypass that verification. */
export async function migrationComplete(context:ExecutionContext,services:MigrationCommandServices,options:MigrationCompleteOptions){
    const {configFiles:native,migrationPaths:paths,formats,loadProposedMigrationWorkspace:load,completionAccess:access}=services;
    const root=valueOrThrow(await findMigrationRoot(native,paths,options.directory??services.cwd()));
    if(!access||!load||!services.updateAccess)throw Error('Migration completion services are unavailable');
    const {files,verifyUnchanged}=captureMigrationFiles(native);
    const update=services.updateAccess(root),observed=new Map<string,{directory:string;target:string;before:Promise<Observation>}>();
    const observe:UpdateAccess['observe']=(directory,target)=>{
        const key=directory+'\0'+target;
        let entry=observed.get(key);
        if(!entry){entry={directory,target,before:update.observe(directory,target)};observed.set(key,entry);}
        return entry.before;
    };
    const inventory=await discoverMigration(files,paths,formats,root,directory=>load(directory,files),
        services.executors?.syntax,services.legacyResources,true,{observe});
    const output=(removals:readonly {target:string;kind:string}[],retained:readonly string[],warnings:readonly string[])=>{
        const result={root:inventory.root,dryRun:!!options.dryRun,removals,retained,warnings};
        context.output(options.json?JSON.stringify(result)+'\n':[
            'Migration complete'+(options.dryRun?' (dry run)':'')+': '+inventory.root,
            ...removals.map(p=>'  remove '+p.target+(p.kind==='directory'?'/':'')),
            (options.dryRun?'Planned removals: ':'Removed: ')+removals.length,
            ...retained.map(path=>'  retain for review: '+path),...warnings.map(w=>'Warning: '+w),
            'Review Git changes and run laoban check; no commit created.'
        ].join('\n')+'\n');
        return result;
    };
    if(inventory.status==='new-only'&&inventory.legacyCleanup==='not-detected')
        return output([],[],[]);
    const requireReady=(e:MigrationInventory['readiness'])=>{
        if(e.state!=='ready-for-verification')throw Error('Cannot complete migration: '+e.state+'; '+e.reasons.join(' ')+' Run admin migration status --full.');
    };
    // New-only with an old lockfile
    // still needs the full V2 validation, not merely a not-applicable status.
    const evidence=inventory.status==='new-only'?{...inventory,status:'in-progress' as const}:inventory;
    requireReady(inventory.status==='new-only'?await assessMigrationReadiness(evidence,files,formats,
        valueOrThrow(await load(root,files)),{observe}):inventory.readiness);
    const source=migrationSourceAccess(files,paths,formats,root,services.legacyResources);
    const {removals,retained}=await planCompletion(inventory,source,root,files,access);
    const warnings=await remainingReferences(files,root,services);
    const targets=removals.map(([path,kind])=>({target:source.label(path),kind}));
    const removed=new Set(targets.map(p=>p.target));
    if(removals.length){
        const proposed=proposedProjectFiles(files,paths,root,[],removed);
        const proposedObserve:UpdateAccess['observe']=(directory,target)=>removed.has(source.label(paths.join(root,directory,target)))?
            Promise.resolve({kind:'missing'}):observe(directory,target);
        const loaded=await load(root,proposed);
        const workspace=valueOrThrow(loaded);
        const post=await discoverMigration(proposed,paths,formats,root,()=>Promise.resolve(loaded),
            services.executors?.syntax,services.legacyResources,false,{observe:proposedObserve});
        if(post.status!=='new-only'||post.legacyCleanup!=='not-detected')
            throw Error('Proposed cleanup leaves legacy artifacts; review migration status --full: '+post.diagnostics.map(d=>d.path+': '+d.message).join('; '));
        requireReady(await assessMigrationReadiness({...post,status:'in-progress'},proposed,formats,workspace,{observe:proposedObserve}));
    }
    if(!options.dryRun&&removals.length){
        await verifyUnchanged();
        for(const {directory,target,before} of observed.values())
            if(!sameObservation(await before,await update.observe(directory,target)))throw Error('Migration plan is stale: managed target changed: '+directory+'/'+target);
        const result=await access.apply(root,removals);
        valueOrThrow(result); // an I/O failure may require Git-assisted recovery, not a transaction
    }
    return output(targets,retained,warnings);
}
