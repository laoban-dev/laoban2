import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import type {ErrorsOr} from '@laoban/errors';
import {buildModuleGraph,ownedModules,moduleContextsMatching,rootTemplateContext} from '@laoban/module-discovery';
import {prepareUpdates,applyUpdates} from '@laoban/generation';
import {migrationConvert} from './migration-convert';
import {migrationTemplates} from './migration-templates';
import {migrationDevelopment} from './migration-development';
import {migrationProject} from './migration-project';
import type {MigrationProjectOptions} from './migration-project';
import {migrationPackageManager} from './migration-package-manager';
import type {PackageManagerMigrationOptions} from './migration-package-manager';
import {discoverMigration,findMigrationRoot} from './migration-inventory';
import {renderMigrationStatus,renderMigrationDiagnostics} from './migration-command';
import {createMigrationAllPlan} from './migration-all-plan';
import type {MigrationCommandServices} from './index';
import {pnpmVersionSourceLabel} from './migration-pnpm-version';
import {renderMigrationBuildPermissions} from './migration-build-permissions';
import {renderMigrationExoticDependencies} from './migration-exotic-dependencies';

export interface MigrationAllOptions extends MigrationProjectOptions,PackageManagerMigrationOptions {}

export async function migrationAll(context:ExecutionContext,services:MigrationCommandServices,options:MigrationAllOptions):Promise<void>{
    const report=<T>(r:ErrorsOr<T>)=>reportOutcome(r,services.error);
    const {configFiles,migrationPaths:paths,formats,loadProposedMigrationWorkspace:load}=services;
    const root=report(await findMigrationRoot(configFiles,paths,options.directory??services.cwd()));
    if(!load||!services.migrationAccess||!services.packageManagerMigrationAccess||!services.updateAccess)
        throw Error('Migration all services are unavailable');
    const plan=createMigrationAllPlan(root,paths,configFiles,services.migrationAccess(root),
        services.packageManagerMigrationAccess(root),services.updateAccess(root));
    const proposedServices=():MigrationCommandServices=>{
        const files=plan.virtualFiles();
        return {...services,configFiles:files,loadWorkspace:directory=>load(directory,files),
            migrationAccess:()=>plan.migrationAccess,packageManagerMigrationAccess:()=>plan.packageManagerMigrationAccess,
            updateAccess:()=>plan.updateAccess};
    };
    const quiet={...context,output:()=>{}};
    const dryRun=!!options.dryRun;
    // Execute the normal stage logic against the virtual write ports, even for
    // a dry run. Every downstream stage receives prior stages' proposed bytes.
    const stageOptions={...options,directory:root,dryRun:false,full:false,json:false};
    const run=async<T>(name:string,action:()=>Promise<T>):Promise<T>=>{
        plan.stage(name);
        try{return await action();}
        catch(e){throw Error('Migration stage '+name+' failed (no files written): '+(e instanceof Error?e.message:String(e)));}
    };
    const convert=await run('convert',()=>migrationConvert(quiet,proposedServices(),stageOptions));
    const templates=await run('templates',()=>migrationTemplates(quiet,proposedServices(),stageOptions));
    const project=await run('project',()=>migrationProject(quiet,proposedServices(),stageOptions,false));
    const packageManager=await run('package-manager',()=>migrationPackageManager(quiet,proposedServices(),stageOptions,false));
    const development=await run('development',()=>migrationDevelopment(quiet,proposedServices(),stageOptions));
    const generate=await run('generate',async()=>{
        const files=plan.virtualFiles();
        const loaded=report(await load(root,files));
        report(buildModuleGraph(configFiles.paths,loaded.projects.flatMap(p=>ownedModules(p.key,p.identity,p.modules))));
        const contexts=report(moduleContextsMatching(configFiles.paths,()=>true,loaded));
        const rootContext=report(rootTemplateContext(configFiles.paths,loaded.projects[0]));
        if(!rootContext)throw Error('Managed root template is missing');
        const update=report(await prepareUpdates(files,plan.updateAccess,[rootContext,...contexts],{formats}));
        report(await applyUpdates(plan.updateAccess,update));
        return {modules:update.modules.map(m=>({name:m.name,directory:m.directory,template:m.template??null,
            files:m.files.map(({target,action,ownership,reason})=>({target,action,ownership,...(reason===undefined?{}:{reason})}))}))};
    });
    const status=await run('status',async()=>{
        const files=plan.virtualFiles();
        const inventory=await discoverMigration(files,paths,formats,root,directory=>load(directory,files),
            services.executors?.syntax,services.legacyResources,true,plan.updateAccess);
        if(inventory.summary.errors)throw Error(inventory.diagnostics.filter(d=>d.severity==='error').map(d=>d.path+': '+d.message).join('\n'));
        const generated=new Set(generate.modules.filter(m=>m.template!==null).map(m=>m.directory));
        const omitted=inventory.modules.filter(m=>m.current.state==='valid'&&!generated.has(m.directory));
        if(omitted.length)throw Error('Converted modules excluded from generation or missing a template: '+omitted.map(m=>m.directory).join(', '));
        if(inventory.readiness.state!=='ready-for-verification')throw Error('Proposed migration is not ready for verification: '+inventory.readiness.reasons.join(' '));
        return inventory;
    });
    if(!dryRun)await plan.apply();
    const result={root:status.root,dryRun,writeCount:plan.writeCount,stages:{
        convert:{...convert,dryRun},templates:{...templates,dryRun},project:{...project,dryRun},packageManager:{...packageManager,dryRun},development:{...development,dryRun},generate,status
    }};
    if(options.json){context.output(JSON.stringify(result)+'\n');return;}
    const stages=[
        {name:'Convert module descriptors and version',files:convert.files,warnings:[]},
        {name:'Convert templates',files:templates.files,warnings:templates.warnings},
        {name:'Convert project configuration',files:project.files,warnings:project.warnings},
        {name:'Migrate package manager and root template',files:packageManager.files,warnings:packageManager.warnings},
        {name:'Supply development configuration',files:development.files,warnings:[]},
        {name:'Generate managed files',files:generate.modules.flatMap(m=>m.files.map(f=>({...f,target:m.directory==='.'?f.target:m.directory+'/'+f.target}))),warnings:[]}
    ];
    const lines=['Migration all'+(dryRun?' (dry run)':'')+': '+status.root];
    for(const s of stages){
        const counts=new Map<string,number>();
        for(const f of s.files)counts.set(f.action,(counts.get(f.action)??0)+1);
        lines.push(s.name+': '+([...counts].map(([action,count])=>count+' '+action).join(', ')||'nothing to do'));
        if(options.full)for(const f of s.files)lines.push('  '+f.action+' '+f.target);
        if(s.name==='Convert project configuration'){
            lines.push('  Legacy scripts: '+project.migratedScripts.length+' migrated, '+project.omittedScripts.length+' omitted');
            if(options.full){
                for(const name of project.migratedScripts)lines.push('    migrate script '+name);
                for(const name of project.omittedScripts)lines.push('    omit script '+name);
            }
        }
        if(s.name==='Migrate package manager and root template'){
            lines.push('  Package manager: '+packageManager.packageManager,'  Version source: '+pnpmVersionSourceLabel(packageManager.versionSource));
            lines.push(...renderMigrationBuildPermissions(packageManager.buildPermissionsAdded).map(line=>'  '+line));
            lines.push(...renderMigrationExoticDependencies(packageManager.exoticSubdepsAllowed).map(line=>'  '+line));
        }
        for(const w of s.warnings)lines.push('  Warning: '+w);
    }
    lines.push((dryRun?'Planned writes: ':'Writes applied: ')+plan.writeCount+(dryRun?' (no files written)':''),'',
        renderMigrationStatus(status,!!options.full,false).trimEnd());
    if(!options.full&&status.diagnostics.length)lines.push('',renderMigrationDiagnostics(status).trimEnd());
    lines.push('','Legacy files retained. Review findings, then run pnpm install, laoban check and laoban test.');
    context.output(lines.join('\n')+'\n');
}
