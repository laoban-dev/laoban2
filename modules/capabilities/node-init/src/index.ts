import {createHash,randomUUID} from 'node:crypto';
import {mkdir,writeFile,rename,rm,readFile,realpath,rmdir,unlink} from 'node:fs/promises';
import {join,resolve,dirname,parse,basename,relative,isAbsolute,sep} from 'node:path';
import {homedir} from 'node:os';
import type {InspectPath,ReadDirectoryEntries} from '@laoban/filesystem';
import type {FileSource,ArchiveFile} from '@laoban/zip';
import {errors,value,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {install,validDemoName,isInstallationPlan} from '@laoban/init';
import type {DemoSource,Destination,InstallationPlan,ExistingFilePolicy,InitServices} from '@laoban/init';

export const embeddedCatalogueDirectory=join(__dirname,'demos');
export const defaultDemoRoot=basename(__dirname)==='src'?resolve(__dirname,'../../../../demos'):embeddedCatalogueDirectory;
const byName=(a:string,b:string)=>a<b?-1:a>b?1:0;
export const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
interface PackagedDemo {readonly name:string;readonly sha256:string}
async function readCatalogue(root:string):Promise<readonly PackagedDemo[]>{
    const document:unknown=JSON.parse(await readFile(join(root,'index.json'),'utf8'));
    if(typeof document!=='object'||document===null||!('schema' in document)||document.schema!==1||
        !('demos' in document)||!Array.isArray(document.demos))throw Error('Invalid packaged demo catalogue');
    const seen=new Set<string>(),result:PackagedDemo[]=[];
    for(const entry of document.demos){
        if(!entry||typeof entry.name!=='string'||!validDemoName(entry.name)||typeof entry.sha256!=='string'||!(/^[a-f0-9]{64}$/).test(entry.sha256)||seen.has(entry.name))throw Error('Invalid packaged demo entry');
        seen.add(entry.name);result.push({name:entry.name,sha256:entry.sha256});
    }
    return result.sort((a,b)=>byName(a.name,b.name));
}
/** Only the build artefact is required at runtime, not the live source demos.
 * The digest detects incomplete/mismatched generated archives. */
export function embeddedDemoSource(decodeArchive:(bytes:Uint8Array)=>readonly ArchiveFile[],root=embeddedCatalogueDirectory):DemoSource{
    return {
        listDemos:async()=>{try{return value((await readCatalogue(root)).map(e=>e.name));}catch(e){return makeErrorFromException('Read packaged demos (run pnpm build)',e);}},
        loadDemo:async name=>{
            try{
                if(!validDemoName(name))return errors('Invalid demo name: '+name);
                const entry=(await readCatalogue(root)).find(e=>e.name===name);
                if(!entry)return errors('Unknown demo: '+name);
                const bytes=await readFile(join(root,name+'.zip'));
                if(digest(bytes)!==entry.sha256)return errors(`Packaged demo checksum mismatch: ${join(root,name+'.zip')}; expected ${entry.sha256}, actual ${digest(bytes)}; rebuild or reinstall Laoban`);
                return value(decodeArchive(bytes));
            }catch(e){return makeErrorFromException('Read packaged demo '+name+' (run pnpm build)',e);}
        }
    };
}

export function createLocalInit(inspectLocalPath:InspectPath,readLocalDirectoryEntries:ReadDirectoryEntries,source:FileSource,decodeArchive:(bytes:Uint8Array)=>readonly ArchiveFile[]){
    function defaultDemoSource():DemoSource{
        return basename(__dirname)==='src'?directoryDemoSource(defaultDemoRoot,dirname(defaultDemoRoot)):embeddedDemoSource(decodeArchive);
    }
    function directoryDemoSource(root:string,sharedRoot?:string):DemoSource{
        const catalogue=async()=>{
            if(await inspectLocalPath(root)!=='directory')throw Error('Expected ordinary demo catalogue directory: '+root);
            return (await readLocalDirectoryEntries(root)).filter(e=>e.kind==='directory'&&validDemoName(e.name)).map(e=>e.name).sort(byName);
        };
        return {
            listDemos:async()=>{try{return value(await catalogue());}catch(e){return makeErrorFromException('List demos',e);}},
            loadDemo:async name=>{
                try{
                    if(!validDemoName(name)||!(await catalogue()).includes(name))return errors('Unknown demo: '+name);
                    const demo=join(root,name),result=[];
                    for(const path of await source.listFiles(demo))result.push({path,...await source.readFileContent(demo,path)});
                    const guide='.laoban/AI_DELIVERY.md';
                    if(sharedRoot!==undefined){
                        const expected=join(sharedRoot,guide);
                        if(await inspectLocalPath(expected)!=='file')return errors(`Missing authoritative resource ${expected} for demo ${demo}; restore the root AI delivery guide`);
                        if(result.some(file=>file.path===guide))return errors(`Duplicate resource ${join(demo,guide)}; remove it and use ${expected}`);
                        result.push({path:guide,...await source.readFileContent(sharedRoot,guide)});
                    }
                    return value(result);
                }catch(e){return makeErrorFromException('Read demo '+name,e);}
            }
        };
    }
    async function checkTarget(path:string):Promise<void>{
        // Reject symlink/ordinary-file conflicts in the target and existing
        // ancestors. Walk top-down so missing deeper paths are never inspected
        // through an occupied parent.
        const root=parse(path).root;
        const chain:string[]=[];for(let current=path;current!==root;current=dirname(current))chain.push(current);
        for(const dir of chain.reverse()){
            const kind=await inspectLocalPath(dir);
            if(kind===undefined)return;
            if(kind!=='directory')throw Error('Target requires ordinary directory: '+dir);
        }
    }
    function localDestination(target:string):Destination{
        const root=resolve(target);
        const path=(relative:string)=>join(root,...relative.split('/'));
        return {
            inspect:relative=>inspectLocalPath(path(relative)),
            createDirectory:async relative=>{await mkdir(root,{recursive:true});await mkdir(path(relative));},
            writeNewFile:async(relative,bytes)=>{await mkdir(root,{recursive:true});await writeFile(path(relative),bytes,{flag:'wx'});},
            replaceExistingFile:async(relative,bytes)=>{
                const file=path(relative);
                if(await inspectLocalPath(file)!=='file')throw Error('Refusing to replace nonordinary file: '+file);
                const temp=join(dirname(file),'.laoban-init-'+randomUUID()+'.tmp');
                try{await writeFile(temp,bytes,{flag:'wx'});await rename(temp,file);}
                finally{await rm(temp,{force:true});}
            }
        };
    }
    async function installLocal(target:string,plan:InstallationPlan,policy:ExistingFilePolicy='reject'):Promise<ErrorsOr<{directory:string;files:readonly string[]}>>{
        try{
            const directory=resolve(target);await checkTarget(directory);
            const result=await install(localDestination(directory),plan,policy);
            return 'errors' in result?result:value({directory:await realpath(directory),files:result.value});
        }catch(e){return makeErrorFromException('Initialise '+target,e);}
    }

    /** Component-based comparison, using the host's path semantics (including
     * Windows case-insensitivity). Never compare raw string prefixes. */
    function containsPath(ancestor:string,path:string):boolean{
        const rel=relative(ancestor,path);
        return rel===''||(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep));
    }
    async function canonicalAllowMissing(path:string):Promise<string>{
        try{return await realpath(path);}
        catch(e){
            if((e as NodeJS.ErrnoException).code!=='ENOENT'||dirname(path)===path)throw e;
            return join(await canonicalAllowMissing(dirname(path)),basename(path));
        }
    }
    type Removal={path:string;kind:'directory'|'file'|'symlink'};
    async function deletionPlan(directory:string,removals:Removal[]):Promise<void>{
        // Do not follow even a directory-shaped alias or junction.
        if(await inspectLocalPath(directory)!=='directory'||relative(directory,await realpath(directory))!=='')
            throw Error('Refusing --nuke on an aliased directory: '+directory);
        for(const entry of await readLocalDirectoryEntries(directory)){
            const path=join(directory,entry.name),kind=await inspectLocalPath(path);
            if(kind==='directory')await deletionPlan(path,removals);
            if(kind==='directory'||kind==='file'||kind==='symlink')removals.push({path,kind});
            else throw Error('Refusing --nuke: unsupported or changed filesystem entry: '+path);
        }
    }
    /** Preflight ALL selected targets before deleting ANY entry, then reuse the
     * normal installer. For --all only the validated project children are cleared.
     * Like installation, this assumes a stable filesystem and is not transactional. */
    async function nukeLocal(target:string,plan:InstallationPlan,protectedRoots:readonly string[]=[]):Promise<ErrorsOr<{directory:string;files:readonly string[]}>>{
        try{
            if(!target||!isInstallationPlan(plan))return errors('Expected an explicit target and validated installation plan for --nuke');
            const parent=resolve(target),home=await canonicalAllowMissing(resolve(homedir()));
            const roots=await Promise.all(protectedRoots.map(root=>canonicalAllowMissing(resolve(root))));
            const removals:Removal[]=[];
            for(const project of plan.projectDirectories){
                const directory=resolve(parent,project);
                if(directory===parse(directory).root)throw Error('Refusing --nuke on a filesystem root: '+directory);
                await checkTarget(directory);
                const canonical=await canonicalAllowMissing(directory);
                if(relative(directory,canonical)!=='')throw Error('Refusing --nuke on an aliased target: '+directory);
                if(containsPath(canonical,home))throw Error('Refusing --nuke on the home directory or an ancestor: '+directory);
                if(roots.some(root=>containsPath(canonical,root)||containsPath(root,canonical)))
                    throw Error('Refusing --nuke: target overlaps the demo source: '+directory);
                if(await inspectLocalPath(directory)==='directory')await deletionPlan(directory,removals);
            }
            for(const {path,kind} of removals){
                if(await inspectLocalPath(path)!==kind)throw Error('Refusing --nuke: filesystem entry changed: '+path);
                if(kind==='directory')await rmdir(path);else await unlink(path);
            }
            return await installLocal(parent,plan);
        }catch(e){return makeErrorFromException('Initialise with --nuke '+target,e);}
    }
    return {defaultDemoSource,directoryDemoSource,installLocal,nukeLocal};
}

export const nativeInitServices=({directoryDemoSource,defaultDemoSource,installLocal,nukeLocal}:ReturnType<typeof createLocalInit>):InitServices=>({paths:{resolve},source:root=>root===undefined?defaultDemoSource():directoryDemoSource(root),install:installLocal,nuke:(directory,plan,root)=>nukeLocal(directory,plan,[defaultDemoRoot,...(root===undefined?[]:[root])])});
