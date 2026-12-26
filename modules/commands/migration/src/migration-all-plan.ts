import type {LocalFileAccess} from '@laoban/config-discovery';
import type {UpdateAccess} from '@laoban/generation';
import type {MigrationPaths} from './migration-inventory';
import type {MigrationAccess,MigrationObservation} from './migration-convert';
import {sameObservation} from './migration-convert';
import type {PackageManagerMigrationAccess} from './migration-package-manager';
import {proposedProjectFiles} from './migration-proposed-files';

type Observe=()=>Promise<MigrationObservation>;
type Write=(bytes:Uint8Array,expected:MigrationObservation)=>Promise<void>;
const label=(directory:string,target:string)=>directory==='.'?target:directory+'/'+target;
const parents=(path:string)=>path.split('/').slice(0,-1).map((_,i)=>path.split('/').slice(0,i+1).join('/'));
const copy=(o:MigrationObservation):MigrationObservation=>o.kind==='file'?{kind:'file',bytes:new Uint8Array(o.bytes)}:o;
const listingKey=(entries:readonly {name:string;kind:string}[])=>JSON.stringify(entries.map(e=>[e.name,e.kind]).sort((a,b)=>a[0]!.localeCompare(b[0]!)));
interface Operation {readonly stage:string;readonly path:string;readonly bytes:Uint8Array;readonly expected:MigrationObservation;readonly write:Write}

/** Stages use their real ports, with writes buffered against a single native
 * snapshot. The real adapters still perform path/ownership checks during
 * observations and again during replay; no temporary project is created. */
export function createMigrationAllPlan(root:string,paths:MigrationPaths,files:LocalFileAccess,
                                       migration:MigrationAccess,packageManager:PackageManagerMigrationAccess,update:UpdateAccess){
    if(!files.readDirectoryEntries)throw Error('Migration all requires directory listing support');
    const list=files.readDirectoryEntries;
    const reads=new Map<string,Promise<Uint8Array>>(),listings=new Map<string,ReturnType<typeof list>>();
    const observed=new Map<string,{path:string;observe:Observe;before:Promise<MigrationObservation>}>();
    const staged=new Map<string,Uint8Array>(),spellings=new Map<string,string>();
    const operations:Operation[]=[];
    let stage='convert';
    const snapshot:LocalFileAccess={...files,
        readBytes:path=>{
            let pending=reads.get(path);
            if(!pending){pending=files.readBytes(path).then(b=>new Uint8Array(b));reads.set(path,pending);}
            return pending.then(b=>new Uint8Array(b));
        },
        readDirectoryEntries:path=>{
            let pending=listings.get(path);
            if(!pending){pending=list(path).then(entries=>entries.map(e=>({...e})));listings.set(path,pending);}
            return pending;
        }
    };
    const virtualFiles=()=>proposedProjectFiles(snapshot,paths,root,[...staged].map(([path,bytes])=>({path,bytes})));
    const virtualObservation=(path:string,before:MigrationObservation):MigrationObservation=>{
        for(const part of [...parents(path),path]){
            const spelling=spellings.get(part.toLowerCase());
            if(spelling!==undefined&&spelling!==part)throw Error('Ambiguous planned path spelling: '+part+' / '+spelling);
            if(part!==path&&staged.has(part))throw Error('Planned file is an ancestor: '+part);
        }
        const bytes=staged.get(path);
        if(bytes)return {kind:'file',bytes:new Uint8Array(bytes)};
        if(spellings.has(path.toLowerCase()))return {kind:'directory'};
        return copy(before);
    };
    const observe=async(kind:string,path:string,native:Observe):Promise<MigrationObservation>=>{
        const key=kind+':'+path;
        let entry=observed.get(key);
        if(!entry){entry={path,observe:native,before:native().then(copy)};observed.set(key,entry);}
        return virtualObservation(path,await entry.before);
    };
    const write=async(kind:string,path:string,bytes:Uint8Array,expected:MigrationObservation,native:Observe,apply:Write)=>{
        if(!sameObservation(expected,await observe(kind,path,native)))throw Error('Proposed target changed: '+path);
        if(expected.kind==='directory')throw Error('Cannot replace directory: '+path);
        const saved=new Uint8Array(bytes);
        for(const part of [...parents(path),path])spellings.set(part.toLowerCase(),part);
        staged.set(path,saved);
        operations.push({stage,path,bytes:saved,expected:copy(expected),write:apply});
    };
    const migrationAccess:MigrationAccess={
        observe:(dir,target)=>observe('migration',label(dir,target),()=>migration.observe(dir,target)),
        create:(dir,target,bytes)=>write('migration',label(dir,target),bytes,{kind:'missing'},()=>migration.observe(dir,target),
            (b)=>migration.create(dir,target,b)),
        ...(migration.replace?{replace:(dir:string,target:string,bytes:Uint8Array,expected:Extract<MigrationObservation,{kind:'file'}>)=>
            write('migration',label(dir,target),bytes,expected,()=>migration.observe(dir,target),(b,e)=>{
                if(e.kind!=='file')throw Error('Expected prior converted file');
                return migration.replace!(dir,target,b,e);
            })}:{})
    };
    const packageManagerMigrationAccess:PackageManagerMigrationAccess={
        observe:path=>observe('package-manager',path,()=>packageManager.observe(path)),
        write:(path,bytes,expected)=>write('package-manager',path,bytes,expected,()=>packageManager.observe(path),
            (b,e)=>packageManager.write(path,b,e))
    };
    const updateObservation=(dir:string,target:string)=>{
        const path=label(dir,target);
        // Native observations cannot see module boundaries created by an earlier
        // virtual stage. Reject an output crossing such a new boundary too.
        for(const parent of [...parents(path),path]){
            if(parent===dir||dir!=='.'&&!parent.startsWith(dir+'/'))continue;
            if(staged.has(parent+'/module.laoban.yaml')||staged.has(parent+'/.laoban/laoban.yaml'))
                throw Error('Planned nested ownership boundary: '+parent);
        }
        return observe('generate',path,()=>update.observe(dir,target));
    };
    const updateAccess:UpdateAccess={
        observe:updateObservation,
        write:(dir,target,bytes,expected)=>write('generate',label(dir,target),bytes,expected,()=>update.observe(dir,target),
            (b,e)=>update.write(dir,target,b,e))
    };
    const apply=async()=>{
        // Check sources and every original target, before the first native write.
        // Directory snapshots also detect descriptors added/removed during planning.
        for(const [path,before] of listings){
            if(await (files.inspectEntry??files.inspect)(path)!=='directory'||listingKey(await before)!==listingKey(await list(path)))
                throw Error('Migration plan is stale: directory changed: '+path);
        }
        for(const [path,before] of reads){
            if(await (files.inspectEntry??files.inspect)(path)!=='file'||
                !sameObservation({kind:'file',bytes:await before},{kind:'file',bytes:await files.readBytes(path)}))
                throw Error('Migration plan is stale: source changed: '+path);
        }
        for(const {path,observe,before} of observed.values())
            if(!sameObservation(await before,await observe()))throw Error('Migration plan is stale: target changed: '+path);
        const written:string[]=[];
        for(const op of operations){
            try{await op.write(op.bytes,op.expected);written.push(op.path);}
            catch(e){throw Error('Migration apply failed in '+op.stage+' at '+op.path+' (already written: '+(written.join(', ')||'none')+'); use Git to inspect or revert: '+String(e));}
        }
    };
    return {virtualFiles,migrationAccess,packageManagerMigrationAccess,updateAccess,apply,stage:(name:string)=>{stage=name;},
        get writeCount(){return operations.length;}};
}
