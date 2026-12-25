import {join} from 'node:path';
import {readFile,writeFile,rename,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import type {InspectPath} from '@laoban/filesystem';
import {releaseVersion} from '@laoban/script-config';
import {errors,value,isErrors,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {Executor} from './index';

type Manifest=Record<string,unknown>;
const object=(v:unknown):v is Manifest=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const dependencyFields=['dependencies','devDependencies','peerDependencies','optionalDependencies'] as const;
function distPath(path:string):string{
    if(!/^(?:\.\/)?dist\//.test(path))throw Error('Publication entry must be within dist: '+path);
    const relative=path.replace(/^(?:\.\/)?dist\//,'');
    if(!relative||relative.split('/').some(s=>!s||s==='.'||s==='..'||s.includes('\\')||s.includes(':')))throw Error('Unsafe publication path: '+path);
    return './'+relative;
}
function productionExports(v:unknown):unknown{
    if(typeof v==='string')return distPath(v);
    if(v===null)return v;
    if(Array.isArray(v))return v.map(productionExports);
    if(!object(v))throw Error('Invalid publication exports');
    const result=Object.fromEntries(Object.entries(v).filter(([k])=>k!=='development').map(([k,v])=>[k,productionExports(v)]));
    if(!Object.keys(result).length)throw Error('Export has no production entry');
    return result;
}
/** The authoring manifest is never mutated. The artifact is independently
 * installable without workspace links, source loaders, or build scripts. */
export function publicationManifest(source:unknown,version:string):ErrorsOr<Manifest>{
    const parsed=releaseVersion(version);if(isErrors(parsed))return parsed;
    try{
        if(!object(source)||typeof source.name!=='string'||source.private===true)throw Error('Expected a non-private named publication package');
        const result:Manifest={...source,version};
        delete result.scripts;
        const config=object(source.publishConfig)?source.publishConfig:{};
        const {directory:_directory,linkDirectory:_linkDirectory,exports:publishedExports,...publishConfig}=config;
        result.publishConfig=publishConfig;
        if(source.exports!==undefined||publishedExports!==undefined)result.exports=productionExports(publishedExports??source.exports);
        for(const key of ['main','types','typings','module'] as const)if(source[key]!==undefined){
            if(typeof source[key]!=='string')throw Error('Invalid '+key);
            result[key]=distPath(source[key]);
        }
        if(typeof source.bin==='string')result.bin=distPath(source.bin);
        else if(source.bin!==undefined){
            if(!object(source.bin))throw Error('Invalid bin');
            result.bin=Object.fromEntries(Object.entries(source.bin).map(([k,v])=>{
                if(typeof v!=='string')throw Error('Invalid bin: '+k);return [k,distPath(v)];
            }));
        }
        for(const field of dependencyFields){
            const dependencies=source[field];if(dependencies===undefined)continue;
            if(!object(dependencies))throw Error('Invalid '+field);
            result[field]=Object.fromEntries(Object.entries(dependencies).map(([name,range])=>{
                if(typeof range!=='string')throw Error('Invalid dependency '+name);
                if(!range.startsWith('workspace:'))return [name,range];
                const spec=range.slice(10);
                if(!['*','^','~'].includes(spec))throw Error('Unsupported workspace dependency '+name+': '+range+' (use workspace:*, workspace:^ or workspace:~)');
                return [name,(spec==='*'?'':spec)+version];
            }));
        }
        if(!Array.isArray(source.files)||source.files.some(f=>typeof f!=='string'))throw Error('Publication needs an explicit dist files allowlist');
        result.files=[...new Set((source.files as string[]).map(f=>distPath(f).slice(2)))];
        return value(result);
    }catch(e){return makeErrorFromException('Prepare publication manifest',e);}
}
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
            else if(object(v)){for(const item of Object.values(v))await verify(item);}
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
