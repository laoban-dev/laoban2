import {decodeDocument,isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject,LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {projectModuleContextsMatching,rootTemplateContext} from '@laoban/module-discovery';
import type {LoadedWorkspace,ModuleContext} from '@laoban/module-discovery';
import {prepareUpdates} from '@laoban/generation';
import type {UpdateAccess} from '@laoban/generation';
import {valueOrThrow} from '@laoban/errors';
import type {MigrationDiagnostic} from './migration-inventory';

const dependencyFields=['dependencies','devDependencies','optionalDependencies','peerDependencies'] as const;
type DependencyField=typeof dependencyFields[number];
type SourceKind='url'|'git'|'local'|'unsupported-protocol';
export const packageCompatibilityCode='package-manager-incompatibility';
export const packageCompatibilityUnavailable='package-manager-compatibility-unavailable';

/** Classify authored npm specifiers, not package names or resolved lock entries. */
export function nonRegistryDependencySource(specifier:string):SourceKind|undefined{
    const s=specifier.trim();
    if(!s||s.includes('${')||/^(?:npm|workspace|catalog):/i.test(s))return undefined;
    if(/^https?:\/\//i.test(s))return 'url';
    if(/^(?:file|link|portal):/i.test(s)||/^(?:\.{1,2}[\\/]|[\\/]|[a-z]:[\\/])/i.test(s)||/^[^:/\\]+\.t(?:ar\.)?gz$/i.test(s))return 'local';
    if(/^(?:git(?:\+[^:]+)?|ssh|github|gitlab|bitbucket|gist):/i.test(s)||/^git@[^:]+:/i.test(s)||
        /^[\w][\w.-]*\/[\w.-]+(?:#[^\s]+)?$/.test(s))return 'git';
    if(/^[a-z][a-z0-9+.-]*:/i.test(s))return 'unsupported-protocol';
    return undefined;
}

/** URLs may contain registry tokens. Report the location but never echo userinfo,
 * query parameters or fragments. Do not dump malformed or opaque specifiers. */
function displaySource(source:string,kind:SourceKind):string{
    const s=source.trim();
    if(/\s|[\x00-\x1f\x7f]/.test(s))return '(source redacted)';
    if(kind==='url'||/^[a-z][a-z0-9+.-]*:\/\//i.test(s)){
        try{const url=new URL(s);url.username='';url.password='';url.search='';url.hash='';return url.toString();}
        catch{return '(source redacted)';}
    }
    if(kind==='unsupported-protocol')return s.split(':')[0]+':(source omitted)';
    return s.replace(/^([^@/]+)@([^:]+):/,'$2:').split(/[?#]/)[0]!;
}

interface Descriptor {
    readonly directory:string;
    readonly path:string;
    readonly document:DocumentObject;
}
interface DependencyEntry {
    readonly field:DependencyField;
    readonly name:string;
    readonly specifier:string;
    readonly path:string;
}
function entries(doc:unknown,path:string):DependencyEntry[]{
    if(!isDocumentObject(doc))return [];
    return dependencyFields.flatMap(field=>{
        const deps=doc[field];
        return isDocumentObject(deps)?Object.entries(deps).flatMap(([name,specifier])=>
            typeof specifier==='string'?[{field,name,specifier,path}]:[]):[];
    });
}
const key=(e:DependencyEntry)=>e.field+':'+e.name;
function warnings(directory:string,dependencies:readonly DependencyEntry[],allowExoticSubdeps:boolean):MigrationDiagnostic[]{
    return dependencies.flatMap(({field,name,specifier,path})=>{
        const kind=nonRegistryDependencySource(specifier);
        // URL/git declarations at the workspace root are explicit direct
        // choices. Local/unsupported protocols still deserve portability review.
        if(!kind||(directory==='.'||allowExoticSubdeps)&&(kind==='url'||kind==='git'))return [];
        const source=displaySource(specifier,kind);
        const reason=kind==='url'||kind==='git'?'pnpm may reject non-registry subdependencies when blockExoticSubdeps is enabled.':
            kind==='local'?'Local dependency source: review portability and pnpm workspace compatibility.':
                'Non-standard dependency protocol: review pnpm support.';
        return [{severity:'warning',code:packageCompatibilityCode,path,module:directory,dependency:name,dependencyField:field,source,sourceKind:kind,
            message:field+'.'+name+' = '+source+'. '+reason}];
    });
}

/** Read-only preview, with literal authored/current manifest fallback until the
 * V2 workspace can be generated. Every module is independent so one bad
 * template cannot hide findings from other modules. */
export async function inspectPackageCompatibility(
    files:LocalFileAccess,formats:StructuredFileFormats,workspace:LoadedWorkspace|undefined,
    descriptors:readonly Descriptor[],access:Pick<UpdateAccess,'observe'>,workspaceConfigurationUnknown=false
):Promise<MigrationDiagnostic[]>{
    const result:MigrationDiagnostic[]=[];
    const seen=new Set<string>();
    const pathFor=(directory:string)=>directory==='.'?'package.json':directory+'/package.json';
    const unavailable=(directory:string)=>result.push({severity:'warning',code:packageCompatibilityUnavailable,path:pathFor(directory),
        message:'Could not preview the effective package manifest; checking only available literal declarations and existing manifest.'});
    const decode=(path:string,bytes:Uint8Array)=>{
        const doc=valueOrThrow(decodeDocument(files.paths,path,bytes,formats));
        if(!isDocumentObject(doc))throw Error('Expected document object');
        return doc;
    };
    const read=async(directory:string,target='package.json')=>{
        const existing=await access.observe(directory,target);
        if(existing.kind==='directory')throw Error('Expected ordinary file: '+target);
        return existing.kind==='file'?decode(directory==='.'?target:directory+'/'+target,existing.bytes):undefined;
    };
    async function fallback(directory:string,descriptor?:Descriptor){
        const path=pathFor(directory),all=new Map<string,DependencyEntry>();
        const add=(es:DependencyEntry[])=>es.forEach(e=>all.set(key(e),e));
        try{add(entries(await read(directory),path));}catch{unavailable(directory);}
        if(descriptor){
            const d=descriptor.document;
            // Explicit declaration wins over an old generated manifest.
            add(entries(d.packageJson,descriptor.path));
            if(isDocumentObject(d.contributions))add(entries(d.contributions['package.json'],descriptor.path));
        }
        result.push(...warnings(directory,[...all.values()],allowExoticSubdeps));
    }
    const byDirectory=new Map(descriptors.map(d=>[d.directory,d]));
    // Cache shared template source bytes across independent generation plans.
    const reads=new Map<string,Promise<Uint8Array>>();
    const sources:LocalFileAccess={...files,readBytes:path=>{
        let pending=reads.get(path);
        if(!pending){pending=Promise.resolve().then(()=>files.readBytes(path));reads.set(path,pending);}
        return pending;
    }};
    const readOnly:UpdateAccess={observe:access.observe,write:async()=>{throw Error('Compatibility preview is read-only');}};
    async function previewDocument(directory:string,target:string,contexts:readonly ModuleContext[]){
        const plan=valueOrThrow(await prepareUpdates(sources,readOnly,contexts,{formats}));
        const generated=plan.modules[0]?.files.find(f=>f.target===target);
        return generated&&(generated.action==='create'||generated.action==='replace'||generated.action==='unchanged')
            ?decode(directory==='.'?target:directory+'/'+target,generated.bytes):read(directory,target);
    }
    // Only an explicit boolean false disables this check. The managed root
    // preview takes precedence over stale generated files, just as for modules.
    // A failed preview must not silently accept an obsolete permissive setting.
    async function exoticSubdepsAllowed():Promise<boolean>{
        if(workspaceConfigurationUnknown)return false;
        const target='pnpm-workspace.yaml';
        try{
            const project=workspace?.projects[0];
            const context=project?valueOrThrow(rootTemplateContext(files.paths,project)):undefined;
            const contexts=context?[context]:project?valueOrThrow(projectModuleContextsMatching(files.paths,(_,m)=>m.directory==='.',project)):[];
            const document=contexts.length?await previewDocument('.',target,contexts):await read('.',target);
            return document?.blockExoticSubdeps===false;
        }catch{
            result.push({severity:'warning',code:packageCompatibilityUnavailable,path:target,
                message:'Could not inspect the effective workspace settings; checking exotic dependencies conservatively.'});
            return false;
        }
    }
    const allowExoticSubdeps=await exoticSubdepsAllowed();
    for(const project of workspace?.projects??[])for(const module of project.modules){
        const directory=module.directory.replace(/\\/g,'/');
        seen.add(directory);
        try{
            if(!module.effectiveTemplate){await fallback(directory,byDirectory.get(directory));continue;}
            const contexts=valueOrThrow(projectModuleContextsMatching(files.paths,(_,m)=>m.directory===module.directory,project));
            const doc=await previewDocument(directory,'package.json',contexts);
            result.push(...warnings(directory,entries(doc,pathFor(directory)),allowExoticSubdeps));
        }catch{unavailable(directory);await fallback(directory,byDirectory.get(directory));}
    }
    for(const descriptor of descriptors)if(!seen.has(descriptor.directory)){
        await fallback(descriptor.directory,descriptor);
    }
    if(!seen.has('.')&&!byDirectory.has('.'))await fallback('.');
    return result.filter((d,i)=>result.findIndex(other=>other.code===d.code&&other.path===d.path&&other.message===d.message)===i)
        .sort((a,b)=>a.path.localeCompare(b.path)||a.message.localeCompare(b.message));
}
export const packageCompatibilityDiagnostics=(diagnostics:readonly MigrationDiagnostic[])=>diagnostics.filter(d=>
    d.code===packageCompatibilityCode||d.code===packageCompatibilityUnavailable);
export function renderPackageCompatibility(diagnostics:readonly MigrationDiagnostic[],full:boolean):string{
    const findings=packageCompatibilityDiagnostics(diagnostics);
    const count=findings.filter(d=>d.code===packageCompatibilityCode).length;
    const incomplete=findings.length-count;
    return 'Package manager compatibility: '+count+' warning(s)'+(incomplete?'; '+incomplete+' incomplete preview(s)':'')+'\n'+
        (full?findings.map(d=>'  WARNING ['+d.code+'] '+d.path+': '+d.message+'\n').join(''):'');
}
