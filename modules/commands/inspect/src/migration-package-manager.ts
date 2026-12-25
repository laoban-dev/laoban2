import {decodeDocument,encodeDocument,isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject,DocumentValue} from '@laoban/config-discovery';
import {errors,makeErrorFromException,valueOrThrow} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import {packageCompatibilityDiagnostics,renderPackageCompatibility} from './migration-package-compatibility';
import {discoverMigration,findMigrationRoot} from './migration-inventory';
import {sameDocument,sameObservation} from './migration-convert';
import type {MigrationConvertOptions,MigrationObservation} from './migration-convert';
import type {InspectCommandServices} from './index';

const manifestPath='package.json',workspacePath='pnpm-workspace.yaml';
export type PackageManagerMigrationFile=typeof manifestPath|typeof workspacePath;
export interface PackageManagerMigrationAccess {
    observe(path:PackageManagerMigrationFile):Promise<MigrationObservation>;
    write(path:PackageManagerMigrationFile,bytes:Uint8Array,expected:MigrationObservation):Promise<void>;
}
export interface PackageManagerMigrationOptions extends MigrationConvertOptions {
    readonly pnpmVersion?:string;
}
const object=(v:DocumentValue|undefined,label:string):DocumentObject=>{
    if(!isDocumentObject(v))throw Error(label+': expected an object');
    return v;
};
const dictionary=(v:DocumentValue|undefined,label:string)=>v===undefined?{}:object(v,label);
const safe=(v:DocumentValue):boolean=>Array.isArray(v)?v.every(safe):!isDocumentObject(v)||Object.entries(v).every(([k,x])=>!['__proto__','constructor','prototype'].includes(k)&&safe(x));
const exactVersion=/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const pinnedPnpm=/^pnpm@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+sha(?:224|256|384|512)\.[0-9a-f]+)?$/;
function packages(v:DocumentValue|undefined,label:string):string[] {
    if(!Array.isArray(v)||v.some(p=>typeof p!=='string'||!p.trim()||p!==p.trim()||
        /[\\:\x00-\x1f\x7f]/.test(p)||p.replace(/^!/,'').startsWith('/')||
        p.replace(/^!/,'').split('/').some(s=>!s||s==='..')))throw Error(label+': expected portable relative workspace patterns');
    return v as string[];
}
function yarnPackages(v:DocumentValue):string[]{
    if(Array.isArray(v))return packages(v,'workspaces');
    const d=object(v,'workspaces');
    if(Object.keys(d).some(k=>k!=='packages'))throw Error('Unsupported Yarn workspaces settings; migrate manually');
    return packages(d.packages,'workspaces.packages');
}
/** Supported Yarn descriptors are package names and npm semver selectors.
 * Reject ancestry, path, protocol and other selectors rather than broadening them. */
