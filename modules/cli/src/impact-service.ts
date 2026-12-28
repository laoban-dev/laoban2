import {createImpactService,ownedModules} from '@laoban/module-discovery';
import type {ProjectSnapshot,ProjectFragment,ImpactObservation} from '@laoban/module-discovery';
import {createLocalModuleServices} from '@laoban/module-discovery/local';
import {withGitRevisionFiles,gitSnapshotPaths} from '@laoban/node-git';
import {createLocalWalker} from '@laoban/directory-walker-local';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {mapErrorsOr,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {noProfiling,systemClock,withProfiling,withSyncProfiling} from '@laoban/observability';

export function nativeImpactService(files:LocalFileAccess,formats:StructuredFileFormats,
    discoverLocalProject:(root:string)=>Promise<ErrorsOr<ProjectFragment>>){
    const project=async(root:string,snapshot:ProjectSnapshot,observation?:ImpactObservation)=>{
        const clock=observation?.clock??systemClock,profile=observation?.profiling('impact')??noProfiling;
        if(snapshot.kind==='working-tree')return discoverLocalProject(root);
        return withGitRevisionFiles(root,snapshot.sha,async access=>{
            const readBytes=withProfiling(clock,profile,'impact.git.blob',access.readBytes);
            const codecs:StructuredFileFormats=profile.enabled?new Map([...formats].map(([name,codec])=>[name,
                {...codec,parse:withSyncProfiling(clock,profile,'impact.parse.'+name,(source:string,bytes:Uint8Array)=>codec.parse(source,bytes))}])):formats;
            const historical={...files,...access,readBytes,inspectEntry:access.inspect,canonicalPath:async(p:string)=>p};
            const walker=createLocalWalker(access.readDirectoryEntries,async p=>new TextDecoder('utf-8',{fatal:true}).decode(await readBytes(p)));
            const walk=withProfiling(clock,profile,'impact.walk',walker.walkProjectFilesWith);
            return withProfiling(clock,profile,'impact.discover',createLocalModuleServices(historical,walk,codecs).discoverLocalProject)(root);
        });
    };
    return createImpactService(files.paths,{
        modules:async(root,snapshot,observation)=>mapErrorsOr(await project(root,snapshot,observation),p=>ownedModules(root,p.definition.identity,p.modules)),
        paths:async(root,before,after)=>value(await gitSnapshotPaths(root,before,after))
    });
}
