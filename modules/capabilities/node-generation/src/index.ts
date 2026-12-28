import {join,resolve,dirname} from 'node:path';
import {mkdir,writeFile,rename,rm,stat,chmod} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import type {InspectPath,ReadBinaryFile,ReadDirectoryEntries} from '@laoban/filesystem';
import {portablePath} from '@laoban/template-config';
import {valueOrThrow} from '@laoban/errors';
import {sameObservation} from '@laoban/generation';
import type {Observation,UpdateAccess} from '@laoban/generation';

/** No path follows a link. Reject both existing spelling aliases and nested
 * ownership boundaries, even if the nested module was not selected. */
export function localUpdateAccess(workspaceRoot:string,inspectLocalPath:InspectPath,readLocalBinaryFile:ReadBinaryFile,readLocalDirectoryEntries:ReadDirectoryEntries):UpdateAccess{
    return localAccess(workspaceRoot,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries,false);
}

/** Migration creates only explicitly named configuration files. Compilation
 * repair may replace verified prior module/manifest conversions through a
 * separate, narrow operation. Ordinary generated targets remain restricted. */
export function localMigrationAccess(root:string,inspect:InspectPath,read:ReadBinaryFile,list:ReadDirectoryEntries){
    const access=localAccess(root,inspect,read,list,true);
    const allowed=(directory:string,target:string,create:boolean)=>{
        if(target==='module.laoban.yaml'||directory==='.'&&['.laoban/version.yaml','.laoban/laoban.yaml',
            '.laoban/bundles/common.yaml','.laoban/bundles/typescript.yaml','.laoban/bundles/node-test.yaml','.laoban/bundles/jest.yaml',
            '.laoban/reporters/node-test-json.mjs','.laoban/init.yaml','.laoban/AI_DELIVERY.md'].includes(target))return;
        if(directory==='.'&&target.split('/').length>=4){
            const catalogue=['.laoban/templates/','.laoban/templates2/'].find(prefix=>target.startsWith(prefix));
            if(catalogue){valueOrThrow(portablePath(target.slice(catalogue.length),true));return;}
        }
        if(!create&&(target==='package.details.json'||directory==='.'&&['version.txt','laoban.json','package.json'].includes(target)))return;
        throw Error('Not a migration metadata path: '+target);
    };
    return {observe:(directory:string,target:string)=>{allowed(directory,target,false);return access.observe(directory,target);},
        create:(directory:string,target:string,bytes:Uint8Array)=>{allowed(directory,target,true);return access.write(directory,target,bytes,{kind:'missing'});},
        replace:(directory:string,target:string,bytes:Uint8Array,expected:Extract<Observation,{kind:'file'}>)=>{
            // Guarded repair of converted metadata; development defaults remain create-only.
            allowed(directory,target,true);
            if(target!=='module.laoban.yaml'&&!(directory==='.'&&target==='.laoban/laoban.yaml')&&!/^\.laoban\/templates2?\/.+\/package\.json$/.test(target))
                throw Error('Not an eligible migration repair path: '+target);
            return access.write(directory,target,bytes,expected);
        }};
}

/** Package manager migration is the only migration operation that may replace
 * root metadata and register a workspace template. Template sources are create-only. */
export function localPackageManagerMigrationAccess(root:string,inspect:InspectPath,read:ReadBinaryFile,list:ReadDirectoryEntries){
    const access=localAccess(root,inspect,read,list,true);
    const allowed=(path:string)=>{
        if(['package.json','pnpm-workspace.yaml','.laoban/laoban.yaml'].includes(path))return path;
        if(!/^\.laoban\/.+\/workspace\/(template\.yaml|package\.json|pnpm-workspace\.yaml)$/.test(path))throw Error('Not a package manager metadata path: '+path);
        valueOrThrow(portablePath(path));
        return path;
    };
    return {observe:(path:string)=>access.observe('.',allowed(path)),
        write:(path:string,bytes:Uint8Array,expected:Observation)=>{
            allowed(path);
            if(path.startsWith('.laoban/')&&path!=='.laoban/laoban.yaml'&&expected.kind!=='missing')throw Error('Workspace template sources are create-only: '+path);
            return access.write('.',path,bytes,expected);
        }};
}

