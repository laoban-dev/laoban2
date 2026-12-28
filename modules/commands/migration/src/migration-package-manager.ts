import {decodeDocument,encodeDocument} from '@laoban/config-discovery';
import type {DocumentObject} from '@laoban/config-discovery';
import {valueOrThrow} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import {packageCompatibilityDiagnostics,renderPackageCompatibility} from './migration-package-compatibility';
import {discoverMigration,findMigrationRoot} from './migration-inventory';
import {sameDocument,sameObservation} from './migration-convert';
import type {MigrationConvertOptions,MigrationObservation} from './migration-convert';
import {rootTemplateContext} from '@laoban/module-discovery';
import {releaseTag} from '@laoban/script-config';
import {portablePath} from '@laoban/template-config';
import {acquireGenerationSources,generateModule} from '@laoban/generation';
import {proposedProjectFiles} from './migration-proposed-files';
import type {MigrationCommandServices} from './index';
import {selectPnpmVersion,pnpmVersionSourceLabel} from './migration-pnpm-version';
import {defaultMigrationCatalogue} from './migration-catalogue';
import {migrationBuildPermissions,renderMigrationBuildPermissions} from './migration-build-permissions';
import {migrationExoticDependencies,exoticDependencyComment,leadingWorkspaceComments,renderMigrationExoticDependencies} from './migration-exotic-dependencies';

import {packageManagerInventoryErrors,packageManagerRootErrors,packageManagerDocument,packageManagerDictionary,
    splitPackageManagerManifest,selectWorkspacePatterns,reconcilePackageOverrides} from './migration-package-manager-rules';

