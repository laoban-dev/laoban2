import {decodeDocument,isDocumentObject} from '@laoban/config-discovery';
import type {LocalFileAccess,StructuredFileFormats,DocumentObject} from '@laoban/config-discovery';
import {valueOrThrow} from '@laoban/errors';
import {portablePath} from '@laoban/template-config';
import {bundled,bundledTarget} from './migration-source-access';
import type {MigrationPaths} from './migration-source-access';
import {templateParents,declaredTemplateEntries} from './migration-legacy-template-rules';
import {conversionParent,conversionParentDeletes,convertLegacyFileDeclaration,parentOf,sameTemplateBytes} from './migration-template-conversion-rules';
import type {LegacyFile,LegacyTemplate,ResolveTemplateReference} from './migration-template-conversion-rules';

/** Conversion retains bytes for later preflight (inventory only inspects).
 * Keep virtual bundle identities and native relative source paths distinct. */
export function templateSourceReader(files:LocalFileAccess,paths:MigrationPaths,root:string,resources:ReadonlyMap<string,string>){
    const cache=new Map<string,Uint8Array>(),inspect=files.inspectEntry??files.inspect;
    const readNative=async(path:string)=>{
        valueOrThrow(portablePath(path));
        let current=root;
        const parts=path.split('/');
        for(const [i,part] of parts.entries()){
            current=paths.join(current,part);
            if(await inspect(current)!==(i===parts.length-1?'file':'directory'))throw Error('Missing or nonordinary source: '+path);
        }
        return files.readBytes(current);
    };
    const readUncached=async(path:string)=>{
        if(!bundled(path))return readNative(path);
        const text=resources.get(path.slice('@laoban@/'.length));
        if(text===undefined)throw Error('Missing bundled source: '+path);
        return new TextEncoder().encode(text);
    };
    const read=async(path:string)=>{
        const cached=cache.get(path);
        if(cached)return cached;
        const bytes=await readUncached(path);
        cache.set(path,bytes);
        return bytes;
    };
    const resolve:ResolveTemplateReference=(base,ref)=>{
        if(bundled(base)||ref.startsWith('@laoban@')){
            const result=bundledTarget(base,ref);
            if(!result)throw Error('Unsafe bundled reference: '+ref);
            return result;
        }
        if(paths.isAbsolute(ref)||/^[a-z][a-z0-9+.-]*:/i.test(ref))throw Error('External reference: '+ref);
        return valueOrThrow(portablePath(paths.relative(root,paths.resolve(root,base,ref)).split(paths.sep).join('/')));
    };
    const verifyUnchanged=async()=>{
        for(const [path,before] of cache)
            if(!sameTemplateBytes(before,await readUncached(path)))throw Error('Legacy template source changed: '+path);
    };
    return {read,resolve,verifyUnchanged};
}
type TemplateSource=Pick<ReturnType<typeof templateSourceReader>,'read'|'resolve'>;

interface InheritedFiles {readonly files:Map<string,LegacyFile>;readonly parents:string[];deleted:boolean}
/** Parent edges are processed in authored order. Apply deletes after merging
 * each parent, even when a later parent may reintroduce the same file. */
async function inheritFiles(doc:DocumentObject,folder:string,source:TemplateSource,load:(descriptor:string)=>Promise<LegacyTemplate>):Promise<InheritedFiles>{
    const result:InheritedFiles={files:new Map(),parents:[],deleted:false};
    for(const item of templateParents(doc)){
        const path=source.resolve(folder,conversionParent(item))+'/.template.json';
        result.parents.push(path);
        for(const [target,file] of (await load(path)).files)result.files.set(target,file);
        for(const target of conversionParentDeletes(item)){
            result.files.delete(target);result.deleted=true;
        }
    }
    return result;
}
function convertOwnFiles(descriptor:string,doc:DocumentObject,formats:StructuredFileFormats,source:TemplateSource,
                         inherited:InheritedFiles,warnings:Set<string>):LegacyTemplate{
    const entries=declaredTemplateEntries(doc);
    if(!entries)throw Error('Expected template files array or map');
    const own=new Set<string>();
    for(const entry of entries){
        const converted=convertLegacyFileDeclaration(descriptor,doc,entry,inherited.files,formats,source.resolve);
        if(converted.kind==='directory'){own.add(converted.target);warnings.add(converted.warning);}
        else{own.add(converted.file.target);inherited.files.set(converted.file.target,converted.file);}
    }
    return {...inherited,own};
}

/** Memoization is scoped to a single conversion, with no new file reads
 * when choosing whether a registered parent can be preserved. */
export function effectiveTemplateLoader(source:TemplateSource,paths:LocalFileAccess['paths'],formats:StructuredFileFormats,warnings:Set<string>){
    const cached=new Map<string,LegacyTemplate>(),active=new Set<string>();
    async function load(descriptor:string):Promise<LegacyTemplate>{
        const previous=cached.get(descriptor);
        if(previous)return previous;
        if(active.has(descriptor))throw Error('Template inheritance cycle: '+descriptor);
        active.add(descriptor);
        try{
            const doc=valueOrThrow(decodeDocument(paths,descriptor,await source.read(descriptor),formats));
            if(!isDocumentObject(doc))throw Error('Expected template object');
            const inherited=await inheritFiles(doc,parentOf(descriptor),source,load);
            const result=convertOwnFiles(descriptor,doc,formats,source,inherited,warnings);
            cached.set(descriptor,result);
            return result;
        }finally{active.delete(descriptor);}
    }
    return {load,cached:cached as ReadonlyMap<string,LegacyTemplate>};
}
