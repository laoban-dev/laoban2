import type {LocalFileAccess} from '@laoban/config-discovery';
import type {ErrorsOr} from '@laoban/errors';
import {valueOrThrow} from '@laoban/errors';
import {portablePath} from '@laoban/template-config';
import type {MigrationInventory} from './migration-evidence';
import {bundled,slash} from './migration-source-access';
import type {migrationSourceAccess} from './migration-source-access';

type EntryKind=NonNullable<Awaited<ReturnType<LocalFileAccess['inspect']>>>;
export type CompletionRemoval=readonly [path:string,kind:EntryKind];
export interface CompletionAccess {
    readonly planTree:(path:string,files:LocalFileAccess)=>Promise<ErrorsOr<readonly CompletionRemoval[]>>;
    readonly apply:(root:string,removals:readonly CompletionRemoval[])=>Promise<ErrorsOr<void>>;
}
type Source=ReturnType<typeof migrationSourceAccess>;
const reports=['.log','.status','.profile'];
export const generatedDirectories=['.cache','.session','coverage','testcount'];
const protectedEntries=new Set(['.git','.laoban','laoban.json','module.laoban.yaml','package.details.json','node_modules']);
const protectedTree=(tree:readonly CompletionRemoval[],files:LocalFileAccess)=>tree.some(([path,kind])=>
    kind==='symlink'||kind==='other'||protectedEntries.has(files.paths.basename(path).toLowerCase()));

/** An explicit template registration or resolved inheritance edge establishes
 * a legacy template folder, not ownership of every file in that folder. */
function templateCandidates(inventory:MigrationInventory,source:Source,root:string,files:LocalFileAccess){
    const {paths}=files,folders=new Set<string>(),known=new Set<string>(),retained=new Set<string>();
    const descriptor=(path:string)=>{
        if(bundled(path))return;
        const local=valueOrThrow(portablePath(source.label(path)));
        const native=paths.join(root,local),folder=paths.dirname(native);
        if(folder===root||local.split('/').some(p=>protectedEntries.has(p.toLowerCase())))throw Error('Unsafe legacy template location: '+local);
        folders.add(folder);known.add(native);
    };
    for(const t of inventory.templates.legacy)if(!bundled(t.path))descriptor(paths.join(root,t.path));
    for(const ref of inventory.legacyTemplateReferences){
        if(ref.state!=='local'||bundled(ref.from))continue;
        const from=paths.join(root,ref.from),folder=paths.dirname(from),target=source.legacyTarget(folder,ref.reference);
        if(target===undefined||bundled(target))continue;
        if(ref.kind==='parent')descriptor(paths.join(target,'.template.json'));
        else if(source.within(folder,target)&&target!==folder)known.add(paths.join(root,source.label(target)));
        else retained.add(source.label(target));
    }
    return {folders,known,retained};
}

/** Use the existing checked tree planner, retaining unreferenced template
 * content and pruning only directories whose complete children are selected. */
export async function planCompletion(inventory:MigrationInventory,source:Source,root:string,files:LocalFileAccess,
                                     access:CompletionAccess){
    const {paths}=files,selected=new Map<string,CompletionRemoval>(),retained=new Set<string>();
    const select=(path:string,kind:EntryKind)=>selected.set(path,[path,kind]);
    const ordinaryFile=async(relative:string,optional=false,recordBytes=true)=>{
        const local=valueOrThrow(portablePath(relative));
        const path=paths.join(root,local),kind=await source.ordinary(path);
        if(kind===undefined&&optional)return;
        if(kind!=='file')throw Error('Expected ordinary cleanup file: '+local);
        if(recordBytes)await files.readBytes(path); // retain source evidence, not report contents
        select(path,'file');
    };
    // The readiness gate guarantees every present pair is converted and valid.
    for(const p of [inventory.project,inventory.version,...inventory.modules])
        if(p.legacy.state!=='missing'){
            if(p.state!=='both')throw Error('Unconverted or conflicting legacy file: '+p.legacy.path);
            await ordinaryFile(p.legacy.path);
        }
    const legacyLocks=inventory.packageManager?.lockfiles.filter(l=>l!=='pnpm-lock.yaml')??[];
    if(legacyLocks.length){
        const lock=paths.join(root,'pnpm-lock.yaml');
        if(await source.ordinary(lock)!=='file'||!(await files.readBytes(lock)).length)
            throw Error('Run pnpm install before removing legacy lockfiles: pnpm-lock.yaml is missing or empty');
        for(const path of legacyLocks)await ordinaryFile(path);
    }
    const templates=templateCandidates(inventory,source,root,files);
    for(const path of templates.retained)retained.add(path);
    // Deepest folders first, in case a registered parent contains a child.
    for(const folder of [...templates.folders].sort((a,b)=>b.length-a.length)){
        if(await source.ordinary(folder)!=='directory')throw Error('Expected ordinary legacy template directory: '+source.label(folder));
        // A registered source inside another project is not permission to
        // remove anything owned by it, even if its .git marker is above us.
        const parts=source.label(folder).split('/');
        for(let i=1;i<parts.length;i++){
            const ancestor=paths.join(root,...parts.slice(0,i));
            if((await source.list(ancestor)).some(e=>protectedEntries.has(e.name.toLowerCase())))
                throw Error('Protected project boundary above legacy template: '+source.label(folder));
        }
        const tree=valueOrThrow(await access.planTree(folder,files));
        if(protectedTree(tree,files))throw Error('Protected project metadata or nonordinary entry in legacy template tree: '+source.label(folder));
        for(const [path,kind] of tree){
            if(kind==='file'&&templates.known.has(path)){
                await ordinaryFile(source.label(path));
            }else if(kind==='directory'){
                const entries=await source.list(path);
                if(entries.every(e=>selected.has(paths.join(path,e.name))))select(path,kind);
            }else if(kind==='file')retained.add(source.label(path));
        }
    }
    // Local inherited configuration may be shared. Bundled parents have no
    // local file; do not infer ownership of unrelated config from a reference.
    for(const ref of inventory.legacyParents.filter(r=>r.state==='local'&&!bundled(r.from))){
        const target=source.legacyTarget(paths.dirname(paths.join(root,ref.from)),ref.reference);
        if(target&&!selected.has(target))retained.add(source.label(target));
    }
    // Same exact-path and missing-file semantics as file:rmFile, restricted
    // to the project root and inventoried module directories.
    for(const dir of new Set(['.',...inventory.modules.filter(m=>m.current.state==='valid').map(m=>m.directory)]))
        for(const name of reports)await ordinaryFile(slash(paths.join(dir,name)),true,false);
    for(const dir of generatedDirectories){
        const path=paths.join(root,dir),kind=await source.ordinary(path);
        if(kind===undefined)continue;
        if(kind!=='directory')throw Error('Expected ordinary generated directory: '+dir);
        const tree=valueOrThrow(await access.planTree(path,files));
        if(protectedTree(tree,files))throw Error('Protected project metadata or nonordinary entry in generated directory: '+dir);
        for(const [entry,entryKind] of tree)select(entry,entryKind);
    }
    // Postorder for non-recursive removal, and a stable preview irrespective of
    // native directory ordering. Remove the legacy root marker last.
    const removals=[...selected.values()].sort(([a],[b])=>a===paths.join(root,'laoban.json')?1:b===paths.join(root,'laoban.json')?-1:
        b.split(paths.sep).length-a.split(paths.sep).length||(a<b?-1:a>b?1:0));
    return {removals,retained:[...retained].sort()};
}