const manifestPath='package.json',workspacePath='pnpm-workspace.yaml',projectPath='.laoban/laoban.yaml';
export type PackageManagerMigrationFile=typeof manifestPath|typeof workspacePath|typeof projectPath|`.laoban/${string}/workspace/${'template.yaml'|typeof manifestPath|typeof workspacePath}`;
export interface PackageManagerMigrationAccess {
    observe(path:PackageManagerMigrationFile):Promise<MigrationObservation>;
    write(path:PackageManagerMigrationFile,bytes:Uint8Array,expected:MigrationObservation):Promise<void>;
}
export interface PackageManagerMigrationOptions extends MigrationConvertOptions {
    readonly pnpmVersion?:string;
}
const requireEligible=(errors:readonly string[])=>{
    if(errors[0]!==undefined)throw Error(errors[0]);
};
export async function migrationPackageManager(context:ExecutionContext,services:MigrationCommandServices,options:PackageManagerMigrationOptions,includeFollowUp=true){
    const report=<T>(r:ErrorsOr<T>)=>reportOutcome(r,services.error);
    const {configFiles:files,migrationPaths:paths,formats}=services;
    const root=report(await findMigrationRoot(files,paths,options.directory??services.cwd()));
    if(!services.packageManagerMigrationAccess||!services.loadProposedMigrationWorkspace)throw Error('Package manager migration services are unavailable');
    const access=services.packageManagerMigrationAccess(root);
    const inventory=await discoverMigration(files,paths,formats,root,services.loadWorkspace,services.executors?.syntax,services.legacyResources,true);
    requireEligible(packageManagerInventoryErrors(inventory));
    const manifestBefore=await access.observe(manifestPath),workspaceBefore=await access.observe(workspacePath),projectBefore=await access.observe(projectPath);
    const read=(path:string,before:MigrationObservation)=>{
        if(before.kind!=='file')throw Error('Expected ordinary file: '+path);
        return packageManagerDocument(valueOrThrow(decodeDocument(files.paths,path,before.bytes,formats)),path);
    };
    const manifest=read(manifestPath,manifestBefore);
    const workspace=workspaceBefore.kind==='missing'?{}:read(workspacePath,workspaceBefore);
    const project=read(projectPath,projectBefore);
    requireEligible(packageManagerRootErrors({project,inventory}));
    const catalogue=valueOrThrow(portablePath(typeof project.templates==='string'?project.templates:defaultMigrationCatalogue));
    const templateDir='.laoban/'+catalogue+'/workspace';
    const templatePath=`.laoban/${catalogue}/workspace/template.yaml` as const;
    const templateManifest=`.laoban/${catalogue}/workspace/package.json` as const;
    const templateWorkspace=`.laoban/${catalogue}/workspace/pnpm-workspace.yaml` as const;
    const {packageManager,workspaces,resolutions,rest:manifestFields}=splitPackageManagerManifest(manifest);
    const {manager,versionSource}=await selectPnpmVersion(packageManager,options.pnpmVersion,services.discoverPnpmVersion);
    const {patterns,warning}=selectWorkspacePatterns(workspaces,workspace.packages,inventory.modules);
    const {rest,pnpm,overrides,warnings:overrideWarnings}=reconcilePackageOverrides(manifestFields,resolutions,workspace);
    const warnings=[warning,...overrideWarnings];
    const buildPermissions=migrationBuildPermissions(manager,workspace,pnpm,manifest);
    warnings.push(...buildPermissions.warnings);
    // A project-local npmrc may also author a security decision. Never echo
    // its contents, and treat unreadable/nonordinary configuration as explicit.
    const npmrcPath=paths.join(root,'.npmrc');
    const npmrcKind=await (files.inspectEntry??files.inspect)(npmrcPath);
    let explicitNpmrc=npmrcKind!==undefined;
    if(npmrcKind==='file'){
        try{
            explicitNpmrc=/^\s*block(?:[-_]exotic[-_]subdeps|ExoticSubdeps)\s*(?:=|$)/im.test(new TextDecoder('utf-8',{fatal:true}).decode(await files.readBytes(npmrcPath)));
        }catch{/* Preserve unknown policy rather than relaxing it. */}
    }
    const compatibility=migrationExoticDependencies(buildPermissions.workspace,pnpm,packageCompatibilityDiagnostics(inventory.diagnostics),explicitNpmrc);
    warnings.push(...compatibility.warnings);
    const rationale=exoticDependencyComment(compatibility.allowed);
    const workspaceComments=(workspaceBefore.kind==='file'?leadingWorkspaceComments(workspaceBefore.bytes):'')+rationale;
    const version=inventory.version.current.version;
    const nextManifest:DocumentObject={...rest,packageManager:manager,...(version===undefined?{}:{version})};
    const nextWorkspace:DocumentObject={...compatibility.workspace,packages:patterns,...(Object.keys(overrides).length?{overrides}:{}),
        ...(version===undefined?{}:{tag:releaseTag(version)})};
    // Root files are not TypeScript modules. Use a neutral language so generation
    // cannot inject module identity or dependency defaults. Only the version/tag
    // fields are dynamic; existing shell scripts with literal dollar expressions
    // must never be interpreted as Laoban templates.
    const rootTemplate:DocumentObject={language:'workspace',files:version===undefined?[manifestPath,workspacePath]:[
        {file:manifestPath,parse:'json',inject:[{from:'version',to:'version'}]},
        {file:workspacePath,parse:'yaml',...(workspaceComments?{preserveFormatting:true}:{}),inject:[{from:'releaseTag',to:'tag'}]}
    ]};
    const sourceManifest={...nextManifest},sourceWorkspace={...nextWorkspace};
    if(version!==undefined){delete sourceManifest.version;delete sourceWorkspace.tag;}
    else warnings.push('No V2 version configuration; root version and tag are retained as literal values. Add version/releaseTag injections if versioning is introduced.');
    if(version!==undefined&&manifest.version!==undefined&&manifest.version!==version)warnings.push('Root manifest version now follows V2 version.yaml.');
    if(version!==undefined&&workspace.tag!==undefined&&workspace.tag!==releaseTag(version))warnings.push('Workspace publication tag now follows V2 releaseTag.');
    const scriptNames=Object.entries(packageManagerDictionary(rest.scripts,'scripts')).filter(([name,v])=>name==='laoban'||typeof v==='string'&&/\byarn(?:\b|\.cmd)|\blaoban\b/.test(v)).map(([name])=>name).sort();
    if(scriptNames.length)warnings.push('Root scripts retained unchanged; review Yarn and legacy Laoban invocations: '+scriptNames.join(', '));
    const names=new Set(inventory.modules.map(m=>m.current.name));
    const rootLinks=['dependencies','devDependencies','optionalDependencies','peerDependencies'].flatMap(field=>
        Object.entries(packageManagerDictionary(rest[field],field)).filter(([name,v])=>names.has(name)&&typeof v==='string'&&!v.startsWith('workspace:')).map(([name])=>field+'.'+name));
    if(rootLinks.length)warnings.push('Root dependencies on converted modules retained; review workspace: links: '+rootLinks.sort().join(', '));
    const inspect=files.inspectEntry??files.inspect;
    for(const path of ['yarn.lock','package-lock.json','.yarnrc','.yarnrc.yml','.npmrc','pnpm-lock.yaml']){
        if(await inspect(paths.join(root,path))===undefined)continue;
        if(path==='pnpm-lock.yaml')warnings.push('Existing pnpm lockfile retained; check it against regenerated manifests before installation.');
        else if(path.endsWith('lock')||path.endsWith('lock.json'))warnings.push(path+' retained for rollback; no lockfile imported or generated.');
        else warnings.push(path+' retained unchanged; review registry, authentication and package manager settings.');
    }
    if(includeFollowUp)warnings.push('Module package manifests are not edited here; run Laoban 2 update to generate workspace:* links before pnpm install.');
    const templatePlans=await Promise.all([
        {path:templateManifest,doc:sourceManifest},{path:templateWorkspace,doc:sourceWorkspace},{path:templatePath,doc:rootTemplate}
    ].map(async p=>{
        const before=await access.observe(p.path);
        if(before.kind==='directory'||before.kind==='file'&&!sameDocument(read(p.path,before),p.doc))
            throw Error('Existing workspace template differs; leaving untouched: '+p.path);
        return {...p,before};
    }));
    // An existing implicit or inherited registration named workspace is not ours.
    if(inventory.templates.current.some(t=>t.name==='workspace'&&t.path!==templatePath))
        throw Error('Existing workspace template registration; choose a different root template manually');
    const plan:{path:PackageManagerMigrationFile,before:MigrationObservation,doc:DocumentObject}[]=[
        {path:workspacePath,before:workspaceBefore,doc:nextWorkspace},{path:manifestPath,before:manifestBefore,doc:nextManifest},
        ...templatePlans,{path:projectPath,before:projectBefore,doc:{...project,templates:catalogue,template:'workspace'}}
    ];
    const prepared=plan.map(p=>{
        const unchanged=p.before.kind==='file'&&sameDocument(p.doc,read(p.path,p.before));
        const encoded=unchanged&&p.before.kind==='file'?p.before.bytes:valueOrThrow(encodeDocument(files.paths,p.path,p.doc,formats));
        const bytes=p.path===templateWorkspace&&!unchanged&&workspaceComments?
            new TextEncoder().encode(workspaceComments+new TextDecoder('utf-8',{fatal:true}).decode(encoded)):encoded;
        if(!sameDocument(p.doc,valueOrThrow(decodeDocument(files.paths,p.path,bytes,formats))))throw Error('Serialisation changed '+p.path);
        return {...p,bytes,action:unchanged?'unchanged':p.before.kind==='missing'?'create':'update'};
    });
    // Use the actual loader and generator against the proposed filesystem before
    // making any changes, including on a dry run.
    const proposed=proposedProjectFiles(files,paths,root,prepared);
    const loaded=report(await services.loadProposedMigrationWorkspace(root,proposed));
    const rootContext=report(rootTemplateContext(files.paths,loaded.projects[0]));
    if(!rootContext?.module.effectiveTemplate)throw Error('Proposed workspace root template cannot be resolved');
    const sources=report(await acquireGenerationSources(proposed,rootContext.module.effectiveTemplate));
    const generated=report(generateModule(rootContext,rootContext.module.effectiveTemplate,sources,{formats}));
    for(const p of prepared.slice(0,2)){
        const output=generated.files.find(f=>f.target===p.path&&f.ownership==='managed');
        if(!output||!sameDocument(p.doc,valueOrThrow(decodeDocument(files.paths,p.path,output.bytes,formats))))
            throw Error('Root template does not reproduce migrated '+p.path+'; review metadata manually');
        if(p.path===workspacePath&&rationale){
            const lines=new Set(new TextDecoder('utf-8',{fatal:true}).decode(output.bytes).split(/\r?\n/));
            if(rationale.split('\n').filter(line=>line.startsWith('#')).some(line=>!lines.has(line)))
                throw Error('Root template did not preserve the exotic dependency rationale; no files written');
        }
        // Store exactly the bytes which the normal update command will generate.
        if(p.before.kind!=='file'||!sameObservation(p.before,{kind:'file',bytes:output.bytes})){
            p.bytes=output.bytes;p.action=p.before.kind==='missing'?'create':'update';
        }else{p.bytes=p.before.bytes;p.action='unchanged';}
    }
    if(!options.dryRun){
        for(const p of prepared)if(!sameObservation(p.before,await access.observe(p.path)))throw Error('Package manager migration target changed: '+p.path);
        for(const p of prepared)if(p.action!=='unchanged')await access.write(p.path,p.bytes,p.before);
    }
    const result={root:inventory.root,dryRun:!!options.dryRun,packageManager:manager,versionSource,packages:patterns,moduleCount:inventory.modules.length,overrides:Object.keys(overrides).sort(),reviewScripts:scriptNames,warnings,diagnostics:compatibility.diagnostics,exoticSubdepsAllowed:compatibility.allowed,
        buildPermissionsAdded:buildPermissions.added,rootTemplate:templateDir,files:prepared.map(p=>({target:p.path,action:p.action}))};
    const count=(action:string)=>result.files.filter(p=>p.action===action).length;
    const text=options.json?JSON.stringify(result)+'\n':'Package manager migration'+(options.dryRun?' (dry run)':'')+': '+result.root+'\n'+
        'Package manager: '+manager+'\nVersion source: '+pnpmVersionSourceLabel(versionSource)+'\nRoot template: '+templateDir+'\nFiles: '+count('create')+(options.dryRun?' to create':' created')+', '+count('update')+(options.dryRun?' to update':' updated')+', '+count('unchanged')+' unchanged\n'+
        'Workspace patterns: '+patterns.length+'; module descriptors: '+result.moduleCount+'; overrides: '+result.overrides.length+'\n'+
        (options.full?result.files.map(f=>'  '+f.action+' '+f.target+'\n').join('')+patterns.map(p=>'  package '+p+'\n').join('')+result.overrides.map(k=>'  override '+k+'\n').join(''):'')+
        renderMigrationBuildPermissions(result.buildPermissionsAdded).join('\n')+'\n'+renderMigrationExoticDependencies(result.exoticSubdepsAllowed).map(line=>line+'\n').join('')+renderPackageCompatibility(result.diagnostics,true)+warnings.map(w=>'Warning: '+w+'\n').join('');
    context.output(text);
    return result;
}
