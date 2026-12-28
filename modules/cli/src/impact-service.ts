import {createImpactService,ownedModules} from '@laoban/module-discovery';
import type {ProjectSnapshot,ProjectFragment} from '@laoban/module-discovery';
import {createLocalModuleServices} from '@laoban/module-discovery/local';
import {withGitRevisionFiles,gitSnapshotPaths} from '@laoban/node-git';
import {createLocalWalker} from '@laoban/directory-walker-local';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {mapErrorsOr,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';

export function nativeImpactService(files:LocalFileAccess,formats:StructuredFileFormats,
    discoverLocalProject:(root:string)=>Promise<ErrorsOr<ProjectFragment>>){
    const project=async(root:string,snapshot:ProjectSnapshot)=>{
        if(snapshot.kind==='working-tree')return discoverLocalProject(root);
        return withGitRevisionFiles(root,snapshot.sha,async access=>{
            const historical={...files,...access,inspectEntry:access.inspect,canonicalPath:async(p:string)=>p};
            const walker=createLocalWalker(access.readDirectoryEntries,async p=>new TextDecoder('utf-8',{fatal:true}).decode(await access.readBytes(p)));
            return createLocalModuleServices(historical,walker.walkProjectFilesWith,formats).discoverLocalProject(root);
        });
    };
    return createImpactService(files.paths,{
        modules:async(root,snapshot)=>mapErrorsOr(await project(root,snapshot),p=>ownedModules(root,p.definition.identity,p.modules)),
        paths:async(root,before,after)=>value(await gitSnapshotPaths(root,before,after))
    });
}