function localAccess(workspaceRoot:string,inspectLocalPath:InspectPath,readLocalBinaryFile:ReadBinaryFile,readLocalDirectoryEntries:ReadDirectoryEntries,migration:boolean):UpdateAccess{
    const root=resolve(workspaceRoot);
    const parts=(path:string,allowRoot=false)=>allowRoot&&path==='.'?[]:valueOrThrow(portablePath(path,true)).split('/');
    const ordinary=async(parent:string,part:string)=>{
        const entries=await readLocalDirectoryEntries(parent);
        const aliases=entries.filter(e=>e.name.toLowerCase()===part.toLowerCase()&&e.name!==part);
        if(aliases.length)throw Error('Ambiguous path spelling: '+join(parent,part)+' ('+aliases.map(e=>e.name).join(', ')+')');
        return inspectLocalPath(join(parent,part));
    };
    const moduleRoot=async(directory:string)=>{
        if(await inspectLocalPath(root)!=='directory')throw Error('Workspace root is not an ordinary directory: '+root);
        let path=root;
        for(const part of parts(directory,true)){
            if(await ordinary(path,part)!=='directory')throw Error('Module directory is not ordinary: '+join(path,part));
            path=join(path,part);
            if(await inspectLocalPath(join(path,'.laoban'))!==undefined)throw Error('Nested workspace boundary: '+path);
        }
        return path;
    };
    const locate=async(directory:string,target:string,createParents=false):Promise<{path:string;observation:Observation}>=>{
        let path=await moduleRoot(directory);
        const segments=valueOrThrow(portablePath(target,!migration)).split('/');
        for(const [index,part] of segments.slice(0,-1).entries()){
            const kind=await ordinary(path,part),next=join(path,part);
            if(kind===undefined){
                if(!createParents)return {path:join(path,...segments.slice(index)),observation:{kind:'missing'}};
                await mkdir(next);
            }else if(kind!=='directory')throw Error('Nonordinary target ancestor: '+next);
            path=next;
            for(const marker of ['.laoban','module.laoban.yaml'])
                if(await inspectLocalPath(join(path,marker))!==undefined)throw Error('Nested ownership boundary: '+path);
        }
        const name=segments.at(-1)!,kind=await ordinary(path,name),file=join(path,name);
        if(kind===undefined)return {path:file,observation:{kind:'missing'}};
        if(kind==='directory'){
            for(const marker of ['.laoban','module.laoban.yaml'])
                if(await inspectLocalPath(join(file,marker))!==undefined)throw Error('Nested ownership boundary: '+file);
            return {path:file,observation:{kind:'directory'}};
        }
        if(kind!=='file')throw Error('Nonordinary target: '+file);
        return {path:file,observation:{kind:'file',bytes:await readLocalBinaryFile(file)}};
    };
    const observe=async(directory:string,target:string)=>(await locate(directory,target)).observation;
    return {observe,write:async(directory,target,bytes,expected)=>{
        if(expected.kind==='directory')throw Error('Cannot replace directory: '+target);
        const before=await observe(directory,target);
        if(!sameObservation(before,expected))throw Error('Update target changed: '+target);
        const {path,observation}=await locate(directory,target,true);
        if(!sameObservation(observation,expected))throw Error('Update target changed: '+target);
        const temp=join(dirname(path),'.laoban-update-'+randomUUID()+'.tmp');
        if(expected.kind==='missing'){
            // Exclusive creation prevents replacing an independently created file.
            await writeFile(path,bytes,{flag:'wx'});return;
        }
        try{
            await writeFile(temp,bytes,{flag:'wx'});
            await chmod(temp,(await stat(path)).mode & 0o777);
            if(!sameObservation(await observe(directory,target),expected))throw Error('Update target changed: '+target);
            await rename(temp,path);
        }finally{await rm(temp,{force:true});}
    }};
}
