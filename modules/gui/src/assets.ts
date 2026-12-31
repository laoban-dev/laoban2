import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,rename,rm} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import type {GitSnapshot} from '@laoban/module-discovery';

export const assetNames=['index.html','app.js','app.css'] as const;
export type AssetLease={readonly directory:string;readonly release:()=>Promise<void>};
export type AssetBuilder=(source:string,output:string)=>Promise<void>;
export type GitObservation=(directory:string)=>Promise<GitSnapshot>;
const noop=async()=>{};
const fixed=(directory:string):AssetLease=>({directory,release:noop});
const complete=(directory:string)=>assetNames.every(file=>existsSync(join(directory,file)));
const cleanSha=(snapshot:GitSnapshot)=>snapshot.kind==='repository'&&!snapshot.dirty&&
    snapshot.commitSha&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(snapshot.commitSha)?snapshot.commitSha:undefined;

export type GuiLocation={kind:'workspace';source:string;cache:string}|{kind:'packaged';directory:string};
/** Resolve from this package, never from the selected project or process cwd.
 * A published package has its compiled entry and GUI assets at its root. */
export function guiLocation(entryDirectory:string):GuiLocation{
    const source=dirname(entryDirectory);
    return existsSync(join(source,'module.laoban.yaml'))
        ?{kind:'workspace',source,cache:join(source,'..','..','.laoban','cache','gui')}
        :{kind:'packaged',directory:join(entryDirectory,'gui')};
}

async function publish(staging:string,output:string):Promise<AssetLease>{
    try{await rename(staging,output);}
    catch(error){
        if(!complete(output))throw error;
        await rm(staging,{recursive:true,force:true});
    }
    return fixed(output);
}

/** An incomplete externally damaged cache is not a hit. Use a temporary
 * build in that case rather than deleting a directory another server uses. */
async function prepareWorkspace(location:Extract<GuiLocation,{kind:'workspace'}>,observe:GitObservation,build:AssetBuilder,diagnostic:(message:string)=>void):Promise<AssetLease>{
    const {source,cache}=location;
    const sha=cleanSha(await observe(source));
    const output=sha?join(cache,sha):undefined;
    if(output&&complete(output)){
        diagnostic('Reusing GUI assets for '+sha!.slice(0,12));
        return fixed(output);
    }
    await mkdir(cache,{recursive:true});
    const staging=await mkdtemp(join(cache,'build-'));
    const release=()=>rm(staging,{recursive:true,force:true});
    try{
        diagnostic('Building Laoban GUI assets...');
        await build(source,staging);
        if(!complete(staging))throw Error('GUI build did not produce all required assets');
        if(output&&!existsSync(output)&&cleanSha(await observe(source))===sha)return await publish(staging,output);
        return {directory:staging,release};
    }catch(error){await release();throw error;}
}

export async function prepareGuiAssets(location:GuiLocation,observe:GitObservation,build:AssetBuilder,diagnostic:(message:string)=>void):Promise<AssetLease>{
    if(location.kind==='workspace')return prepareWorkspace(location,observe,build,diagnostic);
    if(!complete(location.directory))throw Error('Packaged Laoban GUI assets missing or incomplete: '+location.directory);
    return fixed(location.directory);
}
