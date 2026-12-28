import {configurationReferences,decodeDocument,isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject,DocumentValue,LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {valueOrThrow} from '@laoban/errors';
import {deepCombineTwoObject} from '@laoban/records';
import {portablePath} from '@laoban/template-config';
import {bundled,bundledTarget} from './migration-source-access';
import type {MigrationPaths} from './migration-source-access';
import {requireDocumentObject} from './migration-document-validation';
import {sameObservation} from './migration-convert';

const prefix='@laoban@/';
const parentOf=(path:string)=>path.includes('/')?path.slice(0,path.lastIndexOf('/')):'.';
const safe=(v:DocumentValue):boolean=>Array.isArray(v)?v.every(safe):!isDocumentObject(v)||
    Object.entries(v).every(([k,x])=>!['__proto__','constructor','prototype'].includes(k)&&safe(x));

/** Conversion requires a portable relative path and ordinary ancestors.
 * Unlike inventory, missing or nonordinary inputs are fatal. */
async function readLocal(files:LocalFileAccess,paths:MigrationPaths,root:string,path:string):Promise<Uint8Array>{
    valueOrThrow(portablePath(path));
    const inspect=files.inspectEntry??files.inspect;
    let current=root;
    const parts=path.split('/');
    for(const [i,part] of parts.entries()){
        current=paths.join(current,part);
        if(await inspect(current)!==(i===parts.length-1?'file':'directory'))throw Error('Missing or nonordinary configuration input: '+path);
    }
    return files.readBytes(current);
}
function resolveParent(paths:MigrationPaths,root:string,base:string,ref:string):string{
    if(bundled(base)||ref.startsWith('@laoban@')){
        const resolved=bundledTarget(base,ref);
        if(!resolved)throw Error('Unsafe bundled configuration reference: '+ref);
        return resolved;
    }
    if(paths.isAbsolute(ref)||/^[a-z][a-z0-9+.-]*:/i.test(ref))throw Error('External configuration reference: '+ref);
    return valueOrThrow(portablePath(paths.relative(root,paths.resolve(root,base,ref)).split(paths.sep).join('/')));
}

export interface EffectiveLegacyProject {
    readonly document:DocumentObject;
    /** Only native inputs need to be reobserved before writes. */
    readonly localSources:ReadonlyMap<string,Uint8Array>;
}

/** Each effective parent is loaded once, then merged at *each* authored
 * edge, including diamonds. The inventory's de-duplicated declarations are
 * not equivalent to the effective conversion document. */
export async function loadLegacyProjectConfiguration(files:LocalFileAccess,paths:MigrationPaths,formats:StructuredFileFormats,
                                                     root:string,resources:ReadonlyMap<string,string>):Promise<EffectiveLegacyProject>{
    const localSources=new Map<string,Uint8Array>(),cache=new Map<string,DocumentObject>(),active=new Set<string>();
    const read=async(path:string)=>{
        if(bundled(path)){
            const source=resources.get(path.slice(prefix.length));
            if(source===undefined)throw Error('Missing bundled configuration: '+path);
            return new TextEncoder().encode(source);
        }
        const bytes=await readLocal(files,paths,root,path);
        localSources.set(path,bytes);
        return bytes;
    };
    async function merge(path:string):Promise<DocumentObject>{
        const doc=requireDocumentObject(valueOrThrow(decodeDocument(files.paths,path,await read(path),formats)),path);
        if(!safe(doc))throw Error(path+': unsafe configuration key');
        const {parents,...own}=doc;
        let merged:DocumentObject={};
        for(const ref of valueOrThrow(configurationReferences(doc)))
            merged=deepCombineTwoObject(merged,await load(resolveParent(paths,root,parentOf(path),ref)));
        return deepCombineTwoObject(merged,own);
    }
    async function load(path:string):Promise<DocumentObject>{
        if(active.has(path))throw Error('Legacy configuration parent cycle: '+path);
        const cached=cache.get(path);
        if(cached)return cached;
        active.add(path);
        try{
            const merged=await merge(path);
            cache.set(path,merged);
            return merged;
        }finally{active.delete(path);}
    }
    return {document:await load('laoban.json'),localSources};
}

export async function verifyLegacyProjectSources(files:LocalFileAccess,paths:MigrationPaths,root:string,
                                                sources:EffectiveLegacyProject['localSources']):Promise<void>{
    for(const [path,before] of sources){
        const after=await readLocal(files,paths,root,path);
        if(!sameObservation({kind:'file',bytes:before},{kind:'file',bytes:after}))throw Error('Legacy configuration changed: '+path);
    }
}
