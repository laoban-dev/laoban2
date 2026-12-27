import {reportOutcome} from '@laoban/command-support';
import {readLocalDocument,isDocumentObject} from '@laoban/config-discovery';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {loadRuntimeConfig} from '@laoban/runtime-config';
import type {Output} from '@laoban/observability';
import {nonblank} from './delivery/validation';

export interface ScopeAccess {
    root(directory:string):Promise<string>;
    repository?(directory:string):Promise<{root:string;gitDirectory:string}>;
    directory(root:string,path:string):string;
    defaultDirectory():string;
    head(root:string):Promise<string>;
}
export interface ScopeServices {
    readonly patchAccess:ScopeAccess;
    readonly configFiles:LocalFileAccess;
    readonly formats:StructuredFileFormats;
    readonly defaultWorkers:number;
    readonly cwd:()=>string;
    readonly error:Output;
}
export interface Scope {root:string;gitDirectory?:string;project:string;incoming:string;depth:number;scanLimit:number;head:string;dispatch:boolean}
export async function scope(s:ScopeServices,o:{directory?:string}):Promise<Scope>{
    const directory=o.directory??s.cwd();
    const location=await s.patchAccess.repository?.(directory)??{root:await s.patchAccess.root(directory)};
    const {root}=location;
    const file=s.patchAccess.directory(root,'.laoban/laoban.yaml');
    const doc=reportOutcome(await readLocalDocument(s.configFiles.paths,s.configFiles.readBytes,file,s.formats),s.error);
    if(!isDocumentObject(doc)||!nonblank(doc.name))throw Error('Delivery intake requires an explicit project name in '+file);
    const runtime=reportOutcome(await loadRuntimeConfig(s.configFiles,root,s.formats,s.defaultWorkers),s.error),config=runtime.patches;
    return {...location,project:doc.name,incoming:config.directory?s.patchAccess.directory(root,config.directory):s.patchAccess.defaultDirectory(),
        depth:config.gitHistoryDepth,scanLimit:config.scanLimit,head:await s.patchAccess.head(root),dispatch:runtime.workers.dispatch};
}
