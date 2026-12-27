import {isDocumentObject,readLocalDocument,resolveProjectDirectory} from '@laoban/config-discovery';
import type {DocumentObject,LocalFileAccess,PathOperations,StructuredFileFormats} from '@laoban/config-discovery';
import {nonBlank} from '@laoban/module-discovery';
import {errors,isErrors,value,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {migrationFindings} from './migration-evidence';
import type {MigrationDiagnostic,MigrationFile} from './migration-evidence';

/** Native paths are supplied by the composition root, just like file access. */
export type MigrationPaths = Pick<PathOperations,'dirname'|'join'|'relative'|'resolve'|'isAbsolute'|'sep'>;
export const slash=(p:string)=>p.replace(/\\/g,'/');
const bundlePrefix='@laoban@/';
export const bundled=(path:string)=>path.startsWith(bundlePrefix);
const external=(ref:string)=>ref.startsWith('@laoban@')||/^[a-z][a-z0-9+.-]*:\/\//i.test(ref);
/** A virtual resource identity is never a native file path. Absolute aliases
 * must be canonical; relative references may ascend only inside the bundle. */
export function bundledTarget(base:string,ref:string):string|undefined{
    const explicit=ref.startsWith('@laoban@');
    const tail=explicit?ref.slice(bundlePrefix.length):ref;
    if(explicit&&!bundled(ref)||!tail||/[\\:\x00-\x1f\x7f]/.test(tail)||tail.startsWith('/'))return undefined;
    const parts=explicit?[]:base.slice(bundlePrefix.length).split('/').filter(Boolean);
    for(const part of tail.split('/')){
        if(part==='.'||part==='..'){
            if(explicit)return undefined;
            if(part==='..'&&!parts.pop())return undefined;
        }else if(!part)return undefined;
        else parts.push(part);
    }
    return parts.length?bundlePrefix+parts.join('/'):undefined;
}

/** This discovery must work before a V2 workspace exists, and must not follow
 * nested projects or links. The nearest legacy or V2 marker owns the inventory. */
export async function findMigrationRoot(files:LocalFileAccess,paths:MigrationPaths,start:string):Promise<ErrorsOr<string>> {
    const {dirname,join}=paths;
    const resolved=await resolveProjectDirectory(files,start);
    if(isErrors(resolved))return resolved;
    const inspect=files.inspectEntry??files.inspect;
    try{
        for(let dir=resolved.value;;dir=dirname(dir)){
            if(await inspect(join(dir,'laoban.json'))!==undefined||await inspect(join(dir,'.laoban'))!==undefined)return value(dir);
            if(dirname(dir)===dir||await inspect(join(dir,'.git'))!==undefined)break;
        }
        return errors('No Laoban 1 or Laoban 2 project found above '+start);
    }catch(e){return makeErrorFromException('Find migration root',e);}
}

export interface AcquiredFile {
    readonly file:MigrationFile;
    readonly document?:DocumentObject;
    readonly diagnostics:readonly MigrationDiagnostic[];
}
type DocumentValidation=(doc:DocumentObject)=>readonly MigrationDiagnostic[];
type EntryKind=Awaited<ReturnType<LocalFileAccess['inspect']>>;

function acquired(path:string,state:MigrationFile['state'],diagnostics:readonly MigrationDiagnostic[]=[],doc?:DocumentObject):AcquiredFile {
    return {file:{path,state,...(nonBlank(doc?.name)?{name:doc.name}:{}),
        ...(nonBlank(doc?.template)?{template:doc.template}:{})},...(doc?{document:doc}:{}),diagnostics};
}
export const resolvedState=(path:string):'bundled'|'local'=>bundled(path)?'bundled':'local';

function bundledKind(resources:ReadonlyMap<string,string>,path:string):EntryKind {
    const key=path.slice(bundlePrefix.length);
    if(resources.has(key))return 'file';
    return [...resources.keys()].some(name=>name.startsWith(key.replace(/\/$/,'')+'/'))?'directory':undefined;
}

/** Inventory has its own offline, bounded source semantics. A bundle identity
 * must never fall back to local IO, and linked ancestors must not be followed. */
export function migrationSourceAccess(files:LocalFileAccess,paths:MigrationPaths,formats:StructuredFileFormats,
    root:string,legacyResources:ReadonlyMap<string,string>){
    const {dirname,join,relative,resolve,isAbsolute,sep}=paths;
    const within=(base:string,path:string)=>{const r=relative(base,path);return !isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep);};
    const inspect=files.inspectEntry??files.inspect;
    const list=files.readDirectoryEntries;
    if(!list)throw Error('Migration discovery requires directory listing support');
    const label=(path:string)=>bundled(path)?path:slash(relative(root,path)||'.');
    const parentDirectory=(path:string)=>bundled(path)?path.lastIndexOf('/')===bundlePrefix.length-1?bundlePrefix:path.slice(0,path.lastIndexOf('/')):dirname(path);
    const childPath=(base:string,name:string)=>bundled(base)?base.replace(/\/$/,'')+'/'+name:join(base,name);
    function legacyTarget(base:string,ref:string):string|undefined{
        if(ref.startsWith('@laoban@')||bundled(base))return bundledTarget(base,ref);
        if(external(ref))return undefined;
        const target=resolve(base,ref);
        return within(root,target)?target:undefined;
    }
    async function ordinary(path:string):Promise<EntryKind>{
        if(bundled(path))return bundledKind(legacyResources,path);
        if(!within(root,path))throw Error('Path outside project: '+label(path));
        const parts=relative(root,path).split(sep).filter(Boolean);
        let current=root;
        for(const [i,part] of parts.entries()){
            current=join(current,part);
            const kind=await inspect(current);
            if(i===parts.length-1||kind===undefined)return kind;
            if(kind!=='directory')throw Error('Expected ordinary directory: '+label(current));
        }
        return 'directory';
    }
    const readNative=files.readBytes;
    const read=async(path:string)=>bundled(path)?new TextEncoder().encode(legacyResources.get(path.slice(bundlePrefix.length))!):readNative(path);
    async function document(path:string,...validations:readonly DocumentValidation[]):Promise<AcquiredFile>{
        const name=label(path);
        const findings:MigrationDiagnostic[]=[];
        const invalid=(code:string,message:string)=>acquired(name,'invalid',[...findings,{severity:'error',code,path:name,message}]);
        try{
            const kind=await ordinary(path);
            if(kind===undefined)return acquired(name,'missing');
            if(kind!=='file')return invalid('not-ordinary-file','Expected an ordinary file');
            const decoded=await readLocalDocument(files.paths,read,path,formats);
            if(isErrors(decoded))return acquired(name,'invalid',migrationFindings('invalid-document',name,decoded));
            if(!isDocumentObject(decoded.value))return invalid('invalid-document','Expected an object');
            for(const validate of validations)findings.push(...validate(decoded.value));
            return acquired(name,findings.some(d=>d.severity==='error')?'invalid':'valid',findings,decoded.value);
        }catch(e){return invalid('read-failed',String(e));}
    }
    return {within,label,parentDirectory,childPath,legacyTarget,ordinary,document,inspect,list};
}
