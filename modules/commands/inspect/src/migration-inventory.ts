import {isDocumentObject,readLocalDocument,resolveProjectDirectory,configurationReferences,canonicaliseContribution} from '@laoban/config-discovery';
import type {DocumentObject,LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {duplicateModuleNameErrors,nonBlank,parseModule,parseModuleDependencies,parseProject,readVersionSnapshot,rootTemplateContext} from '@laoban/module-discovery';
import {releaseVersion} from '@laoban/script-config';
import type {ExecutorSyntax} from '@laoban/script-config';
import {errors,isErrors,value,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {LoadedWorkspace} from '@laoban/module-discovery';
import {inspectPackageCompatibility} from './migration-package-compatibility';
import {isRetiredLegacyPostProcessor} from './migration-post-processors';
import type {LoadWorkspace} from './module-knowledge';
import {assessMigrationReadiness} from './migration-readiness';
import type {MigrationReadiness} from './migration-readiness';
import type {UpdateAccess} from '@laoban/generation';

/** Native paths are supplied by the composition root, just like file access. */
export interface MigrationPaths {
    readonly dirname:(path:string)=>string;
    readonly join:(...parts:string[])=>string;
    readonly relative:(from:string,to:string)=>string;
    readonly resolve:(...parts:string[])=>string;
    readonly isAbsolute:(path:string)=>boolean;
    readonly sep:string;
}
export type MigrationState = 'absent'|'legacy-only'|'new-only'|'both'|'invalid'|'conflict';
export interface MigrationDiagnostic {
    readonly severity:'error'|'warning';
    readonly code:string;
    readonly path:string;
    readonly message:string;
    readonly module?:string;
    readonly dependency?:string;
    readonly dependencyField?:string;
    readonly source?:string;
    readonly sourceKind?:string;
}
export interface MigrationFile {
    readonly path:string;
    readonly state:'missing'|'valid'|'invalid';
    readonly name?:string;
    readonly template?:string;
    readonly version?:string;
}
export interface MigrationPair {
    readonly legacy:MigrationFile;
    readonly current:MigrationFile;
    readonly state:MigrationState;
}
export interface MigrationModule extends MigrationPair {readonly directory:string}
export interface MigrationTemplate {
    readonly name:string;
    readonly path:string;
    readonly state:'valid'|'invalid'|'unresolved';
    readonly sources:readonly string[];
}
export interface MigrationReference {
    readonly from:string;
    readonly reference:string;
    readonly state:'local'|'bundled'|'unresolved'|'missing'|'invalid';
}
export interface MigrationTemplateReference extends MigrationReference {readonly kind:'parent'|'post-processor'|'source'}
export interface MigrationCounts {
    readonly legacy:number;
    readonly current:number;
    readonly both:number;
    readonly legacyOnly:number;
    readonly newOnly:number;
    readonly invalid:number;
    readonly conflict:number;
}
type RootFileManagement='managed'|'unmanaged'|'unknown';
export interface MigrationInventory {
    readonly root:string;
    readonly status:'not-started'|'in-progress'|'new-only'|'partial';
    readonly readiness:MigrationReadiness;
    readonly legacyCleanup:'pending'|'not-detected';
    readonly project:MigrationPair;
    readonly version:MigrationPair;
    readonly modules:readonly MigrationModule[];
    readonly templates:{readonly legacy:readonly MigrationTemplate[];readonly current:readonly MigrationTemplate[];readonly currentComplete:boolean};
    readonly packageManager?:{
        readonly declared?:string;
        readonly manifest:MigrationFile['state'];
        readonly workspace:MigrationFile['state'];
        readonly lockfiles:readonly string[];
        readonly rootTemplate?:string;
        readonly rootFiles:{readonly manifest:RootFileManagement;readonly workspace:RootFileManagement};
    };
    readonly legacyParents:readonly MigrationReference[];
    readonly legacyTemplateReferences:readonly MigrationTemplateReference[];
    readonly legacyScripts:readonly {readonly name:string;readonly from:string}[];
    readonly diagnostics:readonly MigrationDiagnostic[];
    readonly summary:{readonly project:MigrationCounts;readonly version:MigrationCounts;readonly modules:MigrationCounts;
        readonly templates:{readonly legacy:number;readonly current:number};readonly errors:number;readonly warnings:number};
}
interface AcquiredFile {readonly file:MigrationFile;readonly document?:DocumentObject}
const slash=(p:string)=>p.replace(/\\/g,'/');
const legacyName='package.details.json', currentName='module.laoban.yaml';
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const present=(f:MigrationFile)=>f.state!=='missing';
export function migrationPair(legacy:MigrationFile,current:MigrationFile,conflict=false):MigrationPair {
    const state:MigrationState=legacy.state==='invalid'||current.state==='invalid'?'invalid':
        conflict?'conflict':present(legacy)&&present(current)?'both':present(legacy)?'legacy-only':present(current)?'new-only':'absent';
    return {legacy,current,state};
}
export function migrationCounts(pairs:readonly MigrationPair[]):MigrationCounts {
    return {legacy:pairs.filter(p=>present(p.legacy)).length,current:pairs.filter(p=>present(p.current)).length,
        both:pairs.filter(p=>p.state==='both').length,legacyOnly:pairs.filter(p=>p.state==='legacy-only').length,
        newOnly:pairs.filter(p=>p.state==='new-only').length,invalid:pairs.filter(p=>p.state==='invalid').length,
        conflict:pairs.filter(p=>p.state==='conflict').length};
}
const bundlePrefix='@laoban@/';
const bundled=(path:string)=>path.startsWith(bundlePrefix);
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

/** Read-only acquisition. Each bad input becomes a finding, rather than
 * aborting discovery of the rest of the workspace. No document contents are
 * included in output (in particular template .env/.npmrc contents). */
export async function discoverMigration(files:LocalFileAccess,paths:MigrationPaths,formats:StructuredFileFormats,root:string,
                                        loadWorkspace:LoadWorkspace,syntax?:ExecutorSyntax,legacyResources:ReadonlyMap<string,string>=new Map(),packageCompatibility=false,readinessAccess?:Pick<UpdateAccess,'observe'>):Promise<MigrationInventory>{
    const {dirname,join,relative,resolve,isAbsolute,sep}=paths;
    const within=(base:string,path:string)=>{const r=relative(base,path);return !isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep);};
    const inspect=files.inspectEntry??files.inspect;
    const list=files.readDirectoryEntries;
    if(!list)throw Error('Migration discovery requires directory listing support');
    const diagnostics:MigrationDiagnostic[]=[];
    const label=(path:string)=>bundled(path)?path:slash(relative(root,path)||'.');
    const parentDirectory=(path:string)=>bundled(path)?path.lastIndexOf('/')===bundlePrefix.length-1?bundlePrefix:path.slice(0,path.lastIndexOf('/')):dirname(path);
    const childPath=(base:string,name:string)=>bundled(base)?base.replace(/\/$/,'')+'/'+name:join(base,name);
    function legacyTarget(base:string,ref:string):string|undefined{
        if(ref.startsWith('@laoban@')||bundled(base))return bundledTarget(base,ref);
        if(external(ref))return undefined;
        const target=resolve(base,ref);
        return within(root,target)?target:undefined;
    }
    const resolvedState=(path:string):MigrationReference['state']=>bundled(path)?'bundled':'local';
    const add=(severity:MigrationDiagnostic['severity'],code:string,path:string,message:string)=>diagnostics.push({severity,code,path:label(path),message});
    const err=(code:string,path:string,message:string)=>add('error',code,path,message);
    const warn=(code:string,path:string,message:string)=>add('warning',code,path,message);
    const report=(code:string,path:string,result:ErrorsOr<unknown>)=>{
        if(isErrors(result))for(const message of result.errors)err(code,path,message);
        for(const message of result.warnings??[])warn(code,path,message);
        return !isErrors(result);
    };
    // Refuse linked ancestors, including a linked .laoban directory.
    async function ordinary(path:string):Promise<Awaited<ReturnType<typeof inspect>>>{
        if(bundled(path)){
            const key=path.slice(bundlePrefix.length);
            if(legacyResources.has(key))return 'file';
            if([...legacyResources.keys()].some(name=>name.startsWith(key.replace(/\/$/,'')+'/')))return 'directory';
            return undefined;
        }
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
    async function document(path:string,validate?:(doc:DocumentObject)=>boolean):Promise<AcquiredFile>{
        const result=(state:MigrationFile['state'],doc?:DocumentObject):AcquiredFile=>({file:{path:label(path),state,
            ...(nonBlank(doc?.name)?{name:doc.name}:{}),...(nonBlank(doc?.template)?{template:doc.template}:{})},...(doc?{document:doc}:{})});
        try{
            const kind=await ordinary(path);
            if(kind===undefined)return result('missing');
            if(kind!=='file'){err('not-ordinary-file',path,'Expected an ordinary file');return result('invalid');}
            const decoded=await readLocalDocument(bundled(path)?async()=>new TextEncoder().encode(legacyResources.get(path.slice(bundlePrefix.length))!):files.readBytes,path,formats);
            if(isErrors(decoded)){report('invalid-document',path,decoded);return result('invalid');}
            if(!isDocumentObject(decoded.value)){err('invalid-document',path,'Expected an object');return result('invalid');}
            return result(validate&&!validate(decoded.value)?'invalid':'valid',decoded.value);
        }catch(e){err('read-failed',path,String(e));return result('invalid');}
    }
    const legacyTemplateReferences:MigrationTemplateReference[]=[];
    const legacyParents:MigrationReference[]=[],legacyScripts:{name:string;from:string}[]=[];
    const legacyRegistrations=new Map<string,{base:string;reference:string}>();
    const currentTemplates:MigrationTemplate[]=[];
    const visited=new Set<string>(),active=new Set<string>(),excluded=new Set<string>();
    let legacyParentsUnresolved=false;
    function legacyConfigValid(path:string,doc:DocumentObject):boolean{
        let valid=report('invalid-legacy-config',path,configurationReferences(doc));
        for(const key of ['templates','scripts','properties','defaultEnv']){
            if(doc[key]!==undefined&&!isDocumentObject(doc[key])){err('invalid-legacy-config',path,key+' must be an object');valid=false;}
        }
        return valid;
    }
    async function visitLegacy(path:string,acquired:AcquiredFile):Promise<void>{
        if(visited.has(path))return;
        visited.add(path);active.add(path);
        const doc=acquired.document;
        if(doc){
            for(const ref of Array.isArray(doc.parents)?doc.parents.filter(nonBlank):[]){
                const target=legacyTarget(parentDirectory(path),ref);
                let state:MigrationReference['state'];
                if(target===undefined){
                    state='unresolved';legacyParentsUnresolved=true;
                    warn('unresolved-legacy-parent',path,'Not resolved by offline migration inventory: '+ref);
                }else if(active.has(target)){
                    state='invalid';legacyParentsUnresolved=true;err('legacy-parent-cycle',path,'Configuration parent cycle: '+ref);
                }else{
                    const parent=await document(target,d=>legacyConfigValid(target,d));
                    state=parent.file.state==='valid'?resolvedState(target):parent.file.state==='missing'?'missing':'invalid';
                    if(state==='missing')err('missing-legacy-parent',path,'Missing configuration parent: '+ref);
                    if(state!=='local'&&state!=='bundled')legacyParentsUnresolved=true;
                    await visitLegacy(target,parent);
                }
                legacyParents.push({from:label(path),reference:ref,state});
            }
            if(isDocumentObject(doc.scripts))for(const name of Object.keys(doc.scripts).sort(compare))legacyScripts.push({name,from:label(path)});
            if(isDocumentObject(doc.templates))for(const [name,ref] of Object.entries(doc.templates)){
                if(!nonBlank(ref)){err('invalid-template-reference',path,'Expected template path for '+name);continue;}
                legacyRegistrations.set(name,{base:parentDirectory(path),reference:ref});
            }
        }
        active.delete(path);
    }
    const legacyPath=join(root,'laoban.json'),currentPath=join(root,'.laoban','laoban.yaml');
    const legacy=await document(legacyPath,d=>legacyConfigValid(legacyPath,d));
    const current=await document(currentPath,d=>{
        const a=report('invalid-current-config',currentPath,parseProject(root,d));
        const b=report('invalid-current-config',currentPath,canonicaliseContribution(currentPath,d,syntax));
        return a&&b;
    });
    await visitLegacy(legacyPath,legacy);
    const identityConflict=nonBlank(legacy.file.name)&&nonBlank(current.file.name)&&legacy.file.name!==current.file.name;
    if(identityConflict)err('project-identity-conflict',currentPath,'Legacy and current project names differ');
    const project=migrationPair(legacy.file,current.file,identityConflict);
    const legacyTemplates:MigrationTemplate[]=[];
    // Interrupted or manual migrations may leave descriptors without a
    // readable registry. Inventory conventional legacy folders as orphans.
    if(legacy.file.state!=='valid'||!legacyRegistrations.size){
        const folder=join(root,'templates');
        try{
            if(await ordinary(folder)==='directory')for(const entry of await list(folder)){
                if(entry.kind!=='directory'||legacyRegistrations.has(entry.name))continue;
                const path=join(folder,entry.name);
                if(await ordinary(join(path,'.template.json'))!==undefined){
                    legacyRegistrations.set(entry.name,{base:folder,reference:entry.name});
                    warn('unregistered-legacy-template',path,'Legacy template descriptor found without a resolved registration');
                }
            }
        }catch(e){err('scan-failed',folder,String(e));}
    }
    // Inventory template declarations recursively, including ancestors. Deletion
    // and merge rules are not executed: this checks resource availability only.
    const checkedTemplates=new Map<string,Omit<MigrationTemplate,'name'>>();
    const activeTemplates=new Set<string>();
    async function checkReference(from:string,base:string,reference:string,kind:MigrationTemplateReference['kind'],
                                  expected:'file'|'directory'='file'):Promise<{path?:string;state:MigrationReference['state']}>{
        const path=legacyTarget(base,reference);
        let state:MigrationReference['state']='unresolved';
        if(path!==undefined){
            try{
                const actual=await ordinary(path);
                state=actual===expected?resolvedState(path):actual===undefined?'missing':'invalid';
            }catch(e){state='invalid';err('invalid-legacy-reference',from,String(e));}
        }
        legacyTemplateReferences.push({from:label(from),reference,kind,state});
        return {state,...(path===undefined?{}:{path})};
    }
    const resolvedReference=(state:MigrationReference['state'])=>state==='local'||state==='bundled';
    async function checkTemplate(path:string):Promise<Omit<MigrationTemplate,'name'>>{
        const descriptor=childPath(path,'.template.json');
        const cached=checkedTemplates.get(path);
        if(cached)return cached;
        if(activeTemplates.has(path)){
            err('legacy-template-parent-cycle',descriptor,'Template inheritance cycle');
            return {path:label(descriptor),state:'invalid',sources:[]};
        }
        activeTemplates.add(path);
        if(!bundled(path)&&path!==root)excluded.add(path);
        const entry=await document(descriptor);
        let valid=entry.file.state==='valid';
        if(entry.file.state==='missing')err('missing-legacy-template',descriptor,'Missing legacy template descriptor');
        const doc=entry.document,sources:string[]=[];
        if(doc){
            const parents=doc.parent===undefined?[]:Array.isArray(doc.parent)?doc.parent:[doc.parent];
            for(const item of parents){
                const ref=typeof item==='string'?item:isDocumentObject(item)?item.src:undefined;
                if(!nonBlank(ref)){err('invalid-legacy-template',descriptor,'Invalid template parent');valid=false;continue;}
                if(isDocumentObject(item)&&item.delete!==undefined&&(!Array.isArray(item.delete)||!item.delete.every(nonBlank))){
                    err('invalid-legacy-template',descriptor,'Template parent delete must be an array of filenames');valid=false;
                }
                const checked=await checkReference(descriptor,path,ref,'parent','directory');
                if(!resolvedReference(checked.state)||checked.path===undefined){
                    err('unresolved-legacy-template-parent',descriptor,'Cannot resolve template parent: '+ref);valid=false;
                }else if((await checkTemplate(checked.path)).state!=='valid')valid=false;
            }
            const fileEntries=doc.files;
            // V1 has both the old array of file objects and a target-keyed map.
            const entries=Array.isArray(fileEntries)?fileEntries.map(item=>({item,target:undefined})):
                isDocumentObject(fileEntries)?Object.entries(fileEntries).map(([target,item])=>({target,item})):[];
            if(!Array.isArray(fileEntries)&&!isDocumentObject(fileEntries)){err('invalid-legacy-template',descriptor,'files must be an array or object');valid=false;}
            if(doc.defaultSrcPrefix!==undefined&&!nonBlank(doc.defaultSrcPrefix)){
                err('invalid-legacy-template',descriptor,'defaultSrcPrefix must be a non-empty path');valid=false;
            }
            for(const {item,target} of entries){
                if(!isDocumentObject(item)||(target===undefined&&!nonBlank(item.file))){
                    err('invalid-legacy-template',descriptor,'Expected file object with non-empty file');valid=false;continue;
                }
                if(item.target!==undefined&&!nonBlank(item.target)){err('invalid-legacy-template',descriptor,'Expected non-empty target');valid=false;}
                if(item.directory!==undefined){
                    // A directory declaration creates a directory, not a source file.
                    if(!isDocumentObject(item.directory)){err('invalid-legacy-template',descriptor,'Invalid directory declaration');valid=false;}
                    else if(Object.keys(item.directory).length)warn('unsupported-template-directory',descriptor,'Nested directory declaration needs review: '+(target??item.file));
                    continue;
                }
                const syntaxValue=item.templated??item.template;
                const templateSyntax=isDocumentObject(syntaxValue)?syntaxValue.as:syntaxValue;
                if(templateSyntax!==undefined&&templateSyntax!=='${}')warn('unsupported-templating',descriptor,'Legacy templating needs review for '+(target??item.file));
                if(item.postProcess!==undefined&&!isRetiredLegacyPostProcessor(item.postProcess)){
                    const post=typeof item.postProcess==='string'?/^packageJson\(([^()]*)\)$/.exec(item.postProcess):null;
                    if(!post){
                        const processor=typeof item.postProcess==='string'?/^[A-Za-z][A-Za-z0-9_-]*(?=\()/.exec(item.postProcess)?.[0]:undefined;
                        warn('unsupported-post-processor',descriptor,'Legacy post-processor'+(processor?' '+processor:'')+' needs review for '+(target??item.file));
                    }
                    else if(post[1]){
                        const input=await checkReference(descriptor,path,post[1],'post-processor');
                        if(!resolvedReference(input.state))warn('unresolved-post-processor-input',descriptor,'Missing, invalid or external input: '+post[1]);
                    }
                }
                const explicit=item.file??item.source;
                const defaultSource=nonBlank(doc.defaultSrcPrefix)&&target!==undefined?doc.defaultSrcPrefix.replace(/\/$/,'')+'/'+target:target;
                const requested=explicit??defaultSource;
                for(const source of Array.isArray(requested)?requested:[requested]){
                    if(!nonBlank(source)){err('invalid-legacy-template',descriptor,'Expected non-empty source');valid=false;continue;}
                    sources.push(source);
                    // Ordinary declarations may not escape the template folder.
                    // Explicit V1 aliases and a declared default prefix may refer
                    // to other bundled resources; local templates remain bounded.
                    const candidate=legacyTarget(path,source);
                    if(candidate===undefined||(!bundled(candidate)&&!within(path,candidate)&&explicit!==undefined)){
                        legacyTemplateReferences.push({from:label(descriptor),reference:source,kind:'source',state:'unresolved'});
                        warn('unresolved-template-source',descriptor,'External or unsafe source: '+source);valid=false;continue;
                    }
                    const checked=await checkReference(descriptor,path,source,'source');
                    if(!resolvedReference(checked.state)){err('missing-template-source',checked.path??descriptor,'Expected template source: '+source);valid=false;}
                }
            }
        }
        activeTemplates.delete(path);
        const result:Omit<MigrationTemplate,'name'>={path:label(descriptor),state:valid?'valid':'invalid',sources};
        checkedTemplates.set(path,result);
        return result;
    }
    for(const [name,{base,reference}] of [...legacyRegistrations].sort(([a],[b])=>compare(a,b))){
        const path=legacyTarget(base,reference);
        if(path===undefined){
            warn('unresolved-legacy-template',base,'Not resolved by offline migration inventory: '+reference);
            legacyTemplates.push({name,path:reference,state:'unresolved',sources:[]});continue;
        }
        legacyTemplates.push({name,...await checkTemplate(path)});
    }
    const oldVersion=join(root,'version.txt'),newVersion=join(root,'.laoban','version.yaml');
    async function legacyVersion():Promise<MigrationFile>{
        const path=label(oldVersion);
        try{
            const kind=await ordinary(oldVersion);
            if(kind===undefined)return {path,state:'missing'};
            if(kind!=='file'){err('invalid-version',oldVersion,'Expected ordinary version file');return {path,state:'invalid'};}
            const version=new TextDecoder('utf-8',{fatal:true}).decode(await files.readBytes(oldVersion)).trim();
            const checked=releaseVersion(version);
            return report('invalid-version',oldVersion,checked)?{path,state:'valid',version}:{path,state:'invalid'};
        }catch(e){err('invalid-version',oldVersion,String(e));return {path,state:'invalid'};}
    }
    async function currentVersion():Promise<MigrationFile>{
        const path=label(newVersion);
        try{
            if(await ordinary(newVersion)===undefined)return {path,state:'missing'};
            const snapshot=await readVersionSnapshot(files,root,formats);
            if(isErrors(snapshot)){report('invalid-version',newVersion,snapshot);return {path,state:'invalid'};}
            return snapshot.value?{path,state:'valid',version:snapshot.value.state.version}:{path,state:'missing'};
        }catch(e){err('invalid-version',newVersion,String(e));return {path,state:'invalid'};}
    }
    const v1=await legacyVersion(),v2=await currentVersion();
    const versionConflict=v1.state==='valid'&&v2.state==='valid'&&v1.version!==v2.version;
    if(versionConflict)warn('version-difference',newVersion,'Legacy and current versions differ');
    const version=migrationPair(v1,v2,versionConflict);
    const modules:MigrationModule[]=[];
    const packageDescriptors:{directory:string;path:string;document:DocumentObject}[]=[];
    let loadedWorkspace:LoadedWorkspace|undefined;
    const registrations=current.document?.templates;
    if(typeof registrations==='string'){
        const folder=resolve(dirname(currentPath),registrations);
        if(within(root,folder)&&folder!==root)excluded.add(folder);
    }
    // The migration scan deliberately sees ignored descriptors too: completion
    // must not quietly omit a legacy file. It prunes known build/dependency
    // trees, registered template trees and nested project/checkouts.
    const skipped=new Set(['.git','.laoban','node_modules','dist','dist-newstyle','.stack-work','.idea']);
    async function walk(dir:string):Promise<void>{
        if(excluded.has(dir))return;
        let entries:Awaited<ReturnType<NonNullable<LocalFileAccess['readDirectoryEntries']>>>;
        try{entries=await list!(dir);}catch(e){err('scan-failed',dir,String(e));return;}
        if(dir!==root&&entries.some(e=>['.git','.laoban','laoban.json'].includes(e.name)))return;
        if(entries.some(e=>e.name===legacyName||e.name===currentName)){
            const a=join(dir,legacyName),b=join(dir,currentName);
            const old=await document(a,d=>{
                let valid=true;
                if(!nonBlank(d.name)||!nonBlank(d.template)){err('invalid-legacy-module',a,'Expected non-empty name and template');valid=false;}
                for(const field of ['packageJson','guards'])if(d[field]!==undefined&&!isDocumentObject(d[field])){err('invalid-legacy-module',a,field+' must be an object');valid=false;}
                return report('invalid-legacy-module',a,parseModuleDependencies(label(a),d))&&valid;
            });
            const fresh=await document(b,d=>report('invalid-current-module',b,parseModule(label(b),d)));
            const conflict=nonBlank(old.file.name)&&nonBlank(fresh.file.name)&&old.file.name!==fresh.file.name;
            if(conflict)err('module-identity-conflict',b,'Legacy and current module names differ: '+old.file.name+' / '+fresh.file.name);
            if(old.file.template&&!legacyRegistrations.has(old.file.template)){
                if(legacyParentsUnresolved)warn('unresolved-module-template',a,'Template may be declared by an unresolved parent: '+old.file.template);
                else err('unknown-legacy-template',a,'Unregistered template: '+old.file.template);
            }
            const descriptor=fresh.document?fresh:old;
            if(packageCompatibility&&descriptor.document)packageDescriptors.push({directory:label(dir),path:descriptor.file.path,document:descriptor.document});
            modules.push({directory:label(dir),...migrationPair(old.file,fresh.file,conflict)});
        }
        for(const e of [...entries].sort((a,b)=>compare(a.name,b.name)))
            if(e.kind==='directory'&&!skipped.has(e.name.toLowerCase())&&e.name!==legacyName&&e.name!==currentName)await walk(join(dir,e.name));
    }
    await walk(root);
    for(const side of ['legacy','current'] as const){
        for(const message of duplicateModuleNameErrors(modules.flatMap(m=>m[side].name?[{name:m[side].name!,file:m[side].path}]:[])))
            err('duplicate-'+side+'-module',root,message);
    }
    // Count the declared V2 catalogue even if the full workspace fails to
    // load. When it succeeds, use its real resolved catalogue (incl. parents).
    let currentComplete=false;
    if(typeof registrations==='string'){
        const folder=resolve(dirname(currentPath),registrations);
        try{
            if(await ordinary(folder)!=='directory')err('missing-current-catalogue',folder,'Expected template catalogue directory');
            else for(const entry of [...await list(folder)].sort((a,b)=>compare(a.name,b.name))){
                if(entry.kind==='file')continue;
                const descriptor=join(folder,entry.name,'template.yaml');
                const d=entry.kind==='directory'?await document(descriptor):undefined;
                if(!d)err('invalid-current-template',descriptor,'Expected ordinary template directory');
                currentTemplates.push({name:entry.name,path:label(descriptor),state:!d||d.file.state==='invalid'?'invalid':'unresolved',sources:[]});
            }
        }catch(e){err('invalid-current-catalogue',folder,String(e));}
    }else if(isDocumentObject(registrations)){
        for(const [name,path] of Object.entries(registrations)){
            if(!nonBlank(path)){err('invalid-current-template',currentPath,'Invalid template registration: '+name);continue;}
            const descriptor=resolve(dirname(currentPath),path);
            const d=await document(descriptor);
            if(d.file.state==='missing')err('missing-current-template',descriptor,'Missing template descriptor');
            currentTemplates.push({name,path:label(descriptor),state:d.file.state==='valid'?'unresolved':'invalid',sources:[]});
        }
    }else if(registrations!==undefined)err('invalid-current-catalogue',currentPath,'templates must be a folder or name-to-file object');
    if(current.file.state!=='valid'&&registrations===undefined){
        for(const folderName of ['templates','templates2']){
            const folder=join(root,'.laoban',folderName);
            try{
                if(await ordinary(folder)!=='directory')continue;
                for(const entry of [...await list(folder)].sort((a,b)=>compare(a.name,b.name))){
                    if(entry.kind!=='directory')continue;
                    const descriptor=join(folder,entry.name,'template.yaml');
                    const d=await document(descriptor);
                    currentTemplates.push({name:entry.name,path:label(descriptor),state:d.file.state==='invalid'?'invalid':'unresolved',sources:[]});
                    warn('unregistered-current-template',dirname(descriptor),'Template directory found without a readable registration');
                }
            }catch(e){err('scan-failed',folder,String(e));}
        }
    }
    if(current.file.state==='valid'){
        try{
            const loaded=await loadWorkspace(root);
            if(report('current-workspace-validation',currentPath,loaded)&&!isErrors(loaded)){
                loadedWorkspace=loaded.value;
                currentComplete=true;
                currentTemplates.splice(0);
                for(const p of loaded.value.projects){
                    const catalogues=[{prefix:'',catalogue:p.templates},...[...(p.templateOverrides??[])].map(([folder,catalogue])=>({prefix:folder+'/',catalogue}))];
                    for(const {prefix,catalogue} of catalogues)for(const [name,d] of catalogue?.definitions??[]){
                        const templateFiles=[...d.files,...d.initialise.flatMap(g=>g.files)];
                        let valid=true;
                        for(const f of templateFiles){
                            try{
                                if(!within(root,f.source)){warn('external-current-template-source',d.declaration,'Source outside project: '+label(f.source));continue;}
                                if(await ordinary(f.source)!=='file'){err('missing-current-template-source',f.source,'Expected template source for '+name);valid=false;}
                            }catch(e){err('missing-current-template-source',f.source,String(e));valid=false;}
                        }
                        currentTemplates.push({name:prefix+name,path:label(d.declaration),state:valid?'valid':'invalid',sources:templateFiles.map(f=>f.sourcePath)});
                    }
                }
                currentTemplates.sort((a,b)=>compare(a.name,b.name));
            }
        }catch(e){err('current-workspace-validation',currentPath,String(e));}
    }
    const manifest=await document(join(root,'package.json'));
    const pnpmWorkspace=await document(join(root,'pnpm-workspace.yaml'));
    const lockfiles:string[]=[];
    for(const lock of ['yarn.lock','package-lock.json','pnpm-lock.yaml']){
        try{const kind=await ordinary(join(root,lock));if(kind!==undefined)lockfiles.push(lock);}
        catch(e){warn('package-manager-lock-inspection',join(root,lock),String(e));}
    }
    const manager=manifest.document?.packageManager;
    // The manifest may contain private settings. Expose only a bounded package-manager identifier.
    const declared=typeof manager==='string'&&/^[a-zA-Z0-9@.+-]{1,150}$/.test(manager)?manager:undefined;
    const rootTemplate=current.document?.template;
    const rootContext=loadedWorkspace&&rootTemplateContext(loadedWorkspace.projects[0]);
    if(rootContext&&isErrors(rootContext))report('invalid-root-template',currentPath,rootContext);
    const rootFile=(target:string):RootFileManagement=>{
        if(current.file.state==='invalid'||current.file.state==='valid'&&!loadedWorkspace||rootContext&&isErrors(rootContext))return 'unknown';
        const effective=rootContext?.value?.module.effectiveTemplate;
        if(effective?.files.some(f=>f.target===target&&f.ownership==='managed'))return 'managed';
        return effective?.files.some(f=>f.target.includes('${')&&f.ownership==='managed')?'unknown':'unmanaged';
    };
    const packageManager=manifest.file.state==='missing'&&pnpmWorkspace.file.state==='missing'&&!lockfiles.length&&rootTemplate===undefined?undefined:{
        ...(declared===undefined?{}:{declared}),manifest:manifest.file.state,workspace:pnpmWorkspace.file.state,lockfiles,
        ...(typeof rootTemplate==='string'?{rootTemplate}:{}),rootFiles:{manifest:rootFile('package.json'),workspace:rootFile('pnpm-workspace.yaml')}
    };
    if(packageCompatibility){
        diagnostics.push(...await inspectPackageCompatibility(files,formats,loadedWorkspace,packageDescriptors,{
            observe:async(directory,target)=>{
                const path=join(root,directory,target);
                const kind=await ordinary(path);
                if(kind===undefined)return {kind:'missing'};
                if(kind==='directory')return {kind:'directory'};
                if(kind!=='file')throw Error('Nonordinary package preview target');
                return {kind:'file',bytes:await files.readBytes(path)};
            }
        },current.file.state!=='missing'&&!loadedWorkspace));
    }
    const anyOld=present(legacy.file)||present(v1)||legacyTemplates.length>0||modules.some(m=>present(m.legacy));
    const anyNew=await inspect(join(root,'.laoban'))!==undefined||present(current.file)||present(v2)||currentTemplates.length>0||modules.some(m=>present(m.current));
    if(!present(legacy.file)&&anyOld)err('missing-legacy-root',legacyPath,'Legacy artifacts exist without a legacy project configuration');
    if(!present(current.file)&&anyNew)err('missing-current-root',currentPath,'Current artifacts exist without a current project configuration');
    const status=!present(legacy.file)&&anyOld||!present(current.file)&&anyNew?'partial':anyOld&&anyNew?'in-progress':anyOld?'not-started':anyNew?'new-only':'partial';
    const evidence:Omit<MigrationInventory,'readiness'>={root:slash(root),status,legacyCleanup:anyOld||lockfiles.some(l=>l!=='pnpm-lock.yaml')?'pending':'not-detected',project,version,modules,templates:{legacy:legacyTemplates,current:currentTemplates,currentComplete},
        ...(packageManager?{packageManager}:{}),legacyParents,legacyTemplateReferences,legacyScripts,diagnostics,summary:{project:migrationCounts([project]),version:migrationCounts([version]),modules:migrationCounts(modules),
            templates:{legacy:legacyTemplates.length,current:currentTemplates.length},errors:diagnostics.filter(d=>d.severity==='error').length,warnings:diagnostics.filter(d=>d.severity==='warning').length}};
    return {...evidence,readiness:await assessMigrationReadiness(evidence,files,formats,loadedWorkspace,readinessAccess)};
}
