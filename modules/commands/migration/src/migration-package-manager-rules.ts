import {isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject,DocumentValue} from '@laoban/config-discovery';
import {combineValidators} from '@laoban/validate';
import type {Validator} from '@laoban/validate';
import type {MigrationInventory,MigrationPair,MigrationModule} from './migration-evidence';
import {sameDocument} from './migration-convert';

type InventoryEvidence=Pick<MigrationInventory,'project'|'modules'|'diagnostics'>;
type RootEvidence={readonly project:DocumentObject;readonly inventory:Pick<MigrationInventory,'modules'|'templates'>};

const requirement=<T>(satisfied:(e:T)=>boolean,message:string):Validator<T>=>
    ()=>e=>satisfied(e)?[]:[message];
const converted=(pair:MigrationPair)=>pair.current.state==='valid'&&pair.state!=='conflict'&&pair.state!=='invalid';
const discoveryErrors=new Set(['scan-failed','duplicate-legacy-module','duplicate-current-module']);

/** Inventory requirements are independent. The command reports the first
 * failure, before acquiring the root documents, as in the original workflow. */
export const packageManagerInventoryErrors=combineValidators<InventoryEvidence>(
    requirement(e=>converted(e.project),'Convert the project configuration before package manager migration'),
    requirement(e=>e.modules.every(converted)&&!e.diagnostics.some(d=>d.severity==='error'&&discoveryErrors.has(d.code)),
        'Convert all valid module descriptors before package manager migration'),
    requirement(e=>!e.diagnostics.some(d=>d.severity==='error'&&d.code==='current-workspace-validation'),
        'Invalid V2 workspace; see migration status --full')
)('package manager migration');

/** Check registration eligibility only after the root documents are decoded. */
export const packageManagerRootErrors=combineValidators<RootEvidence>(
    requirement(e=>e.project.template===undefined,'Root template already registered; edit its source files instead of repeating package manager migration'),
    requirement(e=>e.inventory.modules.every(m=>m.directory!=='.'),'Root template conflicts with a module at the project root'),
    requirement(e=>e.inventory.modules.every(m=>m.current.template!=='workspace'),'Template name workspace is already used by a module; choose a different root template manually'),
    requirement(e=>e.project.templates===undefined||typeof e.project.templates==='string',
        'Package manager migration requires a folder template catalogue; register the root template manually'),
    requirement(e=>e.project.templates!==undefined||!e.inventory.templates.current.length,
        'Existing inherited or unregistered template catalogue requires manual root template registration')
)('workspace root registration');

const object=(v:DocumentValue|undefined,label:string):DocumentObject=>{
    if(!isDocumentObject(v))throw Error(label+': expected an object');
    return v;
};
export const packageManagerDictionary=(v:DocumentValue|undefined,label:string)=>v===undefined?{}:object(v,label);
const safe=(v:DocumentValue):boolean=>Array.isArray(v)?v.every(safe):!isDocumentObject(v)||
    Object.entries(v).every(([k,x])=>!['__proto__','constructor','prototype'].includes(k)&&safe(x));

export function packageManagerDocument(v:DocumentValue,label:string):DocumentObject{
    const doc=object(v,label);
    if(!safe(doc))throw Error('Unsafe document keys: '+label);
    return doc;
}

export function splitPackageManagerManifest(manifest:DocumentObject){
    const {packageManager,workspaces,resolutions,...rest}=manifest;
    if(packageManager!==undefined&&typeof packageManager!=='string')throw Error('Invalid packageManager in package.json');
    return {packageManager,workspaces,resolutions,rest};
}

function packages(v:DocumentValue|undefined,label:string):string[]{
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

/** Validate both authored sources, even when pnpm takes precedence. Fallback
 * directories are validated only if neither package manager declares patterns. */
export function selectWorkspacePatterns(workspaces:DocumentValue|undefined,existing:DocumentValue|undefined,modules:readonly Pick<MigrationModule,'directory'>[]){
    const oldPackages=workspaces===undefined?undefined:yarnPackages(workspaces);
    const existingPackages=existing===undefined?undefined:packages(existing,'pnpm-workspace.yaml packages');
    if(oldPackages&&existingPackages&&!sameDocument(oldPackages,existingPackages))
        throw Error('Existing pnpm workspace packages differ from legacy workspaces; reconcile manually');
    return {patterns:existingPackages??oldPackages??packages(modules.filter(m=>m.directory!=='.').map(m=>m.directory).sort(),'module directories'),
        warning:oldPackages||existingPackages?'Workspace patterns retained; verify pnpm includes all intended modules and excludes generated artifacts.':
            'Workspace packages derived from converted module directories; add any unmanaged packages explicitly.'};
}

/** Supported Yarn descriptors are package names and npm semver selectors.
 * Reject ancestry, path, protocol and other selectors rather than broadening them. */
function resolutionSelector(key:string):string{
    const m=/^((?:@[a-zA-Z0-9_.-]+\/)?[a-zA-Z0-9_.-]+)(?:@(?:npm:)?([0-9xX*^~<>=| .-]+))?$/.exec(key);
    if(!m)throw Error('Unsupported Yarn resolution selector: '+key);
    return m[1]+(m[2]?'@'+m[2]:'');
}
function mergeOverrides(...sources:DocumentObject[]):DocumentObject{
    const result:Record<string,DocumentValue>={};
    for(const source of sources)for(const [k,v] of Object.entries(source)){
        if(typeof v!=='string'||!v.trim())throw Error('Expected a non-empty override for '+k);
        if(Object.hasOwn(result,k)&&result[k]!==v)throw Error('Conflicting dependency override: '+k);
        result[k]=v;
    }
    return result;
}

function retainedManifest(rest:DocumentObject,pnpm:DocumentObject):DocumentObject{
    if(pnpm.overrides===undefined)return {...rest};
    const {pnpm:_,...otherFields}=rest;
    const {overrides:__,...settings}=pnpm;
    return Object.keys(settings).length?{...rest,pnpm:settings}:otherFields;
}

/** Transfer compatible overrides without mutating any input. Keep the
 * original pnpm policy for the existing security and build-permission rules. */
export function reconcilePackageOverrides(rest:DocumentObject,resolutions:DocumentValue|undefined,workspace:DocumentObject){
    const converted=mergeOverrides(...Object.entries(packageManagerDictionary(resolutions,'resolutions')).map(([k,v])=>({[resolutionSelector(k)]:v})));
    const pnpm=packageManagerDictionary(rest.pnpm,'package.json pnpm');
    const overrides=mergeOverrides(packageManagerDictionary(workspace.overrides,'workspace overrides'),packageManagerDictionary(pnpm.overrides,'package.json pnpm.overrides'),converted);
    const retained=retainedManifest(rest,pnpm);
    return {rest:retained,pnpm,overrides,warnings:retained.pnpm===undefined?[]:[
        'Other package.json pnpm settings retained; review compatibility with the selected pnpm version.'
    ]};
}