function resolutionSelector(key:string):string {
    const m=/^((?:@[a-zA-Z0-9_.-]+\/)?[a-zA-Z0-9_.-]+)(?:@(?:npm:)?([0-9xX*^~<>=| .-]+))?$/.exec(key);
    if(!m)throw Error('Unsupported Yarn resolution selector: '+key);
    return m[1]+(m[2]?'@'+m[2]:'');
}
function mergeOverrides(...sources:DocumentObject[]):DocumentObject {
    const result:Record<string,DocumentValue>={};
    for(const source of sources)for(const [k,v] of Object.entries(source)){
        if(typeof v!=='string'||!v.trim())throw Error('Expected a non-empty override for '+k);
        if(Object.hasOwn(result,k)&&result[k]!==v)throw Error('Conflicting dependency override: '+k);
        result[k]=v;
    }
    return result;
}
export async function migrationPackageManager(context:ExecutionContext,services:InspectCommandServices,options:PackageManagerMigrationOptions):Promise<void>{
    const report=<T>(r:ErrorsOr<T>)=>reportOutcome(r,services.error);
    const {configFiles:files,migrationPaths:paths,formats}=services;
    const root=report(await findMigrationRoot(files,paths,options.directory??services.cwd()));
    if(!services.packageManagerMigrationAccess)throw Error('Package manager migration services are unavailable');
    const access=services.packageManagerMigrationAccess(root);
    const inventory=await discoverMigration(files,paths,formats,root,services.loadWorkspace,services.executors?.syntax,services.legacyResources,true);
    if(inventory.project.current.state!=='valid'||inventory.project.state==='conflict'||inventory.project.state==='invalid')
        throw Error('Convert the project configuration before package manager migration');
    if(inventory.modules.some(m=>m.current.state!=='valid'||m.state==='invalid'||m.state==='conflict')||
        inventory.diagnostics.some(d=>d.severity==='error'&&['scan-failed','duplicate-legacy-module','duplicate-current-module'].includes(d.code)))
        throw Error('Convert all valid module descriptors before package manager migration');
    if(inventory.diagnostics.some(d=>d.severity==='error'&&d.code==='current-workspace-validation'))
        throw Error('Invalid V2 workspace; see migration status --full');
    const manifestBefore=await access.observe(manifestPath),workspaceBefore=await access.observe(workspacePath);
    const read=(path:string,before:MigrationObservation)=>{
        if(before.kind!=='file')throw Error('Expected ordinary file: '+path);
        const doc=object(valueOrThrow(decodeDocument(path,before.bytes,formats)),path);
        if(!safe(doc))throw Error('Unsafe document keys: '+path);
        return doc;
    };
    const manifest=read(manifestPath,manifestBefore);
    const workspace=workspaceBefore.kind==='missing'?{}:read(workspacePath,workspaceBefore);
    const {packageManager,workspaces,resolutions,...otherFields}=manifest;
    const rest:Record<string,DocumentValue>={...otherFields};
    if(packageManager!==undefined&&typeof packageManager!=='string')throw Error('Invalid packageManager in package.json');
    if(options.pnpmVersion!==undefined&&!exactVersion.test(options.pnpmVersion))throw Error('--pnpm-version must be an exact version (e.g. 11.25.0)');
    const manager=options.pnpmVersion?'pnpm@'+options.pnpmVersion:typeof packageManager==='string'&&pinnedPnpm.test(packageManager)?packageManager:undefined;
    if(!manager)throw Error('Specify --pnpm-version with the exact pnpm version to use');
    if(typeof packageManager==='string'&&packageManager.startsWith('pnpm@')&&packageManager!==manager)
        throw Error('Existing pnpm version differs; change it separately before migrating');
    if(typeof packageManager==='string'&&!/^(?:yarn|npm|pnpm)(?:@.+)?$/.test(packageManager))
        throw Error('Unsupported existing package manager');
    const warnings:string[]=[];
    const modules=inventory.modules.filter(m=>m.directory!=='.').map(m=>m.directory).sort();
    const oldPackages=workspaces===undefined?undefined:yarnPackages(workspaces);
    const existingPackages=workspace.packages===undefined?undefined:packages(workspace.packages,'pnpm-workspace.yaml packages');
    if(oldPackages&&existingPackages&&!sameDocument(oldPackages,existingPackages))
        throw Error('Existing pnpm workspace packages differ from legacy workspaces; reconcile manually');
    const patterns=existingPackages??oldPackages??packages(modules,'module directories');
    if(oldPackages||existingPackages)warnings.push('Workspace patterns retained; verify pnpm includes all intended modules and excludes generated artifacts.');
    else warnings.push('Workspace packages derived from converted module directories; add any unmanaged packages explicitly.');
    const converted=mergeOverrides(...Object.entries(dictionary(resolutions,'resolutions')).map(([k,v])=>({[resolutionSelector(k)]:v})));
    const pnpm=dictionary(rest.pnpm,'package.json pnpm');
    const overrides=mergeOverrides(dictionary(workspace.overrides,'workspace overrides'),dictionary(pnpm.overrides,'package.json pnpm.overrides'),converted);
    if(pnpm.overrides!==undefined){
        const {overrides:_,...other}=pnpm;
        if(Object.keys(other).length)rest.pnpm=other;else delete rest.pnpm;
    }
    if(rest.pnpm!==undefined)warnings.push('Other package.json pnpm settings retained; review compatibility with the selected pnpm version.');
    const nextManifest:DocumentObject={...rest,packageManager:manager};
    const nextWorkspace:DocumentObject={...workspace,packages:patterns,...(Object.keys(overrides).length?{overrides}:{})};
    const scriptNames=Object.entries(dictionary(rest.scripts,'scripts')).filter(([name,v])=>name==='laoban'||typeof v==='string'&&/\byarn(?:\b|\.cmd)|\blaoban\b/.test(v)).map(([name])=>name).sort();
    if(scriptNames.length)warnings.push('Root scripts retained unchanged; review Yarn and legacy Laoban invocations: '+scriptNames.join(', '));
    const names=new Set(inventory.modules.map(m=>m.current.name));
    const rootLinks=['dependencies','devDependencies','optionalDependencies','peerDependencies'].flatMap(field=>
        Object.entries(dictionary(rest[field],field)).filter(([name,v])=>names.has(name)&&typeof v==='string'&&!v.startsWith('workspace:')).map(([name])=>field+'.'+name));
    if(rootLinks.length)warnings.push('Root dependencies on converted modules retained; review workspace: links: '+rootLinks.sort().join(', '));
    const inspect=files.inspectEntry??files.inspect;
    for(const path of ['yarn.lock','package-lock.json','.yarnrc','.yarnrc.yml','.npmrc','pnpm-lock.yaml']){
        if(await inspect(paths.join(root,path))===undefined)continue;
        if(path==='pnpm-lock.yaml')warnings.push('Existing pnpm lockfile retained; check it against regenerated manifests before installation.');
        else if(path.endsWith('lock')||path.endsWith('lock.json'))warnings.push(path+' retained for rollback; no lockfile imported or generated.');
        else warnings.push(path+' retained unchanged; review registry, authentication and package manager settings.');
    }
    warnings.push('Module package manifests are not edited here; run Laoban 2 update to generate workspace:* links before pnpm install.');
    const plan=[{path:workspacePath,before:workspaceBefore,doc:nextWorkspace},{path:manifestPath,before:manifestBefore,doc:nextManifest}].map(p=>{
        const unchanged=p.before.kind==='file'&&sameDocument(p.doc,read(p.path,p.before));
        const bytes=unchanged&&p.before.kind==='file'?p.before.bytes:valueOrThrow(encodeDocument(p.path,p.doc,formats));
        if(!sameDocument(p.doc,valueOrThrow(decodeDocument(p.path,bytes,formats))))throw Error('Serialisation changed '+p.path);
        return {...p,path:p.path as PackageManagerMigrationFile,bytes,action:unchanged?'unchanged':p.before.kind==='missing'?'create':'update'};
    });
    if(!options.dryRun){
        for(const p of plan)if(!sameObservation(p.before,await access.observe(p.path)))throw Error('Package manager migration target changed: '+p.path);
        for(const p of plan)if(p.action!=='unchanged')await access.write(p.path,p.bytes,p.before);
    }
    const result={root:inventory.root,dryRun:!!options.dryRun,packageManager:manager,packages:patterns,moduleCount:inventory.modules.length,overrides:Object.keys(overrides).sort(),reviewScripts:scriptNames,warnings,diagnostics:packageCompatibilityDiagnostics(inventory.diagnostics),
        files:plan.map(p=>({target:p.path,action:p.action}))};
    const count=(action:string)=>result.files.filter(p=>p.action===action).length;
    const text=options.json?JSON.stringify(result)+'\n':'Package manager migration'+(options.dryRun?' (dry run)':'')+': '+result.root+'\n'+
        'Package manager: '+manager+'\nFiles: '+count('create')+(options.dryRun?' to create':' created')+', '+count('update')+(options.dryRun?' to update':' updated')+', '+count('unchanged')+' unchanged\n'+
        'Workspace patterns: '+patterns.length+'; module descriptors: '+result.moduleCount+'; overrides: '+result.overrides.length+'\n'+
        (options.full?result.files.map(f=>'  '+f.action+' '+f.target+'\n').join('')+patterns.map(p=>'  package '+p+'\n').join('')+result.overrides.map(k=>'  override '+k+'\n').join(''):'')+
        renderPackageCompatibility(result.diagnostics,true)+warnings.map(w=>'Warning: '+w+'\n').join('');
    context.output(text);
    if(options.clip){
        if(!services.copyToClipboard)report(errors('Clipboard output is unavailable in this environment'));
        try{await services.copyToClipboard!(text);}catch(e){report(makeErrorFromException('Copy package manager migration report to clipboard',e));}
    }
}
