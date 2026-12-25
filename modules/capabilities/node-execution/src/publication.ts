import {join} from 'node:path';
import {readFile,writeFile,rename,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import type {InspectPath} from '@laoban/filesystem';
import {errors,value,isErrors,makeErrorFromException} from '@laoban/errors';
import {publicationManifest} from '@laoban/execution';
import type {Executor} from '@laoban/execution';

async function ordinary(inspectLocalPath:InspectPath,directory:string,name:string,optional=false):Promise<string|undefined>{
    const path=join(directory,name),kind=await inspectLocalPath(path);
    if(optional&&kind===undefined)return undefined;
    if(kind!=='file')throw Error('Expected ordinary file: '+path);
    return path;
}
async function atomicWrite(inspectLocalPath:InspectPath,directory:string,name:string,bytes:Uint8Array|string){
    const target=join(directory,name),kind=await inspectLocalPath(target);
    if(kind!==undefined&&kind!=='file')throw Error('Nonordinary publication target: '+target);
    const temp=join(directory,'.laoban-publication-'+randomUUID()+'.tmp');
    try{await writeFile(temp,bytes,{flag:'wx'});await rename(temp,target);}
    finally{await rm(temp,{force:true});}
}
export const npmPrepareExecutor=(inspectLocalPath:InspectPath):Executor=>async(request,sink)=>{
    try{
        const directory=request.directory,dist=join(directory,'dist');
        if(await inspectLocalPath(dist)!=='directory')return errors('Build first: ordinary dist directory required at '+directory);
        const source=JSON.parse(await readFile((await ordinary(inspectLocalPath,directory,'package.json'))!,'utf8'));
        const manifest=publicationManifest(source,request.command);if(isErrors(manifest))return manifest;
        // Validate concrete entry points before replacing any manifest.
        const verify=async(v:unknown):Promise<void>=>{
            if(typeof v==='string'){
                if(v.includes('*'))return;
                const parts=v.slice(2).split('/');let parent=dist;
                for(const part of parts.slice(0,-1)){
                    parent=join(parent,part);if(await inspectLocalPath(parent)!=='directory')throw Error('Missing or linked publication directory: '+parent);
                }
                await ordinary(inspectLocalPath,parent,parts.at(-1)!);
            }else if(Array.isArray(v)){for(const item of v)await verify(item);}
            else if(v!==null&&typeof v==='object'){for(const item of Object.values(v))await verify(item);}
        };
        for(const key of ['exports','main','types','typings','module','bin'])await verify(manifest.value[key]);
        for(const name of ['README.md','LICENSE','LICENSE.md','NOTICE']){
            const path=await ordinary(inspectLocalPath,directory,name,true);
            if(path)await atomicWrite(inspectLocalPath,dist,name,await readFile(path));
        }
        await atomicWrite(inspectLocalPath,dist,'package.json',JSON.stringify(manifest.value,null,2)+'\n');
        await sink({channel:'stdout',content:Buffer.from('Prepared '+manifest.value.name+'@'+request.command+' in dist\n')});
        return value({kind:'completed'});
    }catch(e){return makeErrorFromException('Prepare publication for '+request.directory,e);}
};
