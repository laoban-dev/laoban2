import {createHash,randomUUID} from 'node:crypto';
import {mkdir,writeFile,rename,rm,readFile,realpath} from 'node:fs/promises';
import {join,resolve,dirname,parse,basename} from 'node:path';
import {listProjectFiles} from '@laoban/directory-walker/local';
import {inspectLocalPath,readLocalDirectoryEntries} from '@laoban/filesystem/local';
import {localFiles,decodeArchive} from '@laoban/zip-io';
import {errors,value,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {install,validDemoName} from './index';
import type {DemoSource,Destination,InstallationPlan,ExistingFilePolicy} from './index';

export const embeddedCatalogueDirectory=join(__dirname,'demos');
export function defaultDemoSource():DemoSource{
    return basename(__dirname)==='src'?directoryDemoSource(resolve(__dirname,'../../../../demos')):embeddedDemoSource();
}
const byName=(a:string,b:string)=>a<b?-1:a>b?1:0;
export const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
export function directoryDemoSource(root:string):DemoSource{
    const catalogue=async()=>{
        if(await inspectLocalPath(root)!=='directory')throw Error('Expected ordinary demo catalogue directory: '+root);
        return (await readLocalDirectoryEntries(root)).filter(e=>e.kind==='directory'&&validDemoName(e.name)).map(e=>e.name).sort(byName);
    };
    return {
        listDemos:async()=>{try{return value(await catalogue());}catch(e){return makeErrorFromException('List demos',e);}},
        loadDemo:async name=>{
            try{
                if(!validDemoName(name)||!(await catalogue()).includes(name))return errors('Unknown demo: '+name);
                const demo=join(root,name),source=localFiles(listProjectFiles),result=[];
                for(const path of await source.listFiles(demo))result.push({path,...await source.readFileContent(demo,path)});
                return value(result);
            }catch(e){return makeErrorFromException('Read demo '+name,e);}
        }
    };
}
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
export function embeddedDemoSource(root=embeddedCatalogueDirectory):DemoSource{
    return {
        listDemos:async()=>{try{return value((await readCatalogue(root)).map(e=>e.name));}catch(e){return makeErrorFromException('Read packaged demos (run pnpm build)',e);}},
        loadDemo:async name=>{
            try{
                if(!validDemoName(name))return errors('Invalid demo name: '+name);
                const entry=(await readCatalogue(root)).find(e=>e.name===name);
                if(!entry)return errors('Unknown demo: '+name);
                const bytes=await readFile(join(root,name+'.zip'));
                if(digest(bytes)!==entry.sha256)return errors('Packaged demo checksum mismatch: '+name+'; rerun pnpm build');
                return value(decodeArchive(bytes));
            }catch(e){return makeErrorFromException('Read packaged demo '+name+' (run pnpm build)',e);}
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
export async function installLocal(target:string,plan:InstallationPlan,policy:ExistingFilePolicy='reject'):Promise<ErrorsOr<{directory:string;files:readonly string[]}>>{
    try{
        const directory=resolve(target);await checkTarget(directory);
        const result=await install(localDestination(directory),plan,policy);
        return 'errors' in result?result:value({directory:await realpath(directory),files:result.value});
    }catch(e){return makeErrorFromException('Initialise '+target,e);}
}
